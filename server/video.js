import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson, readJsonBody } from './util.js';
import { buildMultipart, resolveRefParts, missingRefIds, cacheRefBuffer } from './refs.js';
import {
  isOssEnabled, mediaKey, posterKey, uploadFile, keyDirectOrPresigned, objectExists,
  mediaUrlToDirect, posterUrlToDirect, noteVideoKey, videoObjectKey
} from './oss.js';

// 上游协议选择
const upstreamUrl = new URL(CONFIG.upstream);
const upstreamModule = upstreamUrl.protocol === 'https:' ? https : http;

// ===== 视频结果落盘（server/data/videos/，7 天自动清理）=====
const VIDEO_DIR = CONFIG.videoDir;
fs.mkdirSync(VIDEO_DIR, { recursive: true });

const execFileAsync = promisify(execFile);
const FFMPEG = CONFIG.ffmpeg || 'ffmpeg';
const FFPROBE = CONFIG.ffprobe || 'ffprobe';

// 把上游返回的 mp4 落盘，并把 moov 索引重排到文件头（faststart）。
// 元数据前置 → 播放器拿到开头就能解码，真正「播放多少下载多少」、进度条可拖，
// 无需先拉完整个文件（此前 moov 在文件尾，配合 Range 虽能续拉，但首播要先读尾部索引）。
// 纯 remux（-c copy）不重编码，耗时极短；ffmpeg 失败时保留原始文件，不影响生成主流程。
async function faststartRemux(raw, final) {
  try {
    await execFileAsync(FFMPEG, [
      '-y', '-i', raw,
      '-c', 'copy',
      '-movflags', '+faststart',
      final
    ], { timeout: 60 * 1000, windowsHide: true });
    try { fs.unlinkSync(raw); } catch (_) {}
    const finSize = fs.existsSync(final) ? fs.statSync(final).size : 0;
    log(`[video] faststart ${path.basename(final)} ${finSize}B`);
    return true;
  } catch (e) {
    try { fs.renameSync(raw, final); } catch (_) {}   // 回退：原样保留
    log(`[video] faststart 回退（保留原始文件） ${path.basename(final)}: ${e && e.message}`);
    return false;
  }
}

// 落盘成片（含 moov 前置重排）→ 上传 OSS（启用时）。返回 { name, url, size, refId, refName }；调用处需 await。
//   url：优先为 OSS 直链（前端直接从 OSS 拉取，不经后端）；OSS 未启用或上传失败回退本地 /api/video/result/。
//   入参保留 Buffer（上游 base64 分支）与 Readable 流（上游直出 mp4 分支：边收边写，避免大文件整块进内存）。
//   refId/refName：成片同时登记为可复用参考（sha256 内容哈希缓存），供后续「链式创作」——
//   智能体判断用户意图是把这支生成视频作为参考（如"先白模、后渲染"）时，直接按 ref_id 复用。
const MAX_REF_REGISTER = 200 * 1024 * 1024;   // 与 /api/refs 上传上限一致，超大成片不登记参考
export async function saveVideo(src, sid) {
  const name = `video_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}.mp4`;
  const final = path.join(VIDEO_DIR, name);
  const raw = path.join(VIDEO_DIR, name + '.tmp');
  if (Buffer.isBuffer(src)) {
    fs.writeFileSync(raw, src);
  } else {
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(raw);
      src.on('error', reject);
      ws.on('error', reject);
      ws.on('finish', resolve);
      src.pipe(ws);
    });
  }
  await faststartRemux(raw, final);
  cleanupVideos();
  // 上传 OSS 拿直链（失败回退本地 URL）。local 始终保留（7 天 TTL），供本地预览端点回退/兜底。
  let url = null;
  if (isOssEnabled()) {
    const key = mediaKey(name, sid);         // 会话化对象键：kagent/session-<sid>/result/<name>
    url = await uploadFile(key, final, 'video/mp4').catch(() => null);
    if (url) noteVideoKey(name, key);        // 记录对象键：交付/预览按文件名回查（重启后可经落盘元数据恢复）
  }
  if (!url) url = '/api/video/result/' + name;
  // 成片登记为可复用参考：内容哈希 id（同内容天然去重）；超大文件跳过。
  let refId = '', refName = '';
  const size = fs.existsSync(final) ? fs.statSync(final).size : 0;
  if (size > 0 && size <= MAX_REF_REGISTER) {
    try {
      const buf = fs.readFileSync(final);
      const ref = await cacheRefBuffer(buf, {
        name: '生成_' + path.basename(final, '.mp4'), kind: 'video',
        contentType: 'video/mp4', size
      });
      if (ref) { refId = ref.id; refName = ref.name; }
    } catch (_) { /* 登记失败不影响生成主流程 */ }
  }
  prewarmPoster(name, sid);   // 异步预热首帧预览图（本地抽帧 + OSS 上传会话化路径，不阻塞生成、失败不影响主流程）
  return { name, url, size, refId, refName };
}

