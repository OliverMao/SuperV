import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson } from './util.js';
import {
  isOssEnabled, refKey, uploadFile, uploadBuffer, downloadObject,
  keyDirectOrPresigned, deleteObject
} from './oss.js';

// ===== 参考文件缓存（用户上传的图/视频/音频）=====
// 用途：前端把参考文件上传到后端，后端按内容哈希（sha256）生成稳定 id；
//       历史对话只存 { name, kind, id }，复原或再次生成时按 id 取回文件，
//       拼进上游 multipart 重新提交——不再需要用户重新上传。
//
// 存储策略（OSS 优先，自动降级）：
//   · OSS 启用：文件内容上传至 <prefix>/refs/<sha256>（对象键写进元数据），
//     前端经 GET /api/refs/<id> 302 重定向直连 OSS 拉取；后端不再持久化二进制（不占磁盘）。
//   · OSS 未启用 / 上传失败：回退本地缓存 server/data/refs/，按原 TTL 清理。
// 元数据（.json，极小）始终本地保存，用于 id→对象键/展示信息映射。
const REF_DIR = CONFIG.refDir;
fs.mkdirSync(REF_DIR, { recursive: true });

const REF_ID_RE = /^[0-9a-f]{64}$/;      // sha256 hex

function refDataFile(id) { return path.join(REF_DIR, id + '.bin'); }
function refMetaFile(id) { return path.join(REF_DIR, id + '.json'); }

export function refExists(id) {
  if (!REF_ID_RE.test(id) || !fs.existsSync(refMetaFile(id))) return false;
  if (fs.existsSync(refDataFile(id))) return true;        // 本地兜底副本存在
  try { return !!JSON.parse(fs.readFileSync(refMetaFile(id), 'utf8')).objectKey; } // OSS 主存
  catch (_) { return false; }
}
export function readRefMeta(id) {
  try { return JSON.parse(fs.readFileSync(refMetaFile(id), 'utf8')); }
  catch (_) { return { id, name: 'ref', kind: 'image', contentType: 'application/octet-stream' }; }
}
// 取回参考文件二进制（供深度视频 / 重拼 multipart 等后台任务复用；不存在返回 null）
// OSS 主存：按对象键下载（回到内存）；本地兜底：直接读盘。
export async function readRefBuffer(id) {
  const meta = readRefMeta(id);
  if (meta.objectKey && isOssEnabled()) {
    const buf = await downloadObject(meta.objectKey);
    if (buf) return buf;
  }
  return (fs.existsSync(refDataFile(id)) && refExists(id)) ? fs.readFileSync(refDataFile(id)) : null;
}
export function missingRefIds(ids) {
  return (ids || []).filter(id => !refExists(id));
}

// 统一落库：走 OSS（成功只存元数据）或本地兜底（写 <id>.bin + 元数据）。
// src: { buf: Buffer } 或 { file: 本地临时文件路径 }。返回 { id, name, kind }。
// sid：可选会话 id，OSS 对象键按「kagent/session-<sid>/ref/<id>」会话化分目录。
async function storeRef(id, opts, src, sid) {
  const name = String(opts.name || 'ref').slice(0, 240);
  const kind = opts.kind || 'image';
  const contentType = opts.contentType || 'application/octet-stream';
  const size = src.buf ? src.buf.length : (opts.size || 0);
  let objectKey = '';
  if (isOssEnabled()) {
    const key = refKey(id, sid);
    const url = src.buf
      ? await uploadBuffer(key, src.buf, contentType)
      : await uploadFile(key, src.file, contentType);
    if (url) objectKey = key;
  }
  if (src.buf) {
    if (!objectKey) fs.writeFileSync(refDataFile(id), src.buf);   // 仅回退/未启用时落本地
  } else {
    try {
      if (objectKey) { fs.unlinkSync(src.file); }                  // OSS 成功：删临时文件，不占磁盘
      else { fs.renameSync(src.file, refDataFile(id)); }           // 回退：临时文件转正式本地缓存
    } catch (_) { try { fs.unlinkSync(src.file); } catch (__) {} }
  }
  fs.writeFileSync(refMetaFile(id), JSON.stringify({
    id, name, kind, contentType, size, createdAt: Date.now(),
    ...(objectKey ? { objectKey } : {})
  }));
  cleanupRefs();
  log(`[refs] cached ${id} ${kind} ${size}B${objectKey ? ` -> ${objectKey}` : ' (local)'}`);
  return { id, name, kind };
}

// 把二进制内容按内容哈希缓存为参考文件（深度视频产物等共用入口）。
// 同内容重复 → 命中同一 id，天然去重。返回 { id, name, kind }；buf 为空返回 null。
export async function cacheRefBuffer(buf, opts = {}, sid) {
  if (!buf || !buf.length) return null;
  const id = crypto.createHash('sha256').update(buf).digest('hex');
  return storeRef(id, opts, { buf }, sid);
}

function cleanupRefs() {
  const cutoff = Date.now() - CONFIG.refTtlMs;
  try {
    for (const f of fs.readdirSync(REF_DIR)) {
      if (!/\.(json|bin|tmp)$/.test(f)) continue;
      const p = path.join(REF_DIR, f);
      try {
        if (fs.statSync(p).mtimeMs >= cutoff) continue;
        // 过期：先取对象键异步顺带清 OSS，再删本地元数据/兜底文件
        let objectKey = '';
        if (f.endsWith('.json')) {
          try { objectKey = JSON.parse(fs.readFileSync(p, 'utf8')).objectKey || ''; } catch (_) {}
          const bin = p.replace(/\.json$/, '.bin');
          try { fs.unlinkSync(bin); } catch (_) {}
        }
        fs.unlinkSync(p);
        if (objectKey && isOssEnabled()) deleteObject(objectKey).catch(() => {});
      } catch (_) {}
    }
  } catch (_) {}
}

