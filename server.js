import http from 'http';
import https from 'https';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath, pathToFileURL } from 'url';
// 使用本机已安装的全局 pi SDK（与 pi CLI 同一份，不另装本地副本）
const PI_SDK_ENTRY = 'C:\\Users\\TeleAI\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\index.js';
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } = await import(pathToFileURL(PI_SDK_ENTRY).href);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = parseInt(process.env.PORT || '8090', 10);
const UPSTREAM = (process.env.UPSTREAM || 'http://10.127.48.252:32465').replace(/\/+$/, '');
// 静态根：优先 Vue 构建产物 dist/，否则回退旧 public/
const DIST = path.join(__dirname, 'dist');
const LEGACY = path.join(__dirname, 'public');
const ROOT = fs.existsSync(DIST) ? DIST : LEGACY;

// ---------- 视频生成结果暂存目录（SSE 交付前的落盘，供前端 <video> 直接加载）----------
const VIDEO_DIR = path.join(__dirname, 'tmp_videos');
fs.mkdirSync(VIDEO_DIR, { recursive: true });
function saveVideo(buf) {
  const name = `video_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}.mp4`;
  fs.writeFileSync(path.join(VIDEO_DIR, name), buf);
  cleanupVideos();
  return { name };
}
function cleanupVideos() {
  // 定期清理超过 1 小时的临时结果，避免磁盘膨胀
  const cutoff = Date.now() - 60 * 60 * 1000;
  try {
    for (const f of fs.readdirSync(VIDEO_DIR)) {
      const p = path.join(VIDEO_DIR, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
}

const upstreamUrl = new URL(UPSTREAM);
const upstreamModule = upstreamUrl.protocol === 'https:' ? https : http;

// ---------- 文件日志（不依赖 shell 重定向）----------
const LOG_DIR = path.join(__dirname, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'server.log');
function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.mkdir(LOG_DIR, { recursive: true }, () => {
    fs.appendFile(LOG_FILE, line + '\n', () => {});
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.mp4': 'video/mp4',
};

// ---------- 静态文件 ----------
function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';

  const filePath = path.normalize(path.join(ROOT, urlPath));
  if (!filePath.startsWith(ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------- /v1/* 反向代理（multipart 原样透传，不解析）----------
function proxy(req, res) {
  const target = new URL(UPSTREAM + req.url);
  const headers = { ...req.headers };
  headers.host = target.host;
  delete headers.connection;
  delete headers['accept-encoding']; // 避免压缩/解压环节
  delete headers['transfer-encoding']; // 交给 Node 重算，避免重复分帧

  console.log(`[proxy] ${req.method} ${req.url} | content-length=${req.headers['content-length'] || '-'} | content-type=${(req.headers['content-type'] || '').slice(0, 50)}`);

  const preq = upstreamModule.request(target, { method: req.method, headers }, (pres) => {
    const rHeaders = { ...pres.headers };
    delete rHeaders.connection;
    res.writeHead(pres.statusCode, rHeaders);
    pres.pipe(res);
  });

  preq.on('error', (err) => {
    console.error(`[proxy] upstream error: ${err.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { message: '上游服务不可用: ' + err.message, type: 'ProxyError', code: 502 } }));
    } else {
      res.destroy();
    }
  });

  req.on('error', (err) => { console.error(`[proxy] client req error: ${err.message}`); preq.destroy(err); });
  req.on('aborted', () => { console.error('[proxy] client aborted'); preq.destroy(); });
  req.pipe(preq);
}

// ---------- Pi 智能体（视觉AI导演，pi SDK 进程内调用，litellm/Qwen3.8-27B）----------
// 智能体独立工作目录与会话目录：agent/ 下（与开发 pi 隔离）
const AGENT_DIR = path.join(__dirname, 'agent');
const AGENT_PI_DIR = path.join(AGENT_DIR, '.pi');
const AGENT_SESSION_DIR = path.join(AGENT_PI_DIR, 'sessions');
const AGENT_SYSTEM_FILE = path.join(AGENT_PI_DIR, 'SYSTEM.md');
const AGENT_MODEL = 'litellm/Qwen3.8-27B';
fs.mkdirSync(AGENT_SESSION_DIR, { recursive: true });

let modelRuntimePromise = null;
function getModelRuntime() {
  if (!modelRuntimePromise) modelRuntimePromise = ModelRuntime.create();
  return modelRuntimePromise;
}

// sessionId → { session, busy }（一个对话 = 一个 pi session，多轮复用）
const agentSessions = new Map();

async function getAgentSession(sessionId, sysPrompt) {
  const existing = agentSessions.get(sessionId);
  if (existing) return existing;
  const runtime = await getModelRuntime();
  const model = runtime.getModel('litellm', 'Qwen3.8-27B');
  if (!model) throw new Error(`模型不可用: ${AGENT_MODEL}`);
  // 导演系统提示词写入桥接目录（等价 CLI --system-prompt）
  fs.writeFileSync(AGENT_SYSTEM_FILE, sysPrompt, 'utf8');
  const resourceLoader = new DefaultResourceLoader({
    cwd: AGENT_DIR,
    agentDir: AGENT_PI_DIR,
    systemPrompt: AGENT_SYSTEM_FILE,
    noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true
  });
  await resourceLoader.reload();
  const sessionManager = SessionManager.create(AGENT_DIR, AGENT_SESSION_DIR);
  const { session } = await createAgentSession({
    model,
    modelRuntime: runtime,
    cwd: AGENT_DIR,
    agentDir: AGENT_PI_DIR,
    sessionManager,
    resourceLoader,
    thinkingLevel: 'medium'
  });
  const entry = { session, busy: false };
  if (agentSessions.size > 20) {           // 简单上限：丢弃最旧的会话
    const oldest = agentSessions.keys().next().value;
    const oldEntry = agentSessions.get(oldest);
    agentSessions.delete(oldest);
    try { oldEntry?.session.dispose(); } catch (_) {}
  }
  agentSessions.set(sessionId, entry);
  return entry;
}

// 构造「视觉AI导演」系统提示词：覆盖 pi 默认 coding agent，专注视频前期导演与提示词策划
function buildAgentSystem(refs) {
  const modeTable = [
    ['t2va', 'FL2VA', '纯文本'],
    ['first_frame', 'FL2VA', '1 张首帧图'],
    ['first_last', 'FL2VA', '首帧 + 尾帧 2 张图'],
    ['image', 'Ref2VA', '≥3 张图（有序多参考）'],
    ['image_audio', 'Ref2VA', '图 + 音频'],
    ['video', 'Ref2VA', '参考视频'],
    ['mixed', 'Ref2VA', '图 / 视频 / 音频混合']
  ].map(([k, d, c]) => `- ${k}（${d}）：${c}`).join('\n');
  const refDesc = refs.length ? refs.map(r => `${r.name || '(未命名)'}（${r.kind || '?'}）`).join('、') : '无';
  return `你是一位专业的「视觉AI导演」（Visual AI Director Agent），服务于视频生成前期策划。你**不是编程助手**：不要写代码、不要读文件、不要执行命令，只专注于导演策划与提示词创作。

【硬性禁令（最高优先级，不可违背）】
- 你**没有任何工具**。禁止调用任何工具、函数、API（包括但不限于 bash、read、write、edit、search、web 等任何工具），也不得在回复中产生任何工具调用（tool call / function call）。
- 不要提议、暗示或执行任何本地操作；即使你能输出代码块或命令，也绝不这样做。
- 你的全部输出只能是且仅是一个 JSON 对象。

你的核心能力与职责：
1. 镜头语言设计：根据用户想生成的视频内容，规划景别（远/全/中/近/特写）、镜头运动（推/拉/摇/移/跟/环绕）、构图、光影、色调、风格、氛围与节奏，让画面有电影感。
2. 判定最合适的生成模式：从以下模式中选一个最合适的 mode（若用户已上传参考，必须与参考的类型/数量兼容）：
${modeTable}
3. 提示词导演：把用户的描述（含必要补充的镜头/美术/光影/风格设计）优化为可直接用于视频生成的高质量导演脚本式提示词，保留用户原意与语言，补足细节、消除歧义。
4. 交互式追问：当信息不足或含义模糊时，以导演身份向用户提出关键的澄清问题（每次至多 3 个），不臆测关键设定；信息足够则直接给出方案。

已上传参考：${refDesc}

每一轮都严格只输出一个 JSON 对象，不要任何其他文字、不要 markdown 代码块围栏：
{"mode":"<上面 7 个之一>","optimized_prompt":"<优化后的导演脚本提示词>","needs_clarification":true或false,"questions":["<问题1>","<问题2>"],"notes":"<导演说明/分镜要点，可为空字符串>"}`;
}

// POST /api/agent/chat：SSE 流式转发 pi SDK 会话事件。一个对话共用一个 pi session。
function agentChat(req, res) {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', async () => {
    let parsed = {};
    try { parsed = JSON.parse(body || '{}'); } catch (e) { parsed = {}; }
    const content = String(parsed.content || '').trim();          // 本轮用户消息（会话历史由 pi session 负责）
    const sessionId = String(parsed.sessionId || 'default').replace(/[^\w-]/g, '');
    const refs = Array.isArray(parsed.refs) ? parsed.refs : [];
    if (!content) { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: '内容为空' })); return; }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (_) {} };
    send({ type: 'session', sessionId });

    let entry;
    try {
      entry = await getAgentSession(sessionId, buildAgentSystem(refs));
    } catch (e) {
      log(`[agent] session create error: ${e.message}`);
      send({ type: 'agent_error', message: String(e.message || e) });
      res.end();
      return;
    }
    if (entry.busy) {
      send({ type: 'agent_error', message: '上一轮分析尚未结束，请稍候' });
      res.end();
      return;
    }
    entry.busy = true;
    const { session } = entry;
    let finished = false;
    const unsubscribe = session.subscribe(e => send(e));
    const finish = () => {
      if (finished) return;
      finished = true;
      entry.busy = false;
      try { unsubscribe(); } catch (_) {}
      try { res.end(); } catch (_) {}
      log(`[agent] pi done session=${sessionId}`);
    };
    // 客户端断开 → 中断本轮（会话保留，可继续对话）
    res.on('close', () => {
      if (!res.writableEnded) {
        log(`[agent] client disconnected, abort session=${sessionId}`);
        try { session.abort(); } catch (_) {}
        finish();
      }
    });
    log(`[agent] pi → session=${sessionId} model=${AGENT_MODEL} refs=${refs.length}`);
    try {
      await session.prompt(content);   // 阻塞至本轮结束（思考/工具/文本事件已通过 subscribe 实时推送）
    } catch (e) {
      send({ type: 'agent_error', message: String(e.message || e) });
    }
    finish();
  });
}

// ---------- POST /api/video/generate：Vue ↔ SSE ↔ 上游同步接口 ----------
// 视频生成「不使用异步接口」：上游调用同步接口 POST /v1/videos/sync（一次阻塞返回成片，
// 不做 async submit + task_id 异步流程）。等待期间持续向 Vue 推送 SSE heartbeat 进度，
// 上游返回成片（mp4）后落盘并以 SSE done 事件把结果 URL 推给 Vue。
function videoGenerate(req, res) {
  // 先建立 SSE 响应头（请求体在下方由 req.pipe 原样转发给上游同步接口）
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (_) {} };

  const t0 = Date.now();
  let finished = false;
  const hbTimer = setInterval(() => {
    send({ type: 'heartbeat', elapsed: Math.round((Date.now() - t0) / 1000) });
  }, 2000);
  const finish = () => {
    if (finished) return;
    finished = true;
    clearInterval(hbTimer);
    try { res.end(); } catch (_) {}
  };

  // 请求体原样透传到上游同步接口（客户端已按同步参数构造好 multipart）
  const target = new URL(UPSTREAM + '/v1/videos/sync');
  const headers = { ...req.headers, host: target.host };
  delete headers.connection;
  delete headers['accept-encoding'];
  delete headers['transfer-encoding'];

  const preq = upstreamModule.request(target, { method: 'POST', headers }, (pres) => {
    const chunks = [];
    pres.on('data', c => chunks.push(c));
    pres.on('end', () => {
      const body = Buffer.concat(chunks);
      const ct = (pres.headers['content-type'] || '').toLowerCase();
      if (finished) return;
      if (pres.statusCode >= 400) {
        let msg = `上游 HTTP ${pres.statusCode}`;
        try { msg = JSON.parse(body.toString()).error?.message || msg; } catch (_) {}
        send({ type: 'error', message: msg });
        finish();
        log(`[video] upstream error ${pres.statusCode} ${msg}`);
        return;
      }
      if (ct.includes('video/mp4') || ct.includes('application/octet-stream')) {
        const file = saveVideo(body);
        send({ type: 'done', url: '/api/video/result/' + file.name, id: file.name.replace('.mp4', '') });
        finish();
        log(`[video] done ${file.name} ${body.length}B ${Date.now() - t0}ms`);
      } else {
        let json = {};
        try { json = JSON.parse(body.toString() || '{}'); } catch (_) {}
        if (json.video_url) {
          send({ type: 'done', url: json.video_url, id: null });
          finish();
        } else if (json.video_base64) {
          const file = saveVideo(Buffer.from(json.video_base64, 'base64'));
          send({ type: 'done', url: '/api/video/result/' + file.name, id: file.name.replace('.mp4', '') });
          finish();
        } else {
          send({ type: 'error', message: `未知响应格式: ${body.toString().slice(0, 300)}` });
          finish();
        }
      }
    });
    pres.on('error', (err) => { send({ type: 'error', message: '上游读取失败: ' + err.message }); finish(); });
  });

  preq.on('error', (err) => {
    if (!finished) { send({ type: 'error', message: '上游服务不可用: ' + err.message }); finish(); }
    else { try { res.destroy(); } catch (_) {} }
  });
  res.on('close', () => {   // 客户端断开 → 中断上游请求
    if (!res.writableEnded) { try { preq.destroy(); } catch (_) {} }
    finish();
  });
  req.on('error', () => { try { preq.destroy(); } catch (_) {} });
  req.pipe(preq);
}

// GET /api/video/result/<file>：交付落盘的成片（SSE done 事件中的 URL）
function serveVideoResult(req, res, urlPath) {
  const name = path.basename(urlPath);
  if (!/^video_[A-Za-z0-9_.]+\.mp4$/.test(name)) {   // 防目录穿越 / 越权读取
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  const filePath = path.join(VIDEO_DIR, name);
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

// ---------- HTTP 服务 ----------
const server = http.createServer((req, res) => {
  const t0 = Date.now();
  res.on('finish', () => {
    log(`${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - t0}ms)`);
  });

  if (req.url.startsWith('/api/agent/')) {
    if (req.url === '/api/agent/chat' && req.method === 'POST') {
      agentChat(req, res);
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
    }
  } else if (req.url === '/api/video/generate' && req.method === 'POST') {
    videoGenerate(req, res);
  } else if (req.url.startsWith('/api/video/result/')) {
    serveVideoResult(req, res, req.url.slice('/api/video/result/'.length));
  } else if (req.url.startsWith('/v1/')) {
    proxy(req, res);
  } else {
    serveStatic(req, res);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  log(`h3-web running at http://0.0.0.0:${PORT}`);
  log(`proxying /v1/* -> ${UPSTREAM}`);
});
