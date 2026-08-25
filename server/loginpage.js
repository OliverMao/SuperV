import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { CONFIG } from './config.js';
import { sendJson } from './util.js';
import { log } from './logger.js';

const LOGIN_VIDEO_DIR = CONFIG.loginVideoDir;

// 已扫描过的原片（幂等：避免每次列表请求都重复压缩检查/压缩）
const scanned = new Set();

function exists(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}
function isWeb(name) { return name.includes('_web.'); }
function webNameOf(raw) { return raw.replace(/\.mp4$/, '_web.mp4'); }

// 用 ffmpeg 压缩单条原片 → _web.mp4（去音频 / 竖屏缩到 960p / CRF 27 / faststart）
function compressOne(raw) {
  return new Promise((resolve) => {
    const input = path.join(LOGIN_VIDEO_DIR, raw);
    const output = path.join(LOGIN_VIDEO_DIR, webNameOf(raw));
    // _web 已存在（幂等）→ 无压力直接通过
    if (exists(output)) return resolve(webNameOf(raw));

    execFile(CONFIG.ffmpeg, [
      '-y', '-i', input,
      '-vf', 'scale=-2:960',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '27',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      '-an', output
    ], (err) => {
      if (err) {
        log(`[loginpage] 压缩失败 ${raw}: ${err && err.message || err}`);
        return resolve(null);
      }
      log(`[loginpage] 已自动压缩 ${raw} -> ${webNameOf(raw)}（加入播放列表）`);
      resolve(webNameOf(raw));
    });
  });
}

// 扫描目录：找出所有未压缩的原片（.mp4 且非 _web），逐个后台压缩；已存在 _web 的直接跳过
export function scanLoginVideos() {
  return new Promise((resolve) => {
    fs.readdir(LOGIN_VIDEO_DIR, async (err, files) => {
      if (err) {
        if (err.code === 'ENOENT') { try { fs.mkdirSync(LOGIN_VIDEO_DIR, { recursive: true }); } catch (_) {} }
        return resolve([]);
      }
      const raws = [];
      for (const f of files) {
        if (isWeb(f)) continue;                       // 压缩成品不入列
        if (scanned.has(f)) continue;                 // 已检查过，跳过
        scanned.add(f);
        const web = webNameOf(f);
        if (!exists(path.join(LOGIN_VIDEO_DIR, web))) raws.push(f);   // 没有对应压缩版 → 需压缩
      }
      // 后台逐个压缩（成功后保留在 scanned 避免重复检查；失败移除 → 下次请求/重启仍会重试）
      for (const raw of raws) {
        const web = await compressOne(raw);
        if (web) log(`[loginpage] 播放列表 +${web}`);
        else scanned.delete(raw);
      }
      resolve();
    });
  });
}

// 后端启动时调用：确保所有新增原片都有压缩版进播放列表
export function initLoginVideos() {
  scanLoginVideos().catch((e) => log(`[loginpage] 启动扫描失败: ${e && e.message || e}`));
}

// 仅返回压缩版（播放列表）：运行时新增原片也会在请求时补扫/补压缩
export function listLoginVideos(req, res) {
  scanLoginVideos().then(() => {
    fs.readdir(LOGIN_VIDEO_DIR, (err, files) => {
      if (err) {
        if (err.code === 'ENOENT') return sendJson(res, 200, { videos: [] });
        return sendJson(res, 500, { error: '读取登录页视频目录失败: ' + err.message });
      }
      const videos = files
        .filter((f) => f.endsWith('.mp4') && isWeb(f))
        .sort();
      sendJson(res, 200, { videos });
    });
  }).catch(() => sendJson(res, 200, { videos: [] }));
}

// ===== GET /api/login/video/<name>：交付背景视频（流式，支持 Range 断点续传）=====
export function serveLoginVideo(req, res, urlPath) {
  const name = path.basename(urlPath);
  if (!/^[A-Za-z0-9_.-]+\.mp4$/.test(name)) {   // 防目录穿越 / 越权读取
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  const web = isWeb(name) ? name : webNameOf(name);   // 请求原片名 → 自动换压缩版，避免误用大文件
  const filePath = path.join(LOGIN_VIDEO_DIR, web);
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const total = stat.size;
    const range = req.headers.range;

    if (!range) {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': total,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600'
      });
      return fs.createReadStream(filePath).pipe(res);
    }

    // 单区间 Range；多区间/非法 → 退回完整 200
    const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!m || (m[1] === '' && m[2] === '')) {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': total,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'public, max-age=3600'
      });
      return fs.createReadStream(filePath).pipe(res);
    }

    let start, end;
    if (m[1] === '') {
      start = Math.max(0, total - Number(m[2]));
      end = total - 1;
    } else {
      start = Number(m[1]);
      end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
    }
    if (start > end || start >= total) {
      res.writeHead(416, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Range': `bytes */${total}`
      });
      return res.end();
    }

    res.writeHead(206, {
      'Content-Type': 'video/mp4',
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'public, max-age=3600'
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  });
}