// ===== POST /api/refs：参考文件上传（raw body + 查询/头带 name、kind、session）=====
// 流式写入临时文件并在传输中计算 sha256 → 落 OSS/本地缓存（大文件不整块进内存）。
// session（x-session）用于把对象键会话化：kagent/session-<sid>/ref/<id>。
export async function uploadRef(req, res) {
  const q = new URL(req.url, 'http://h3.local').searchParams;
  const name = String(q.get('name') || req.headers['x-file-name'] || 'ref').slice(0, 240);
  const kind = String(q.get('kind') || req.headers['x-file-kind'] || 'image');
  const sid = String(q.get('session') || req.headers['x-session'] || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  const contentType = String(req.headers['content-type'] || 'application/octet-stream');
  const MAX = 200 * 1024 * 1024;

  const tmp = path.join(REF_DIR, 'up_' + Date.now().toString(36) + '_' + crypto.randomBytes(4).toString('hex'));
  const hash = crypto.createHash('sha256');
  let size = 0;
  try {
    const hashT = new Transform({
      transform(c, _enc, cb) {
        size += c.length;
        if (size > MAX) { cb(new Error('too_large')); return; }
        hash.update(c);
        cb(null, c);
      }
    });
    await pipeline(req, hashT, fs.createWriteStream(tmp));
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    const tooLarge = e && e.message === 'too_large';
    log(`[refs] upload error: ${tooLarge ? '超过 200MB 上限' : (e && e.message || e)}`);
    if (tooLarge) { if (!res.headersSent) sendJson(res, 413, { error: '参考文件过大（上限 200MB）' }); }
    else if (!res.headersSent) sendJson(res, 500, { error: '读取上传内容失败' });
    else { try { res.destroy(); } catch (_) {} }
    return;
  }
  if (size === 0) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    return sendJson(res, 400, { error: '空文件' });
  }
  const id = hash.digest('hex');
  const meta = await storeRef(id, { name, kind, contentType, size }, { file: tmp }, sid);
  return sendJson(res, 200, meta);
}

// ===== GET /api/refs/<id>：交付参考文件（供复原会话展示缩略图/预览）=====
// OSS 托管：302 重定向到 OSS 直链/预签名，浏览器直接向 OSS 拉取（大文件不过后端）；
// 本地兜底：流式交付（带 Range）。
export async function serveRef(req, res, id) {
  if (!refExists(id)) return sendJson(res, 404, { error: '参考文件不存在或已过期' });
  if (id.includes('/')) return sendJson(res, 403, { error: 'Forbidden' });
  const meta = readRefMeta(id);
  if (meta.objectKey && isOssEnabled()) {
    try {
      const url = await keyDirectOrPresigned(meta.objectKey);
      if (url) {
        res.writeHead(302, { Location: url, 'Cache-Control': 'no-cache' });
        return res.end();
      }
    } catch (_) {}
  }
  const ct = meta.contentType || 'application/octet-stream';
  const filePath = refDataFile(id);
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) return sendJson(res, 404, { error: '参考文件不存在' });
    const total = stat.size;
    const base = { 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=86400' };
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      let start = m && m[1] ? parseInt(m[1], 10) : 0;
      let end = m && m[2] ? parseInt(m[2], 10) : total - 1;
      if (isNaN(start)) start = 0;
      if (isNaN(end) || end >= total) end = total - 1;
      if (start > end || start < 0) {
        res.writeHead(416, { 'Content-Range': `bytes */${total}` });
        return res.end();
      }
      res.writeHead(206, Object.assign({}, base, {
        'Content-Type': ct, 'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${total}`
      }));
      fs.createReadStream(filePath, { start, end }).pipe(res);
    } else {
      res.writeHead(200, Object.assign({}, base, { 'Content-Type': ct, 'Content-Length': total }));
      fs.createReadStream(filePath).pipe(res);
    }
  });
}

// ===== 组装上游 multipart：fields + 参考文件（part 名由调用方按上游协议指定）=====
export function buildMultipart(fields, files) {
  const boundary = '----h3web-' + Date.now().toString(36) + '-' + crypto.randomBytes(6).toString('hex');
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  for (const f of files) {
    const filename = String(f.filename || 'ref').replace(/[^\w.\-()\[\] ]+/g, '_');
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${f.field}"; filename="${filename}"\r\nContent-Type: ${f.contentType}\r\n\r\n`
    ));
    parts.push(f.buffer);
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(parts), boundary };
}

// 按 id 从缓存（OSS 或本地）取回参考文件，组装成上游 requested 的 input_references parts
// 每个条目附 kind（image|video|audio），供调用方按参考类型映射上游 multipart 的 part 名
// （如 SGLang 视频层：image → input_reference、video → video_reference）
export async function resolveRefParts(ids) {
  const files = [];
  for (const id of (ids || [])) {
    if (!refExists(id)) continue;
    const meta = readRefMeta(id);
    const buffer = await readRefBuffer(id);
    if (!buffer) continue;
    files.push({
      field: 'input_references',
      filename: meta.name || 'ref',
      contentType: meta.contentType || 'application/octet-stream',
      buffer,
      kind: meta.kind || 'image'
    });
  }
  return files;
}
