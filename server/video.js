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

// ===== 内置占位参考图（纯文生视频用）=====
// ref2va 分区要求 conditions ≥1 条 reference；纯文生（无参考）时注入中性灰占位图，语义牵引最小；
// 可用环境变量 VIDEO_PLACEHOLDER 换自定义占位图（路径见 CONFIG.videoPlaceholder）
const PLACEHOLDER_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAACISURBVHhe7dChAQAwDITAjP6bt54VQJxBctue2THYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabBjDYNIDBpgEMNg1gsGkAg00DGGwawGDTAAabD4jT8konzddhAAAAAElFTkSuQmCC';   // 64x64 中性灰 RGB(128,128,128)、全不透明 PNG
const PLACEHOLDER_BUFFER = Buffer.from(PLACEHOLDER_B64, 'base64');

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
const TASKS = new Map();                 // taskId -> { taskId, status: running|done|error, progress, url, error, referenceIds, refId, createdAt, updatedAt }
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

// ===== 上游引擎自适应（SGLang 异步协议 / 旧 vLLM 同步协议）=====
// 上游基地址相同（CONFIG.upstream），部署可能在 SGLang 与旧 vLLM 之间来回切换：提交生成前先探测引擎，
// 按结果选择协议分支（videoGenerateSglang / videoGenerateVllm）。VIDEO_ENGINE 环境变量可强制指定
// sglang|vllm 跳过探测；auto（默认）= 运行时自动探测，仅 sglang 肯定结果缓存到模块级变量（此后不再探测）；
// vllm 兜底结果不缓存，每次生成重新探测 —— 避免上游瞬时不可达（重启/网络抖动）时把 vllm 协议误固化到进程生命周期。
let detectedEngine = null;   // 引擎探测缓存（仅缓存 sglang 肯定结果）；null = 尚未命中肯定结果
export async function detectEngine() {
  const cfg = String(CONFIG.videoEngine || 'auto').toLowerCase();
  if (cfg !== 'auto') return cfg;               // 强制指定：直接采用配置值，不探测
  if (detectedEngine) return detectedEngine;    // 已探测到 sglang 肯定结果：命中缓存，不再重复探测
  let engine = 'vllm';                          // 保守默认：探测失败/无法判定 → 回退旧 vLLM 协议
  let via = '回退默认';
  try {
    // ① GET /v1/models（OpenAI 兼容端点）：data[].owned_by 任一包含 'sglang'（大小写不敏感）→ SGLang
    let ownedBySglang = false;
    try {
      const r = await upstreamRequest('/v1/models', { method: 'GET', timeoutMs: 5 * 1000 });
      if (r.statusCode < 400) {
        const j = JSON.parse(r.body.toString() || '{}');
        ownedBySglang = Array.isArray(j.data) &&
          j.data.some(m => String((m && m.owned_by) || '').toLowerCase().includes('sglang'));
      }
    } catch (_) { /* 探测失败继续下一步，绝不抛出 */ }
    if (ownedBySglang) { engine = 'sglang'; via = 'v1/models owned_by'; }
    else {
      // ② GET /server_info：SGLang 特有端点（vLLM 无此路由），HTTP 200 且 JSON 合法 → SGLang
      let infoOk = false;
      try {
        const r = await upstreamRequest('/server_info', { method: 'GET', timeoutMs: 5 * 1000 });
        if (r.statusCode === 200) { JSON.parse(r.body.toString() || ''); infoOk = true; }   // 解析失败走 catch，判定不成立
      } catch (_) { /* 非 JSON / 请求失败 → 判定不成立 */ }
      if (infoOk) { engine = 'sglang'; via = 'server_info'; }
    }
  } catch (_) { /* 外层兜底：任何未预期异常都按 vllm 回退 */ }
  // 仅肯定结果（sglang）写缓存；vllm 是兜底判定（探测失败/无法判定也归为 vllm），不缓存，下次生成重探
  if (engine === 'sglang') detectedEngine = engine;
  console.log(`视频上游引擎探测: ${engine}(${via})`);
  return engine;
}