// ===== 视频预览图（轻量首帧 JPEG）=====
// 网格 / 缩略图只拉这张图（≤480px 宽，几十 KB），不再为每个卡片下载全量 mp4，
// 只有真正点开播放时才加载完整视频。懒生成 + 磁盘缓存（与 mp4 同名 .jpg，随 7 天 TTL 清理）。
const posterJobs = new Map();   // 视频名(去扩展名) → Promise<jpgPath|null>，避免并发重复抽帧

function posterPathFor(videoName) {
  return path.join(VIDEO_DIR, path.basename(videoName, '.mp4') + '.jpg');
}

async function probeDuration(mp4) {
  try {
    const { stdout } = await execFileAsync(FFPROBE, [
      '-v', 'error', '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1', mp4
    ], { timeout: 8000, windowsHide: true });
    const d = parseFloat(String(stdout).trim());
    return Number.isFinite(d) && d > 0 ? d : null;
  } catch (_) { return null; }
}

// 抽取一帧：优先取 20% 处代表性帧（避免首帧黑屏），输出 ≤480px 宽 JPEG（-q:v 4 约 20~60KB）
function generatePosterJob(base, mp4, jpg) {
  return (async () => {
    try {
      const dur = await probeDuration(mp4);
      const t = dur ? Math.min(2, Math.max(0.3, dur * 0.2)) : 0.5;
      await execFileAsync(FFMPEG, [
        '-y', '-ss', t.toFixed(2), '-i', mp4,
        '-frames:v', '1', '-an',
        '-vf', "scale='min(480,iw)':-2",
        '-q:v', '4', jpg
      ], { timeout: 30000, windowsHide: true });
      return fs.existsSync(jpg) ? jpg : null;
    } catch (_) {
      return null;
    } finally {
      setTimeout(() => posterJobs.delete(base), 500);   // 稍后清除，避免瞬间并发重复抽帧
    }
  })();
}

// 确保预览图存在（已存在直接返回；存在即同步确认，否则懒生成并去重）。幂等，可在任意处调用。
export function ensureVideoPoster(videoName) {
  const name = path.basename(videoName);
  const jpg = posterPathFor(name);
  const mp4 = path.join(VIDEO_DIR, name);
  try {
    if (fs.existsSync(jpg)) return Promise.resolve(jpg);
    if (!fs.existsSync(mp4)) return Promise.resolve(null);
  } catch (_) { return Promise.resolve(null); }
  const base = path.basename(name, '.mp4');
  if (posterJobs.has(base)) return posterJobs.get(base);
  const job = generatePosterJob(base, mp4, jpg);
  posterJobs.set(base, job);
  return job;
}

async function prewarmPoster(name, sid) {
  // 本地懒生成首帧图（与 mp4 同名 .jpg）；OSS 启用时再上传同名预览图（会话化路径），前端直接从 OSS 拉小图
  ensureVideoPoster(name).then((jpg) => {
    if (jpg && isOssEnabled() && fs.existsSync(jpg)) {
      uploadFile(posterKey(name, sid), jpg, 'image/jpeg').catch(() => {});
    }
  }).catch(() => {});
}

