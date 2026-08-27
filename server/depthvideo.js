import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson, readJsonBody } from './util.js';
import { refExists, readRefMeta, readRefBuffer, cacheRefBuffer } from './refs.js';
import { isOssEnabled, depthKey, uploadFile } from './oss.js';

// ===== DA3 深度视频服务 —— 后端「工具接口」=====
// 上游（CONFIG.depthService，默认 http://10.127.48.252:31785，见 /help）是异步任务模型，简单契约：
//   POST <base>/api/video/process         multipart（仅字段 file = 原始视频）
//                                         → { job_id, state, status_url, download_url }
//   GET  <base>/api/jobs/{job_id}         轮询状态 { state: queued|running|done|failed, progress, message, error, ... }
//   GET  <base>/api/jobs/{job_id}/download   输出视频 = 灰度深度视频（逐帧深度归一化为灰度，帧率 = 抽帧帧率）
//   GET  <base>/health                    健康检查
//
// 本模块把它封装成与视频生成同构的「工具接口」（供前端智能体调度 + 手动调用）：
//   POST /api/depth/generate        提交任务：引用已缓存参考视频 ref_id → 上传上游 → 返回 { taskId, jobId, status }
//   GET  /api/depth/tasks/:taskId   查询任务进度/结果（后端后台轮询上游，完成时自动下载输出视频；
//                                    输出视频自动登记为可复用参考 ref_id，供后续引导生成）
//   GET  /api/depth/result/...      交付已下载产物（Range 断点续传）
//   GET  /api/depth/health          上游健康检查
const DEPTH_URL = new URL(CONFIG.depthService);
const DEPTH_MODULE = DEPTH_URL.protocol === 'https:' ? https : http;
const DEPTH_DIR = CONFIG.depthDir;
fs.mkdirSync(DEPTH_DIR, { recursive: true });

const POLL_MS = Math.max(1000, Number(CONFIG.depthPollMs) || 2000);   // 上游任务轮询间隔
const POLL_RETRY = 6;                                                 // 上游瞬时不可用重试次数

// DA3 输出：主产物 = 灰度深度视频（逐帧深度归一化为灰度，H.264/yuv420p）；
// 深度产物 = 逐帧深度结果 zip（npz：depth/conf/intrinsics）
const ARTIFACTS = [
  { key: 'output', file: 'output.mp4', type: 'video/mp4' },
  { key: 'depth', file: 'depth_results.zip', type: 'application/zip' }
];

// ---- 任务表（内存；产物落盘 DEPTH_DIR/<taskId>/，随 TTL 清理）----
// taskId -> { taskId, jobId, status: queued|running|done|error, progress, message, error,
//             results: { key->url, ref_id, ref_url, ref_name }, params, createdAt, updatedAt, finishedAt }
const TASKS = new Map();
const TASK_TTL_MS = Number(CONFIG.depthTtlMs) || 24 * 60 * 60 * 1000;

function pruneDepth() {
  const cutoff = Date.now() - TASK_TTL_MS;
  for (const [id, t] of TASKS) {
    if (t.updatedAt < cutoff) {
      TASKS.delete(id);
      try { fs.rmSync(path.join(DEPTH_DIR, id), { recursive: true, force: true }); } catch (_) {}
    }
  }
}
function createDepthTask(jobId, params, refId, sid) {
  pruneDepth();
  const taskId = 'depth_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  const now = Date.now();
  const t = {
    taskId, jobId, status: 'queued', progress: 0, message: '已提交深度视频任务', error: '',
    results: {}, params, refId, sid: sid || '', createdAt: now, updatedAt: now, finishedAt: 0
  };
  TASKS.set(taskId, t);
  return t;
}
function saveDepthTask(taskId, patch) {
  const t = TASKS.get(taskId);
  if (t) { Object.assign(t, patch); t.updatedAt = Date.now(); }
}

