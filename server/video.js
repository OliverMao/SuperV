import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import http from 'http';
import https from 'https';
import { CONFIG } from './config.js';
import { log } from './logger.js';

// 上游协议选择
const upstreamUrl = new URL(CONFIG.upstream);
const upstreamModule = upstreamUrl.protocol === 'https:' ? https : http;

// ===== 视频结果落盘（server/data/videos/，7 天自动清理）=====
const VIDEO_DIR = CONFIG.videoDir;
fs.mkdirSync(VIDEO_DIR, { recursive: true });

export function saveVideo(buf) {
  const name = `video_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}.mp4`;
  fs.writeFileSync(path.join(VIDEO_DIR, name), buf);
  cleanupVideos();
  return { name };
}

function cleanupVideos() {
  const cutoff = Date.now() - CONFIG.videoTtlMs;
  try {
    for (const f of fs.readdirSync(VIDEO_DIR)) {
      const p = path.join(VIDEO_DIR, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
}

// ===== POST /api/video/generate：Vue ↔ SSE ↔ 上游同步接口 =====
// 视频生成「不使用异步接口」：上游调用同步接口 POST /v1/videos/sync（一次阻塞返回成片，
// 不做 async submit + task_id 异步流程）。等待期间持续向 Vue 推送 SSE heartbeat 进度，
// 上游返回成片（mp4）后落盘并以 SSE done 事件把结果 URL 推给 Vue。
export function videoGenerate(req, res) {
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
  const target = new URL(CONFIG.upstream + '/v1/videos/sync');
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

// ===== GET /api/video/result/<file>：交付落盘的成片 =====
export function serveVideoResult(req, res, urlPath) {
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