// 清理过期成片的同时，把同名预览图一并清掉
function cleanupVideos() {
  const cutoff = Date.now() - CONFIG.videoTtlMs;
  try {
    for (const f of fs.readdirSync(VIDEO_DIR)) {
      if (!/\.(mp4|jpg|tmp)$/.test(f)) continue;
      const p = path.join(VIDEO_DIR, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
}

// ===== 生成任务登记（服务端）=====
// 前端在「生成中刷新/关页」时，只断开 SSE 连接，不再中止上游生成：
// 任务继续在后台完成，结果写入本任务表，前端重开页面后通过 GET /api/video/tasks/:id 轮询恢复。
const TASKS = new Map();                 // taskId -> { taskId, status: running|done|error, url, error, referenceIds, refId, createdAt, updatedAt }
const TASK_TTL_MS = 12 * 60 * 60 * 1000; // 任务记录保留 12 小时（成片文件本身另有 7 天 TTL）
function pruneTasks() {
  const cutoff = Date.now() - TASK_TTL_MS;
  for (const [id, t] of TASKS) if (t.updatedAt < cutoff) TASKS.delete(id);
}
function createTask(referenceIds) {
  pruneTasks();
  const taskId = 'task_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  const now = Date.now();
  const t = { taskId, status: 'running', url: '', error: '', referenceIds, createdAt: now, updatedAt: now, finishedAt: 0 };
  TASKS.set(taskId, t);
  return t;
}
function saveTask(taskId, patch) {
  const t = TASKS.get(taskId);
  if (t) { Object.assign(t, patch); t.updatedAt = Date.now(); }
}
// GET /api/video/tasks/:taskId → 查询生成任务状态（running/done/error），供前端刷新后轮询恢复
//   200  { taskId, status, url, error, referenceIds, createdAt, updatedAt }
//   404  { error }（任务不存在或已过期）
// 任务查询：url 交付为 OSS 预签名直链（前端直连 OSS），并附 OSS 预览图直链
export async function serveVideoTask(req, res, taskId) {
  const t = TASKS.get(taskId);
  if (!t) return sendJson(res, 404, { error: '任务不存在或已过期' });
  const [url, poster] = await Promise.all([mediaUrlToDirect(t.url || ''), posterUrlToDirect(t.url || '')]);
  return sendJson(res, 200, {
    taskId: t.taskId, status: t.status, url, poster, error: t.error,
    referenceIds: t.referenceIds || [], refId: t.refId || '', createdAt: t.createdAt, updatedAt: t.updatedAt, finishedAt: t.finishedAt || 0
  });
}

// ===== POST /api/video/generate：Vue(JSON) ↔ SSE ↔ 上游同步接口 =====
// 与旧版不同：不再让前端直接传 multipart。前端先把参考文件上传到后端缓存（/api/refs，拿到 id），
// 请求只带 JSON（参数 + reference_ids）；这里从缓存取回参考文件重新拼 multipart 转给上游同步接口
// POST /v1/videos/sync。因此历史会话复原时无需重新上传参考，秒级可直接再生成。
// 等待期间持续向 Vue 推送 SSE heartbeat 进度，上游返回成片（mp4）后落盘并以 SSE done 推送结果 URL。
export async function videoGenerate(req, res) {
  let body;
  try { body = await readJsonBody(req, 2 * 1024 * 1024); }
  catch (e) { return sendJson(res, 400, { error: '无效的 JSON 请求体: ' + (e && e.message || e) }); }

  const prompt = String(body.prompt || '').trim();
  if (!prompt) return sendJson(res, 400, { error: 'prompt 不能为空' });
  const referenceIds = Array.isArray(body.reference_ids) ? body.reference_ids.filter(x => x) : [];
  const sid = String(body.session || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);   // 会话：OSS 对象键按会话划分

  // 参考文件：全部需在后端缓存里命中，否则告诉用户重新上传（不重复旧版 "复原占位参考没有文件" 的前端拦截）
  const missing = missingRefIds(referenceIds);
  if (missing.length) {
    return sendJson(res, 400, {
      error: `参考文件缓存已失效（${missing.length} 个），请重新上传后再生成`,
      missing_ref_ids: missing
    });
  }

  // 组装透传到上游同步接口的 multipart（字段 + 缓存参考文件）
  const fields = {
    prompt,
    aspect_ratio: String(body.aspect_ratio ?? '16:9'),
    width: String(body.width ?? 1280),
    height: String(body.height ?? 720),
    fps: String(body.fps ?? 24),
    num_inference_steps: String(body.num_inference_steps ?? 5),
    flow_shift: String(body.flow_shift ?? 12),
    extra_params: typeof body.extra_params === 'string' ? body.extra_params : JSON.stringify(body.extra_params || {})
  };
  const seed = Number(body.seed);
  if (!isNaN(seed) && seed >= 0) fields.seed = String(seed);
  // input_references 按 reference_ids 的顺序取（Ref2VA = 有序多模态参考 DiT）
  // 参考文件优先存于 OSS：此处从 OSS 下载回内存重拼 multipart；本地缓存兜底
  const refFiles = await resolveRefParts(referenceIds);
  const { body: mBody, boundary } = buildMultipart(fields, refFiles);

  // 为本次生成登记服务端任务：即使前端刷新/断连，任务也继续在后台完成，结果可通过 GET /api/video/tasks/:id 查到
  const task = createTask(referenceIds);
  const taskId = task.taskId;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (_) {} };
  send({ type: 'start', taskId });   // 首帧：告知前端任务 id（前端落库，刷新后可恢复/查询状态）

  const t0 = Date.now();
  let finished = false;
  const hbTimer = setInterval(() => {
    send({ type: 'heartbeat', elapsed: Math.round((Date.now() - t0) / 1000) });
  }, 2000);
  const finish = () => {
    if (finished) return;
    finished = true;
    clearInterval(hbTimer);
    try { if (!res.destroyed && !res.writableEnded) res.end(); } catch (_) {}
  };

  // 请求体由后端拼好（字段 + 缓存参考文件），不再依赖客户端透传
  const target = new URL(CONFIG.upstream + '/v1/videos/sync');
  const headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    'content-length': mBody.length,
    host: target.host
  };

  const preq = upstreamModule.request(target, { method: 'POST', headers }, (pres) => {
    const ct = (pres.headers['content-type'] || '').toLowerCase();
    // 统一收尾：登记任务表（刷新后可查）+ 若 SSE 仍存活实时推送结果/错误。
    // settled 保证同一响应只处理一次（流错误 / 落盘失败可能双触发）；
    // finished（客户端断开）只抑制实时推送，任务表登记照常执行 —— 刷新后仍可经 GET /api/video/tasks/:id 恢复。
    let settled = false;
    const finalize = async (patch, errPayload) => {
      if (settled) return;
      settled = true;
      const fin = Date.now();
      if (errPayload) saveTask(taskId, { status: 'error', error: errPayload, finishedAt: fin });
      else saveTask(taskId, { status: 'done', url: patch.url, refId: patch.refId || '', refName: patch.refName || '', finishedAt: fin });
      if (!finished) {
        if (errPayload) send({ type: 'error', message: errPayload });
        else {
          // done 附 OSS 直链（url 已是 OSS 预签名）+ OSS 预览图直链，前端播放/缩略图直连 OSS；
          // ref_id：成片已登记为可复用参考，供后续「使用生成视频作为参考」的链式创作复用
          const poster = await posterUrlToDirect(patch.url || '').catch(() => '');
          send({ type: 'done', url: patch.url, id: patch.id || null, poster, reference_ids: referenceIds, ref_id: patch.refId || '' });
        }
      }
      finish();
    };

    if (pres.statusCode >= 400) {
      const chunks = [];
      pres.on('data', c => chunks.push(c));
      pres.on('end', () => {
        const resBody = Buffer.concat(chunks);
        let msg = `上游 HTTP ${pres.statusCode}`;
        try { msg = JSON.parse(resBody.toString()).error?.message || msg; } catch (_) {}
        log(`[video] upstream error ${pres.statusCode} ${msg}`);
        finalize({}, msg);
      });
    } else if (ct.includes('video/mp4') || ct.includes('application/octet-stream')) {
      // 视频成片：直接把上游响应体交给 saveVideo 流式落盘（边收边写，大文件不整块进内存）
      saveVideo(pres, sid).then((file) => {
        log(`[video] done ${file.name} ${file.size}B -> ${file.url} (${Date.now() - t0}ms)`);
        finalize({ url: file.url, id: file.name.replace('.mp4', ''), refId: file.refId, refName: file.refName }, '');
      }).catch((e) => {
        const m = '视频落盘失败: ' + (e && e.message || e);
        log('[video] ' + m);
        finalize({}, m);
      });
    } else {
      const chunks = [];
      pres.on('data', c => chunks.push(c));
      pres.on('end', async () => {
        const resBody = Buffer.concat(chunks);
        let json = {};
        try { json = JSON.parse(resBody.toString() || '{}'); } catch (_) {}
        if (json.video_url) {
          finalize({ url: json.video_url, id: null }, '');
        } else if (json.video_base64) {
          try {
            const file = await saveVideo(Buffer.from(json.video_base64, 'base64'), sid);
            finalize({ url: file.url, id: file.name.replace('.mp4', ''), refId: file.refId, refName: file.refName }, '');
          } catch (e) {
            finalize({}, '视频落盘失败: ' + (e && e.message || e));
          }
        } else {
          finalize({}, `未知响应格式: ${resBody.toString().slice(0, 300)}`);
        }
      });
    }
    pres.on('error', (err) => {
      finalize({}, '上游读取失败: ' + err.message);
    });
  });

  preq.on('error', (err) => {
    saveTask(taskId, { status: 'error', error: '上游服务不可用: ' + err.message, finishedAt: Date.now() });
    if (!finished) send({ type: 'error', message: '上游服务不可用: ' + err.message });
    finish();
  });
  res.on('close', () => {
    // 客户端断开（刷新/关页）：只收尾 SSE 侧，绝不销毁上游请求 —— 生成继续在后台跑，
    // 结果写入任务表，前端重开页面后通过 GET /api/video/tasks/:id 轮询恢复
    finish();
  });
  req.on('error', () => { /* 客户端请求异常同样只收尾 SSE，后台任务继续 */ finish(); });
  preq.end(mBody);
}

// ===== GET /api/video/poster/<file>.jpg：交付成片首帧预览图（懒生成 + 长缓存）=====
// OSS 启用且本地副本已清理时：302 到 OSS 预签名直读（存量迁移后旧链接继续可用，字节仍来自 OSS）。
export function serveVideoPoster(req, res, urlPath) {
  const raw = path.basename(urlPath);
  if (!/^video_[A-Za-z0-9_.]+\.(mp4|jpg)$/.test(raw)) {   // 防目录穿越 / 越权读取
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  const notFound = () => {
    try {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    } catch (_) {}
  };
  const mp4 = path.basename(raw, path.extname(raw)) + '.mp4';
  ensureVideoPoster(mp4).then((jpg) => {
    if (!jpg) {
      if (isOssEnabled()) {
        keyDirectOrPresigned((videoObjectKey(mp4) || mediaKey(mp4)).replace(/\.mp4$/i, '.jpg')).then((u) => {
          if (u) { res.writeHead(302, { Location: u, 'Cache-Control': 'no-cache' }); return res.end(); }
          notFound();
        }).catch(notFound);
      } else {
        notFound();
      }
      return;
    }
    fs.stat(jpg, (err, stat) => {
      if (err || !stat.isFile()) { notFound(); return; }
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': stat.size,
        'Cache-Control': 'public, max-age=604800, immutable'   // 与 7 天 TTL 对齐
      });
      fs.createReadStream(jpg).pipe(res);
    });
  }).catch(notFound);
}