// 通用上游请求：返回 { statusCode, headers, body(Buffer) }
function da3Request(pathname, method = 'GET', body = null, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(pathname, CONFIG.depthService);
    const headers = Object.assign({ host: target.host }, extraHeaders);
    if (body) headers['content-length'] = body.length;
    const preq = DEPTH_MODULE.request(target, { method, headers }, (pres) => {
      const chunks = [];
      pres.on('data', c => chunks.push(c));
      pres.on('end', () => resolve({
        statusCode: pres.statusCode || 0,
        headers: pres.headers || {},
        body: Buffer.concat(chunks)
      }));
    });
    preq.on('error', reject);
    if (body) preq.write(body);
    preq.end();
  });
}

// 组装 multipart：请求参数 + 缓存参考视频（DA3 字段名为 file）
function buildDepthMultipart(fields, refBuf, filename, contentType) {
  const boundary = '----h3depth-' + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  const safeName = String(filename || 'input.mp4').replace(/[^\w.\-()\[\] ]+/g, '_');
  parts.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName}"\r\nContent-Type: ${contentType}\r\n\r\n`
  ));
  parts.push(refBuf);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), boundary, safeName };
}

// 后台轮询一次上游任务状态；完成时调用 finalize 下载产物
function pollOnce(taskId) {
  const t = TASKS.get(taskId);
  if (!t) return;
  da3Request('/api/jobs/' + encodeURIComponent(t.jobId)).then(({ statusCode, body }) => {
    if (!TASKS.has(taskId)) return;
    let j = {};
    try { j = JSON.parse(body.toString() || '{}'); } catch (_) {}
    if (statusCode >= 400) {
      const fails = (t._fails || 0) + 1;
      saveDepthTask(taskId, { _fails: fails });
      if (fails >= POLL_RETRY) saveDepthTask(taskId, { status: 'error', error: '深度视频服务应答异常 HTTP ' + statusCode, finishedAt: Date.now() });
      else schedulePoll(taskId);
      return;
    }
    const st = String(j.state || '').toLowerCase();
    saveDepthTask(taskId, { _fails: 0 });
    if (st === 'done' || st === 'completed' || st === 'success') {
      finalizeDepth(taskId, j);
    } else if (st === 'failed' || st === 'error' || st === 'cancelled') {
      saveDepthTask(taskId, {
        status: 'error',
        error: String(j.error || j.message || '深度视频生成失败'),
        finishedAt: Date.now()
      });
      log(`[depth] job ${t.jobId} failed: ${j.error || j.message}`);
    } else {
      saveDepthTask(taskId, {
        status: st === 'queued' ? 'queued' : 'running',
        progress: Number.isFinite(Number(j.progress)) ? Math.max(0, Math.min(1, Number(j.progress))) : t.progress,
        message: String(j.message || t.message)
      });
      schedulePoll(taskId);
    }
  }).catch((err) => {
    if (!TASKS.has(taskId)) return;
    const fails = (t._fails || 0) + 1;
    saveDepthTask(taskId, { _fails: fails });
    if (fails >= POLL_RETRY) {
      saveDepthTask(taskId, { status: 'error', error: '深度视频服务不可用: ' + (err && err.message || err), finishedAt: Date.now() });
    } else {
      schedulePoll(taskId);
    }
  });
}
function schedulePoll(taskId) {
  setTimeout(() => pollOnce(taskId), POLL_MS);
}