// ===== POST /api/video/generate 路由入口：按引擎分发 =====
// 两个分支共用同一套 SSE 事件契约（start/heartbeat/done/error）、TASKS 任务表与
// GET /api/video/tasks/:id 恢复语义，前端零改动。
export async function videoGenerate(req, res) {
  const engine = await detectEngine();
  if (engine !== 'vllm') return videoGenerateSglang(req, res);
  // vllm 分支整体兜底（sglang 分支体内自带整段 try/catch，vllm 分支没有）：
  // readJsonBody / resolveRefParts / buildMultipart 的 rejection 此前会沿 async 调用链逃逸到
  // index.js 无 .catch 的分发调用处，变成 unhandledRejection 崩进程。这里统一兜住：
  //   SSE 未开始（res.headersSent false，如 JSON 解析失败/参考取回/拼包失败）→ JSON 500（同文件错误响应风格）；
  //   SSE 已开始 → 复用 videoGenerateSglang 兜底分支同款模式：TASKS 登记 error + SSE error 事件后收尾
  return videoGenerateVllm(req, res).catch((e) => {
    const msg = '视频生成失败: ' + (e && e.message || e);
    log('[video] ' + msg);
    if (res.headersSent) {
      // 分支本地 taskId 在分发处拿不到（不动 vllm 函数体），按 sglang 兜底分支同款登记一条 error
      // 任务记录兜底；正常流程下 SSE 期错误已在分支内部收尾，此处为最后防线
      saveTask(createTask([]).taskId, { status: 'error', error: msg, finishedAt: Date.now() });
      try { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify({ type: 'error', message: msg })}\n\n`); } catch (_) {}
      try { if (!res.destroyed && !res.writableEnded) res.end(); } catch (_) {}
      return;
    }
    return sendJson(res, 500, { error: msg });
  });
}

// ===== SGLang 分支：Vue(JSON) ↔ SSE ↔ 上游异步任务接口 =====
// 前端先把参考文件上传到后端缓存（/api/refs，拿到 id），请求只带 JSON（参数 + reference_ids）；
// 这里从缓存取回参考文件，以 conditions 字段内联 data URI 随 multipart 提交上游 —— SGLang（OpenAI-Sora 兼容视频层）异步任务模型：
//   POST /v1/videos               multipart 提交 → 200 { id, status: "queued", progress, ... }
//   GET  /v1/videos/{id}          轮询任务状态（status/progress；终态附 url / file_path / file_paths）
//   GET  /v1/videos/{id}/content  下载成片（二进制 mp4）
// 因此历史会话复原时无需重新上传参考。等待期间持续向 Vue 推送 SSE heartbeat 进度，
// 成片落盘（faststart → OSS → 登记参考 → poster）后以 SSE done 推送结果 URL。

// 通用上游请求：收完整响应体，返回 { statusCode, headers, body(Buffer) }；带超时（默认 15s）
function upstreamRequest(pathname, { method = 'GET', body = null, headers = {}, timeoutMs = 15 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(CONFIG.upstream + pathname);
    const reqHeaders = Object.assign({ host: target.host }, headers);
    if (body) reqHeaders['content-length'] = body.length;
    const preq = upstreamModule.request(target, { method, headers: reqHeaders }, (pres) => {
      const chunks = [];
      pres.on('data', c => chunks.push(c));
      pres.on('end', () => resolve({ statusCode: pres.statusCode || 0, headers: pres.headers || {}, body: Buffer.concat(chunks) }));
      pres.on('error', reject);
    });
    preq.setTimeout(timeoutMs, () => preq.destroy(new Error('上游响应超时')));
    preq.on('error', reject);
    if (body) preq.write(body);
    preq.end();
  });
}

// 打开上游二进制下载流（成片 /content 或 resp.url），交给 saveVideo 边收边写；
// HTTP >=300（含 302 等重定向 —— 重定向页空 body 不是视频流）或 JSON 应答一律视为失败
function openUpstreamStream(urlStr, timeoutMs = 60 * 1000) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(urlStr); } catch (_) { return reject(new Error('无效的下载地址')); }
    const mod = target.protocol === 'https:' ? https : http;
    const preq = mod.request(target, { method: 'GET', headers: { host: target.host } }, (pres) => {
      const code = pres.statusCode || 0;
      const ct = String(pres.headers['content-type'] || '').toLowerCase();
      if (code >= 300 || ct.includes('application/json')) {
        // 收完错误体再报错：JSON 应答复用 upstreamErrorMessage 解析出可读信息，其余给出含 code 的信息
        const chunks = [];
        pres.on('data', c => chunks.push(c));
        pres.on('end', () => {
          reject(new Error(ct.includes('application/json')
            ? upstreamErrorMessage(code, Buffer.concat(chunks))
            : `成片下载失败（HTTP ${code}）`));
        });
        pres.on('error', () => reject(new Error(`成片下载失败（HTTP ${code}）`)));
        return;
      }
      resolve(pres);
    });
    preq.setTimeout(timeoutMs, () => preq.destroy(new Error('下载超时')));
    preq.on('error', reject);
    preq.end();
  });
}

// 上游错误体 → 可读信息：FastAPI detail 数组逐条 loc+msg 拼接 / 字符串原样 / 非 JSON 错误体兜底
function upstreamErrorMessage(statusCode, bodyBuf) {
  let msg = `上游 HTTP ${statusCode}`;
  try {
    const j = JSON.parse(bodyBuf.toString() || '{}');
    if (Array.isArray(j.detail)) {
      msg = j.detail.map(d => {
        const loc = Array.isArray(d.loc) ? d.loc.join('.') : (d.loc || '');
        return (loc ? `${loc}: ` : '') + (d.msg || JSON.stringify(d));
      }).join('；') || msg;
    } else if (typeof j.detail === 'string' && j.detail) {
      msg = j.detail;
    } else if (j.error && j.error.message) {
      msg = j.error.message;
    } else if (typeof j.message === 'string' && j.message) {
      msg = j.message;
    }
  } catch (_) { /* 非 JSON 错误体：保留兜底文案 */ }
  return String(msg).slice(0, 500);
}

// 参考 data URI 的 contentType：优先参考元数据 contentType；缺失（空 / application/octet-stream）时按扩展名猜，
// 扩展名也无从判断时按 kind 兜底（image → image/jpeg、video → video/mp4、audio → audio/mpeg）
const REF_EXT_CONTENT_TYPE = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.flac': 'audio/flac', '.ogg': 'audio/ogg'
};
function refDataUriContentType(f) {
  const ct = String(f.contentType || '').trim();
  if (ct && ct !== 'application/octet-stream') return ct;
  const ext = path.extname(String(f.filename || '')).toLowerCase();
  if (REF_EXT_CONTENT_TYPE[ext]) return REF_EXT_CONTENT_TYPE[ext];
  if (f.kind === 'video') return 'video/mp4';
  if (f.kind === 'audio') return 'audio/mpeg';
  return 'image/jpeg';
}

async function videoGenerateSglang(req, res) {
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

  // SSE 头写出前的准备阶段（extra_params 解析 → resolveRefParts 拉参考二进制 → base64 编码 conditions → 组装 multipart）整段兜底：
  // 此前 resolveRefParts 抛错会逃逸成 unhandledRejection 崩进程；此时 SSE 尚未开始，按 JSON 500 返回
  let mBody, boundary;
  try {
    // extra_params：前端以 JSON 字符串透传，这里只取 duration（时长秒，默认 5）与 audio_flow_shift；
    // task 固定发送 CONFIG.videoTask（服务端必填，Mixed Reference 模式固定 ref2va），不根据 extra_params.task 或参考数量映射
    let extra = {};
    try { extra = typeof body.extra_params === 'string' ? (JSON.parse(body.extra_params || '{}') || {}) : (body.extra_params || {}); }
    catch (_) { extra = {}; }
    const durationNum = Number(extra.duration);
    const duration = Number.isFinite(durationNum) && durationNum > 0 ? Math.round(durationNum) : 5;

    // 参考文件按 reference_ids 的顺序取（含 kind），优先存于 OSS：此处从 OSS 下载回内存（供 conditions 内联 base64）；本地缓存兜底
    const refFiles = await resolveRefParts(referenceIds);

    // 参考静默丢弃防护：请求了 N 个参考但实际只取回 M(<N) 个（OSS 抖动等导致 readRefBuffer 返回 null 时
    // resolveRefParts 会静默跳过）—— 放行会静默丢参考，在 base64 编码前 fail fast 给出明确错误
    if (referenceIds.length && refFiles.length < referenceIds.length) {
      throw new Error(`参考文件取回不完整（请求 ${referenceIds.length} 个，实际取回 ${refFiles.length} 个），请重试`);
    }

    // 组装上游 multipart 字段（conditions/target 为实测上游接受并消费的字段，见下；extra_params/quality 等旧字段不再发送）
    const fields = {};
    if (CONFIG.videoModel) fields.model = CONFIG.videoModel;         // 上游 served model id（非空才带）
    if (CONFIG.videoTask) fields.task = CONFIG.videoTask;            // 上游任务类型（服务端必填 fl2va/ref2va/t2va，非空才带）
    fields.prompt = prompt;
    fields.seconds = String(duration);                               // 时长秒
    fields.num_inference_steps = String(body.num_inference_steps || 50);
    fields.flow_shift = String(body.flow_shift ?? 12);
    fields.num_outputs_per_prompt = '1';
    if (extra.audio_flow_shift != null && extra.audio_flow_shift !== '') {
      // 上游未声明的字段会被 FastAPI 静默忽略（无害），照常透传
      fields.audio_flow_shift = String(extra.audio_flow_shift);
    }
    const seed = Number(body.seed);
    if (!isNaN(seed) && seed >= 0) fields.seed = String(seed);
    // target：生成目标描述（短边 / 画幅比 / 时长秒），与 seconds 字段同源。
    // 宽/高 Number() 转换加 Number.isFinite 守卫：非有限数（NaN 等）回退默认语义（宽 1280 / 高 720），
    // 避免 NaN 被 JSON.stringify 序列化成 null 传给上游
    const widthNum = Number(body.width ?? 1280);
    const heightNum = Number(body.height ?? 720);
    const width = Number.isFinite(widthNum) ? widthNum : 1280;
    const height = Number.isFinite(heightNum) ? heightNum : 720;
    fields.target = JSON.stringify({
      short_edge: Math.min(width, height),
      aspect_ratio: String(body.aspect_ratio || '16:9'),
      duration_seconds: duration
    });
    // conditions：参考以 data URI 内联提交（实测上游接受并消费，不再组装 input_reference/video_reference 文件 part）。
    // mixed reference：图片/音频/视频按 reference_ids 顺序语义排列（官方：condition order is semantic，
    // 提示词 <Picture N>/<Audio N>/<Video N> 按模态分别从 1 编号与之一一对应）。
    // role 枚举仅 keyframe|reference，固定 reference；type 按参考 kind 取 image|video|audio
    // （type:"video" 已实测通过 API 校验（生成阶段服务端环境缺陷另计）；type:"audio" 为官方文档支持、未实测）
    if (refFiles.length) {
      fields.conditions = JSON.stringify(refFiles.map(f => {
        const entry = {
          role: 'reference',
          type: f.kind === 'video' ? 'video' : (f.kind === 'audio' ? 'audio' : 'image'),
          uri: `data:${refDataUriContentType(f)};base64,${f.buffer.toString('base64')}`
        };
        if (entry.type === 'video') entry.start_time_seconds = 0;   // 官方字段：视频参考的起始偏移，官方示例恒带，默认 0
        return entry;
      }));
    } else {
      // 无参考（纯文生）：ref2va 分区要求 conditions ≥1 条 reference，注入占位参考图满足契约
      // CONFIG.videoPlaceholder 非空时读该文件作为占位图（contentType 按扩展名走 refDataUriContentType 映射），读失败回退内置中性灰图
      let buf = PLACEHOLDER_BUFFER, contentType = 'image/png';
      const custom = String(CONFIG.videoPlaceholder || '').trim();
      if (custom) {
        try {
          buf = fs.readFileSync(custom);
          contentType = refDataUriContentType({ filename: custom, contentType: '', kind: 'image' });
        } catch (e) {
          console.warn(`[video] 自定义占位图读取失败，回退内置中性灰图: ${custom} (${e && e.message || e})`);
        }
      }
      fields.conditions = JSON.stringify([{ role: 'reference', type: 'image', uri: `data:${contentType};base64,${buf.toString('base64')}` }]);
    }
    ({ body: mBody, boundary } = buildMultipart(fields, []));
  } catch (e) {
    const msg = '生成请求处理失败: ' + (e && e.message || e);
    log('[video] ' + msg);
    // 防御分支：SSE 已开始（当前流程此分支不可达，SSE 头在本段之后才写出）→ 走 SSE error + 任务表登记
    if (res.headersSent) {
      const t = createTask(referenceIds);
      saveTask(t.taskId, { status: 'error', error: msg, finishedAt: Date.now() });
      try { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify({ type: 'error', message: msg })}\n\n`); } catch (_) {}
      try { if (!res.destroyed && !res.writableEnded) res.end(); } catch (_) {}
      return;
    }
    return sendJson(res, 500, { error: msg });
  }

  // 为本次生成登记服务端任务：即使前端刷新/断连，任务也继续在后台完成，结果可通过 GET /api/video/tasks/:id 查到
  const task = createTask(referenceIds);
  const taskId = task.taskId;

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  const send = (obj) => {
    try { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (_) {}
  };
  send({ type: 'start', taskId });   // 首帧：告知前端任务 id（前端落库，刷新后可恢复/查询状态）

  const t0 = Date.now();
  let finished = false;
  const hbTimer = setInterval(() => {
    // 心跳沿用 ~2s 节奏；附最新 progress（前端只取 elapsed，多字段无害）
    const t = TASKS.get(taskId);
    const ev = { type: 'heartbeat', elapsed: Math.round((Date.now() - t0) / 1000) };
    const prog = t && Number(t.progress);
    if (t && Number.isFinite(prog)) ev.progress = prog;
    send(ev);
  }, 2000);
  const finish = () => {
    if (finished) return;
    finished = true;
    clearInterval(hbTimer);
    try { if (!res.destroyed && !res.writableEnded) res.end(); } catch (_) {}
  };
  // 统一收尾：登记任务表（刷新后可查）+ 若 SSE 仍存活实时推送结果/错误。
  // finished（客户端断开）只抑制实时推送，任务表登记照常执行 —— 刷新后仍可经 GET /api/video/tasks/:id 恢复。
  const finalize = async (patch, errPayload) => {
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
  const fail = (msg) => { log(`[video] ${taskId} error: ${msg}`); finalize({}, msg); };

  res.on('close', () => {
    // 客户端断开（刷新/关页）：只收尾 SSE 侧，绝不中止上游任务与轮询循环 —— 生成继续在后台跑，
    // 结果写入任务表，前端重开页面后通过 GET /api/video/tasks/:id 轮询恢复
    finish();
  });
  req.on('error', () => { /* 客户端请求异常同样只收尾 SSE，后台任务继续 */ finish(); });

  // ---- 提交上游异步任务：POST /v1/videos（multipart）→ 200 { id, status: "queued", ... } ----
  let rawBody = '';
  let created = null;
  try {
    const r = await upstreamRequest('/v1/videos', {
      method: 'POST',
      body: mBody,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      timeoutMs: 60 * 1000   // 提交仅为入队；排队/生成的等待时长由下方轮询与总超时兜底
    });
    if (r.statusCode >= 400) return fail(upstreamErrorMessage(r.statusCode, r.body));
    rawBody = r.body.toString();
  } catch (e) {
    return fail('上游服务不可用: ' + (e && e.message || e));
  }
  try { created = JSON.parse(rawBody || '{}'); } catch (_) { created = null; }
  if (!created || !created.id) return fail('上游响应异常（缺少任务 id）: ' + String(rawBody || '').slice(0, 300));
  log(`[video] ${taskId} 上游任务 ${created.id} status=${created.status || 'queued'}`);

  // ---- 轮询上游任务直至终态（客户端断开也不停，保证刷新后 GET /api/video/tasks/:id 可恢复）----
  const POLL_MS = Math.max(500, Number(CONFIG.videoPollMs) || 2000);
  const deadline = t0 + (Number(CONFIG.videoTimeoutMs) || 30 * 60 * 1000);
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // 轮询容错预算：5xx / 429 / 404（任务注册短暂延迟）/ 200-非 JSON 计入连续失败，连续 ≤5 拍重试，
  // 超阈值才判死；任一拍成功解析到 JSON 状态即重置 —— 避免网关瞬时抖动/HTML 错误页误杀任务或空转到总超时
  const POLL_FAIL_MAX = 5;
  let pollFails = 0;
  // /content 下载「仍在生成」重试预算：成功判定早于上游内容就绪（/content 报 in-progress/still）时不算失败，
  // 回到轮询循环继续等（顶部 sleep(POLL_MS) 即沿用 videoPollMs 间隔），连续 ≤5 次不判死；
  // 超阈值或其余下载错误才真正 fail。总超时 videoTimeoutMs（deadline）仍然生效。
  const CONTENT_RETRY_MAX = 5;
  let contentRetries = 0;
  while (true) {
    await sleep(POLL_MS);
    if (Date.now() > deadline) return fail('视频生成超时');
    let r;
    try {
      r = await upstreamRequest('/v1/videos/' + encodeURIComponent(created.id));
    } catch (_) { continue; }   // 单拍网络抖动不判死，等下一拍再试（总超时兜底）
    const code = r.statusCode;
    if (code >= 500 || code === 429 || code === 404) {
      // 可容错失败：计入连续失败预算，≤5 拍 continue 重试，超阈值才 fail
      if (++pollFails > POLL_FAIL_MAX) return fail(upstreamErrorMessage(code, r.body));
      continue;
    }
    // 其它 4xx（如 401/403/410）无重试意义，立即判死
    if (code >= 400) return fail(upstreamErrorMessage(code, r.body));
    let st = null;
    try { st = JSON.parse(r.body.toString() || '{}'); } catch (_) {}
    if (!st || typeof st !== 'object' || Array.isArray(st)) {
      // 200 但非 JSON（如网关 HTML 错误页）：计入同一连续失败预算，避免对错误页空转到总超时
      if (++pollFails > POLL_FAIL_MAX) return fail('轮询响应非 JSON: ' + String(r.body.toString() || '').slice(0, 120));
      continue;
    }
    pollFails = 0;   // 本拍成功解析到 JSON 状态，重置连续失败计数
    const status = String(st.status || '');
    // 失败判定：status 失败态 或 resp.error 真值（字符串直接用，对象 JSON 序列化）
    if (/(fail|error|cancel)/i.test(status) || st.error) {
      const msg = (st.error != null && st.error !== '')
        ? (typeof st.error === 'string' && st.error ? st.error : JSON.stringify(st.error))
        : `视频生成失败（status=${status || 'unknown'}）`;
      return fail(msg);
    }
    // 成功判定（严格，两级）：
    //   ① 直接成功：status 命中终态成功词 completed/succeed/success/done
    //     （in-progress/in_progress/processing/queued/pending 等在途态不含这些词，不会误命中）
    //   ② 兜底成功：status 存在、不属失败（上方已排除）、也不匹配在途态 queue/progress/pending/process/run，
    //     且产出严格非空 —— url / file_path 须为非空字符串，file_paths 须为非空数组
    //     （空串/空数组/非字符串一律不算产出，防止上游在途时带回占位 url/file_path 被误判终态）
    //   其余（status 缺失、非 JSON 应答兜成的 {}、在途态 + 空产出）一律继续轮询
    const hasOutput = (typeof st.url === 'string' && st.url.trim() !== '')
      || (typeof st.file_path === 'string' && st.file_path.trim() !== '')
      || (Array.isArray(st.file_paths) && st.file_paths.length > 0);
    const succeeded = /(completed|succeed|success|done)/i.test(status)
      || (status !== '' && !/(queue|progress|pending|process|run)/i.test(status) && hasOutput);
    if (succeeded) {
      // 成片下载：优先 /content 二进制流；不可用且 resp.url 为 http(s) 直链时改用。
      // 字节流交给现有 saveVideo 流程（落盘 → faststart → OSS → 登记参考 → poster）
      try {
        let stream;
        try {
          stream = await openUpstreamStream(`${CONFIG.upstream}/v1/videos/${encodeURIComponent(created.id)}/content`);
        } catch (e1) {
          if (!(typeof st.url === 'string' && /^https?:\/\//i.test(st.url))) {
            throw new Error('成片下载失败: /content 不可用且无有效 url（' + (e1 && e1.message || e1) + '）');
          }
          stream = await openUpstreamStream(st.url);
        }
        const file = await saveVideo(stream, sid);
        saveTask(taskId, { progress: 1 });   // 下载成功才置满进度（下载重试期间保持上游真实进度）
        log(`[video] done ${file.name} ${file.size}B -> ${file.url} (${Date.now() - t0}ms)`);
        return finalize({ url: file.url, id: file.name.replace('.mp4', ''), refId: file.refId, refName: file.refName }, '');
      } catch (e) {
        const msg = String(e && e.message || e);
        // 韧性：成功判定早于上游内容就绪（/content 或 url 下载报 in-progress / in_progress / still）时不算失败，
        // 计入连续重试预算，continue 回到轮询循环继续等（顶部 sleep(POLL_MS) 即沿用 videoPollMs 间隔，
        // 顶部 deadline 检查保证 videoTimeoutMs 总超时仍然生效）；连续 CONTENT_RETRY_MAX 次仍未就绪、
        // 或其余下载错误才真正 fail
        if (/(in-progress|in_progress|still)/i.test(msg)) {
          if (++contentRetries > CONTENT_RETRY_MAX) return fail('视频落盘失败: ' + msg);
          log(`[video] ${taskId} 成片未就绪（${contentRetries}/${CONTENT_RETRY_MAX}），回到轮询继续等待: ${msg}`);
          continue;
        }
        return fail('视频落盘失败: ' + msg);
      }
    }
    // 仍在排队/生成：每拍更新任务表（保持 running + 最新 progress），等下一拍
    const patch = { status: 'running' };
    const prog = Number(st.progress);
    if (Number.isFinite(prog)) patch.progress = prog;
    saveTask(taskId, patch);
  }
}

// ===== vLLM 分支（旧同步协议）：Vue(JSON) ↔ SSE ↔ 上游同步接口 =====
// 不再让前端直接传 multipart。前端先把参考文件上传到后端缓存（/api/refs，拿到 id），
// 请求只带 JSON（参数 + reference_ids）；这里从缓存取回参考文件重新拼 multipart 转给上游同步接口
// POST /v1/videos/sync（每个参考一个 input_references 二进制 part）。因此历史会话复原时无需重新上传
// 参考，秒级可直接再生成。等待期间持续向 Vue 推送 SSE heartbeat 进度，上游返回成片（mp4）后落盘并以
// SSE done 推送结果 URL。
async function videoGenerateVllm(req, res) {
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