// ===== GET /api/video/result/<file>：交付落盘的成片（OSS 优先，本地兜底）=====
// OSS 启用：302 到 OSS 预签名直读——浏览器拿带签名链接直接向 OSS 拉字节（大文件不过后端，
//            仅首跳一个 302；OSS 支持 Range，播放器边播边拉/拖进度不受影响）。
//            · 已确认在 OSS（迁移过/新生成）的对象直接跳转（OSS_KNOWN 缓存避免每次 HEAD）；
//            · 不在 OSS 且本地有副本（如历史上传失败）→ 本地流式兜底，不丢播放。
// OSS 未启用：原本地流式交付（含 Range 断点续传）。

// 本地流式交付（含 Range 断点续传）。播放器自动带 Range 头边播边拉、可拖动进度条；
// 只返回请求的字节区间（206 → 播放多少下载多少）。cb(err) 仅用于读取异常时兜底。
function streamLocal(req, res, filePath, total, cb) {
  const fail = () => { try { if (cb) cb(new Error('stream local failed')); } catch (_) {} };
  const range = req.headers.range;
  const base = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' };
  if (!range) {
    res.writeHead(200, Object.assign({}, base, { 'Content-Type': 'video/mp4', 'Content-Length': total }));
    const s = fs.createReadStream(filePath);
    s.on('error', fail);
    return s.pipe(res);
  }
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());   // 单区间；多区间/非法回退完整 200
  if (!m || (m[1] === '' && m[2] === '')) {
    res.writeHead(200, Object.assign({}, base, { 'Content-Type': 'video/mp4', 'Content-Length': total }));
    const s = fs.createReadStream(filePath);
    s.on('error', fail);
    return s.pipe(res);
  }
  let start, end;
  if (m[1] === '') { start = Math.max(0, total - Number(m[2])); end = total - 1; }
  else { start = Number(m[1]); end = (m[2] === '') ? total - 1 : Math.min(Number(m[2]), total - 1); }
  if (start > end || start >= total) {   // 不可满足 → 416
    res.writeHead(416, Object.assign({}, base, { 'Content-Range': `bytes */${total}` }));
    return res.end();
  }
  res.writeHead(206, Object.assign({}, base, {
    'Content-Type': 'video/mp4', 'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${total}`
  }));
  const s = fs.createReadStream(filePath, { start, end });
  s.on('error', fail);
  s.pipe(res);
}