// 上游任务完成：下载输出视频（灰度深度视频）→ 登记为可复用参考（供引导生成）
async function finalizeDepth(taskId, job) {
  const t = TASKS.get(taskId);
  if (!t) return;
  saveDepthTask(taskId, { status: 'running', progress: 1, message: '任务完成，正在下载输出视频…' });
  const dir = path.join(DEPTH_DIR, taskId);
  const results = {};

  // 逐个下载产物（当前仅主输出视频）；单个 4xx/404（无该产物）静默跳过
  // OSS 启用时产物同步上传 OSS，results.<key> 交给 OSS 直链（前端直接从 OSS 拉取），失败回退本地交付
  const downloads = ARTIFACTS.map(async (a) => {
    try {
      const r = await da3Request(`/api/jobs/${encodeURIComponent(t.jobId)}/download?artifact=${a.key}`);
      if (r.statusCode === 200 && r.body.length) {
        fs.mkdirSync(dir, { recursive: true });
        const local = path.join(dir, a.file);
        fs.writeFileSync(local, r.body);
        results[a.key] = '/api/depth/result/' + taskId + '/' + a.file;   // 默认本地交付
        if (isOssEnabled()) {
          const u = await uploadFile(depthKey(taskId, a.file, t.sid), local, a.type);
          if (u) results[a.key] = u;
        }
        log(`[depth] ${taskId} artifact ${a.key} ${r.body.length}B -> ${results[a.key]}`);
      }
    } catch (e) {
      log(`[depth] ${taskId} download ${a.key} error: ${e && e.message || e}`);
    }
  });
  await Promise.all(downloads);

  // 主输出视频（灰度深度视频）→ 内容哈希缓存为参考（kind video），前端可将它加入参考列表引导后续生成
  if (results.output) {
    try {
      const outFile = path.join(dir, ARTIFACTS[0].file);
      const buf = fs.readFileSync(outFile);
      const ref = await cacheRefBuffer(buf, {
        name: `深度视频_${taskId}.mp4`,
        kind: 'video',
        contentType: 'video/mp4'
      }, t.sid);
      if (ref) {
        results.ref_id = ref.id;
        results.ref_name = ref.name;
        results.ref_url = '/api/refs/' + ref.id;
      }
    } catch (e) { log(`[depth] ${taskId} register ref error: ${e && e.message || e}`); }
  }

  // 深度结果 zip → 缓存为参考（kind file），前端可下载/复用逐帧深度数据
  if (results.depth) {
    try {
      const buf = fs.readFileSync(path.join(dir, 'depth_results.zip'));
      const ref = await cacheRefBuffer(buf, {
        name: `深度结果_${taskId}.zip`,
        kind: 'file',
        contentType: 'application/zip'
      }, t.sid);
      if (ref) {
        results.depth_ref_id = ref.id;
        results.depth_ref_name = ref.name;
        results.depth_ref_url = '/api/refs/' + ref.id;
      }
    } catch (e) { log(`[depth] ${taskId} register depth ref error: ${e && e.message || e}`); }
  }

  if (TASKS.has(taskId)) {
    saveDepthTask(taskId, { status: 'done', message: '深度视频生成完成', results, finishedAt: Date.now() });
    log(`[depth] ${taskId} done（${Object.keys(results).filter(k => k !== 'ref_id' && k !== 'ref_name' && k !== 'ref_url').length} 个产物，耗时 ${((Date.now() - t.createdAt) / 1000).toFixed(1)}s）`);
  }

  // cleanup 顺带做一次（下载产物也会给 refs 目录增加文件，交给 refs 自己的 TTL）
  pruneDepth();
}

// ===== POST /api/depth/generate：引用缓存参考视频 → 上游创建任务 =====
// body: { ref_id（必须，参考视频缓存 id）} —— 上游简单契约，无其他参数
// 返回: { taskId, jobId, status }
export async function depthGenerate(req, res) {
  let body;
  try { body = await readJsonBody(req, 2 * 1024 * 1024); }
  catch (e) { return sendJson(res, 400, { error: '无效的 JSON 请求体: ' + (e && e.message || e) }); }

  const refId = String(body.ref_id || '').trim();
  if (!refId || !refExists(refId)) return sendJson(res, 400, { error: '参考视频不存在或已失效，请重新上传' });
  const sid = String(body.session || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);   // 会话：产物按会话分目录
  const refMeta = readRefMeta(refId);
  const refBuf = await readRefBuffer(refId);   // 参考文件可能在 OSS，按对象键异步取回
  if (!refBuf) return sendJson(res, 400, { error: '参考文件读取失败，请重新上传' });
  if (refMeta.kind && refMeta.kind !== 'video') {
    return sendJson(res, 400, { error: '深度视频需要上传「视频」参考，当前参考类型不是视频' });
  }

  // 上游仅收 file 一个字段（帧率/分辨率/GPU 等由上游内部配置决定）
  const { body: mBody, boundary, safeName } = buildDepthMultipart(
    {}, refBuf, refMeta.name || 'input.mp4', refMeta.contentType || 'video/mp4'
  );

  let job;
  try {
    const r = await da3Request('/api/video/process', 'POST', mBody, {
      'content-type': `multipart/form-data; boundary=${boundary}`
    });
    let j = {};
    try { j = JSON.parse(r.body.toString() || '{}'); } catch (_) {}
    if (r.statusCode >= 400 || !j.job_id) {
      const msg = (j.detail || j.error || j.message || `深度视频服务 HTTP ${r.statusCode}`).toString().slice(0, 300);
      return sendJson(res, 502, { error: msg });
    }
    job = j;
  } catch (e) {
    return sendJson(res, 502, { error: '深度视频服务不可用: ' + (e && e.message || e) });
  }

  const task = createDepthTask(job.job_id, {}, refId, sid);
  log(`[depth] submit ${task.taskId} job=${job.job_id} ref=${refId}`);
  schedulePoll(task.taskId);   // 后台轮询：客户端断开也不影响任务完成
  return sendJson(res, 200, { taskId: task.taskId, jobId: task.jobId, status: task.status });
}

