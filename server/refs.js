import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson } from './util.js';

// ===== 参考文件缓存（server/data/refs/，按内容哈希去重，30 天自动清理）=====
// 用途：前端把参考文件（图/视频/音频）上传到后端缓存，得到稳定 id；
//       历史对话只存 { name, kind, id }，复原或再次生成时按 id 从缓存取回文件，
//       拼进上游 multipart 重新提交——不再需要用户重新上传。
const REF_DIR = CONFIG.refDir;
fs.mkdirSync(REF_DIR, { recursive: true });

const REF_ID_RE = /^[0-9a-f]{64}$/;      // sha256 hex

function refDataFile(id) { return path.join(REF_DIR, id + '.bin'); }
function refMetaFile(id) { return path.join(REF_DIR, id + '.json'); }

export function refExists(id) {
  return REF_ID_RE.test(id) && fs.existsSync(refDataFile(id)) && fs.existsSync(refMetaFile(id));
}
export function readRefMeta(id) {
  try { return JSON.parse(fs.readFileSync(refMetaFile(id), 'utf8')); }
  catch (_) { return { id, name: 'ref', kind: 'image', contentType: 'application/octet-stream' }; }
}
// 取回缓存的参考文件二进制（供深度视频等后台任务复用；不存在返回 null）
export function readRefBuffer(id) {
  return refExists(id) ? fs.readFileSync(refDataFile(id)) : null;
}
export function missingRefIds(ids) {
  return (ids || []).filter(id => !refExists(id));
}

// 把二进制内容按内容哈希缓存为参考文件（上传 / 深度视频产物等共用入口）。
// 同一内容重复 → 命中同一 id，天然去重。返回 { id, name, kind }；buf 为空返回 null。
export function cacheRefBuffer(buf, opts = {}) {
  if (!buf || !buf.length) return null;
  const id = crypto.createHash('sha256').update(buf).digest('hex');
  const name = String(opts.name || 'ref').slice(0, 240);
  const kind = opts.kind || 'image';
  fs.writeFileSync(refDataFile(id), buf);
  fs.writeFileSync(refMetaFile(id), JSON.stringify({
    id, name, kind,
    contentType: opts.contentType || 'application/octet-stream',
    size: buf.length, createdAt: Date.now()
  }));
  cleanupRefs();
  log(`[refs] cached ${id} ${kind} ${buf.length}B`);
  return { id, name, kind };
}

function cleanupRefs() {
  const cutoff = Date.now() - CONFIG.refTtlMs;
  try {
    for (const f of fs.readdirSync(REF_DIR)) {
      const p = path.join(REF_DIR, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); } catch (_) {}
    }
  } catch (_) {}
}

// ===== POST /api/refs：参考文件上传（raw body + 查询/头带 name、kind）=====
// 按内容哈希生成稳定 id：同一文件重复上传命中同一 id，节省空间并天然去重。
export async function uploadRef(req, res) {
  const q = new URL(req.url, 'http://h3.local').searchParams;
  const name = String(q.get('name') || req.headers['x-file-name'] || 'ref').slice(0, 240);
  const kind = String(q.get('kind') || req.headers['x-file-kind'] || 'image');
  const contentType = String(req.headers['content-type'] || 'application/octet-stream');
  const MAX = 200 * 1024 * 1024;

  const chunks = [];
  let size = 0;
  try {
    for await (const c of req) {
      chunks.push(c);
      size += c.length;
      if (size > MAX) {
        res.destroy();
        log(`[refs] too large ${size}B (limit ${MAX})`);
        return;
      }
    }
  } catch (e) {
    log(`[refs] upload read error: ${e && e.message || e}`);
    if (!res.headersSent) sendJson(res, 500, { error: '读取上传内容失败' });
    else { try { res.destroy(); } catch (_) {} }
    return;
  }
  const buf = Buffer.concat(chunks);
  if (!buf.length) return sendJson(res, 400, { error: '空文件' });
  const meta = cacheRefBuffer(buf, { name, kind, contentType });
  return sendJson(res, 200, meta);
}

// ===== GET /api/refs/<id>：交付缓存的参考文件（供复原会话展示缩略图/预览，带 Range）=====
export function serveRef(req, res, id) {
  if (!refExists(id)) return sendJson(res, 404, { error: '参考文件不存在或已过期' });
  if (id.includes('/')) return sendJson(res, 403, { error: 'Forbidden' });
  const meta = readRefMeta(id);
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

// ===== 组装上游 multipart：fields + 缓存参考文件（input_references）=====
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

// 按 id 从缓存取出参考文件，组装成上游 requested 的 input_references parts
export function resolveRefParts(ids) {
  const files = [];
  for (const id of (ids || [])) {
    if (!refExists(id)) continue;
    const meta = readRefMeta(id);
    files.push({
      field: 'input_references',
      filename: meta.name || 'ref',
      contentType: meta.contentType || 'application/octet-stream',
      buffer: fs.readFileSync(refDataFile(id))
    });
  }
  return files;
}