const OSS_KNOWN = new Set();   // 已确认存在于 OSS 的成片名（对象不可变，缓存安全）
export function serveVideoResult(req, res, urlPath) {
  const name = path.basename(urlPath);
  if (!/^video_[A-Za-z0-9_.]+\.mp4$/.test(name)) {   // 防目录穿越 / 越权读取
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  const notFound = () => {
    try {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    } catch (_) {}
  };
  const serveLocalOr404 = () => {
    const filePath = path.join(VIDEO_DIR, name);
    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) return notFound();
      streamLocal(req, res, filePath, stat.size, err2 => err2 && notFound());
    });
  };
  // --- OSS 优先 ---
  const key = videoObjectKey(name) || mediaKey(name);   // 会话化对象键（按文件名回查元数据）
  const redirectOss = () => {
    keyDirectOrPresigned(key).then((u) => {
      if (u) { res.writeHead(302, { Location: u, 'Cache-Control': 'no-cache' }); return res.end(); }
      serveLocalOr404();
    }).catch(serveLocalOr404);
  };
  if (isOssEnabled()) {
    if (OSS_KNOWN.has(name)) return redirectOss();
    objectExists(key).then((ok) => {
      if (ok) { OSS_KNOWN.add(name); redirectOss(); }
      else serveLocalOr404();
    }).catch(serveLocalOr404);
    return;
  }
  // --- OSS 未启用：本地流式（含 Range）---
  return serveLocalOr404();
}