// ===== GET /api/depth/tasks/:taskId：查询任务进度/结果 =====
export function serveDepthTask(req, res, taskId) {
  const t = TASKS.get(taskId);
  if (!t) return sendJson(res, 404, { error: '深度视频任务不存在或已过期' });
  return sendJson(res, 200, {
    taskId: t.taskId, jobId: t.jobId, status: t.status,
    progress: t.progress, message: t.message, error: t.error,
    params: t.params, results: t.results,
    createdAt: t.createdAt, updatedAt: t.updatedAt, finishedAt: t.finishedAt
  });
}

// ===== GET /api/depth/result/<taskId>/<file>：交付已下载产物（Range 断点续传）=====
const DEPTH_RESULT_NAME_RE = /^depth_[A-Za-z0-9]+$/;
const DEPTH_RESULT_EXT = {
  '.mp4': 'video/mp4', '.ply': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.zip': 'application/zip'
};
export function serveDepthResult(req, res, urlPath) {
  const seg = String(urlPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (seg.length !== 2 || !DEPTH_RESULT_NAME_RE.test(seg[0])) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Forbidden'); return;
  }
  const [taskId, raw] = seg;
  const file = path.basename(raw);
  const filePath = path.join(DEPTH_DIR, taskId, file);
  const ct = DEPTH_RESULT_EXT[path.extname(file).toLowerCase()] || 'application/octet-stream';

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('404 Not Found'); return;
    }
    const total = stat.size;
    const base = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600' };
    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, Object.assign({}, base, { 'Content-Type': ct, 'Content-Length': total }));
      return fs.createReadStream(filePath).pipe(res);
    }
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      res.writeHead(200, Object.assign({}, base, { 'Content-Type': ct, 'Content-Length': total }));
      return fs.createReadStream(filePath).pipe(res);
    }
    let start, end;
    if (m[1] === '') { start = Math.max(0, total - Number(m[2])); end = total - 1; }
    else { start = Number(m[1]); end = (m[2] === '') ? total - 1 : Math.min(Number(m[2]), total - 1); }
    if (start > end || start >= total) {
      res.writeHead(416, { 'Content-Range': `bytes */${total}` }); res.end(); return;
    }
    res.writeHead(206, Object.assign({}, base, {
      'Content-Type': ct, 'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${total}`
    }));
    fs.createReadStream(filePath, { start, end }).pipe(res);
  });
}

// ===== GET /api/depth/health：上游健康检查（含队列情况，前端用于提示服务可用性）=====
export async function serveDepthHealth(req, res) {
  try {
    const r = await da3Request('/health');
    let j = {};
    try { j = JSON.parse(r.body.toString() || '{}'); } catch (_) {}
    return sendJson(res, r.statusCode >= 400 ? 502 : 200, Object.assign({ service: CONFIG.depthService }, j));
  } catch (e) {
    return sendJson(res, 502, { service: CONFIG.depthService, status: 'unreachable', error: (e && e.message || e) });
  }
}
