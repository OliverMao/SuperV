// ===== S3 兼容对象存储（OSS）封装 —— 成片/预览图/参考文件等大文件的外置托管 =====
// 目的：生成完成的视频（mp4）、预览图（jpg）、用户上传的参考文件、深度视频产物，
//       一律上传至 OSS；前端直接向 OSS/CDN 拉取，不再让大文件流经后端 Node 中转。
// 与 config.js:CONFIG.oss 配套；未启用（缺配置/初始化失败）时各函数返回 null，
// 调用方（video.js / refs.js / depthvideo.js 等）自动回退到本地落盘交付，不影响旧流程。
//
// 交付模式（由 OSS_ACL 决定）：
//   · public-read（默认）：上传附带 public-read ACL，返回稳定的公开直链（永不失效），
//     历史对话/资产库里保存的 URL 长期可用 —— 标准 S3/MinIO 推荐。
//   · none：上传不附带 ACL 也不签发预签名，直接返回直链 —— 适合桶级读策略已放行的网关
//     （如本仓库 server/.env 所配 rustfs，CORS 全放行、凭据校验在网关侧）。
//   · private：私有桶，返回预签名直读 URL（TTL = OSS_PRESIGN_TTL），
//     过期后历史库里的旧链接失效，需重新签。
import fs from 'fs';
import path from 'path';
import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { CONFIG } from './config.js';
import { log } from './logger.js';

const OSS = CONFIG.oss;

let client = null;
function s3() {
  if (!isOssEnabled()) return null;
  if (!client) {
    client = new S3Client({
      region: OSS.region,
      endpoint: OSS.endpoint,
      forcePathStyle: OSS.forcePathStyle,   // MinIO / 自建 OSS 多为 path-style
      maxAttempts: 2,
      credentials: { accessKeyId: OSS.accessKeyId, secretAccessKey: OSS.secretAccessKey }
    });
  }
  return client;
}

// 是否启用 OSS（端点 + 桶 + 凭据齐备才视为启用）
export function isOssEnabled() {
  return OSS.enabled && !!(OSS.endpoint && OSS.bucket && OSS.accessKeyId && OSS.secretAccessKey);
}

// ---- 对象键规划（与前端 poster.js 识别规则保持一致）----
// 所有上传按「会话」划分目录：<根>/session-<会话id>/<类型>/<文件>
//   成片/预览图: kagent/session-xxx/result/video_<xxx>.mp4|.jpg
//   参考文件:    kagent/session-xxx/ref/<sha256>      （用户上传的图/视频/音频，内容哈希去重）
//   深度产物:    kagent/session-xxx/depth/<taskId>/<file>
// 缺省会话（老数据 / 无会话上下文）回退 <根>/<类型>/<文件>。
const ROOT = 'kagent';
function sessionDir(sid) {
  const s = String(sid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  return s ? `session-${s}` : '';
}
export function mediaKey(name, sid) {
  const base = String(name || '').replace(/\\/g, '/').split('/').pop();
  return `${ROOT}${sessionDir(sid) ? '/' + sessionDir(sid) : ''}/result/${base}`;
}
export function posterKey(name, sid) {
  const base = String(name || '').replace(/\\/g, '/').split('/').pop().replace(/\.mp4$/i, '') + '.jpg';
  return `${ROOT}${sessionDir(sid) ? '/' + sessionDir(sid) : ''}/result/${base}`;
}
export function refKey(id, sid) {
  const k = String(id || '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 128) || 'ref';
  return `${ROOT}${sessionDir(sid) ? '/' + sessionDir(sid) : ''}/ref/${k}`;
}
export function depthKey(taskId, file, sid) {
  const t = String(taskId || '').replace(/[^A-Za-z0-9_-]/g, '');
  const f = String(file || '').split('/').pop().replace(/[^\w.\-()\[\] ]+/g, '_');
  return `${ROOT}${sessionDir(sid) ? '/' + sessionDir(sid) : ''}/depth/${t}/${f}`;
}

// 成片的对象键是会话化的；交付/预览只需文件名时，靠「进程内 + 落盘元数据」找到真实对象键。
const VIDEO_META_DIR = CONFIG.videoDir;
const VIDEO_KEYS = new Map();
export function noteVideoKey(name, key) {
  if (!key) return;
  VIDEO_KEYS.set(String(name || ''), key);
  try {
    fs.writeFileSync(path.join(VIDEO_META_DIR, path.basename(String(name || ''), '.mp4') + '.key.json'), JSON.stringify({ o: key }));
  } catch (_) {}
}
export function videoObjectKey(name) {
  const hit = VIDEO_KEYS.get(String(name || ''));
  if (hit) return hit;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(VIDEO_META_DIR, path.basename(String(name || ''), '.mp4') + '.key.json'), 'utf8'));
    if (j && j.o) return j.o;
  } catch (_) {}
  return null;
}

// 公有读直链：优先 CDN 域名（OSS_PUBLIC_BASE），否则用 endpoint/bucket 拼
export function publicUrl(key) {
  const clean = String(key || '').replace(/^\/+/, '');
  if (OSS.publicBase) return `${OSS.publicBase}/${clean}`;
  return `${OSS.endpoint}/${OSS.bucket}/${clean}`;
}

// 私有桶预签名直读 URL（前端在有效期内直接从 OSS 拉取，不经后端）
export async function presignGet(key, ttlSec = OSS.presignTtl) {
  const c = s3();
  if (!c) return null;
  try {
    return await getSignedUrl(c, new GetObjectCommand({ Bucket: OSS.bucket, Key: key }), { expiresIn: ttlSec });
  } catch (e) {
    log(`[oss] presign ${key} failed: ${e && e.message || e}`);
    return null;
  }
}

// 按当前 OSS_ACL 模式返回可交付 URL：public-read/none → 公有直链；private → 预签名直读
// （serveRef 等“已存储、按需取 URL”的读取场景统一走这里）
export async function keyDirectOrPresigned(key) {
  return OSS.acl === 'private' ? await presignGet(key) : publicUrl(key);
}

// ---- 成片 URL ↔ OSS 直链（读写对向换算）----
// 目标：前端拿到的成片 URL 直接就是 OSS 预签名直链，播放时浏览器直连 OSS、不经过后端转发。
// 数据读取（资产/历史/任务）时：稳定路径 /api/video/result/<name> → OSS 直链；
// 数据写入（对话/资产保存，前端可能把直链原样回写）时：OSS 直链 → 归一为稳定路径，防止库里存过期链接。
const OSS_HOSTS = (() => {
  const hosts = [];
  for (const h of [OSS.endpoint, OSS.publicBase]) {
    if (!h) continue;
    try { hosts.push(new URL(h).host); } catch (_) {}
  }
  return hosts;
})();
const PREFIX_RE = OSS.prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 识别「本项目成片」的 URL（稳定路径 /api/video/result/x 或本项目 OSS 直链），返回文件名；否则 null
function resolveVideoName(u) {
  const s = String(u || '').split('?')[0].split('#')[0];
  let host = '', p = s;
  try { const uu = new URL(s); host = uu.host; p = uu.pathname; } catch (_) {}
  // 非本项目主机（外部上游 URL / 其它）：一律不处理，避免误改写
  if (host && !OSS_HOSTS.includes(host)) return null;
  const m = p.match(/\/(video_[A-Za-z0-9_.]+\.mp4)$/);   // 完整文件名（含 video_ 前缀）
  return m ? m[1] : null;
}

// 读到前端：返回成片直读 URL（OSS 启用 → OSS 预签名直链；否则/解析失败原样）
export async function mediaUrlToDirect(u) {
  if (!isOssEnabled()) return u;
  const s = String(u || '').trim();
  const name = resolveVideoName(s);
  if (!name) return s;
  const direct = await keyDirectOrPresigned(videoObjectKey(name) || mediaKey(name));
  return direct || s;
}

// 写入入库：OSS 直链 → 稳定稳定路径（/api/video/result/<name>）；非本项目 URL 原样
// 注意：使用「是否本项目 OSS host」来判定，绝不误改上游外部视频链接。
export function mediaUrlToStable(u) {
  const s = String(u || '').trim();
  const name = resolveVideoName(s);
  if (!name) return s;
  return '/api/video/result/' + name;
}

// 读到前端：返回成片配套预览图（jpg）的直读 URL；解析失败返回 ''（前端落占位/本地兜底）
export async function posterUrlToDirect(u) {
  if (!isOssEnabled()) return '';
  const name = resolveVideoName(u);
  if (!name) return '';
  const jpg = (videoObjectKey(name) || mediaKey(name)).replace(/\.mp4$/i, '.jpg');
  const d = await keyDirectOrPresigned(jpg);
  return d || '';
}

// 上传核心：Body 可为 Buffer 或 Readable 流；成功后返回可交付 URL，失败返回 null。
// 交付模式见模块头注释（public-read 附 ACL / none 直链不带 ACL / private 预签名）。
async function doUpload(key, body, size, contentType) {
  const c = s3();
  if (!c) return null;
  const directUrl = OSS.acl !== 'private';        // public-read / none → 直链；private → 预签名
  const attachAcl = OSS.acl === 'public-read';    // 仅 public-read 附带 ACL 头（none/private 都不带）
  let upload = null;
  try {
    if (OSS.multipart) {
      // 分片上传（@aws-sdk/lib-storage）：大文件友好，失败重试对已传分片复用
      upload = new Upload({
        client: c,
        params: {
          Bucket: OSS.bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          ...(attachAcl ? { ACL: 'public-read' } : {})
        },
        partSize: 16 * 1024 * 1024,   // 16MB/片
        queueSize: 4
      });
      await upload.done();
    } else {
      await c.send(new PutObjectCommand({
        Bucket: OSS.bucket, Key: key,
        Body: body,
        ContentLength: size,
        ContentType: contentType,
        ...(attachAcl ? { ACL: 'public-read' } : {})
      }));
    }
    log(`[oss] uploaded ${key} ${size || 0}B (acl=${OSS.acl})`);
    return directUrl ? publicUrl(key) : await presignGet(key);
  } catch (e) {
    // 失败时中止未完成的分片上传，避免在 OSS 里遗留孤儿分片
    try { if (upload) await upload.abort(); } catch (_) {}
    log(`[oss] upload ${key} failed: ${e && e.message || e}`);
    return null;
  }
}

// 上传本地文件（流式，不整块进内存）
export async function uploadFile(key, filePath, contentType = 'video/mp4') {
  if (!s3()) return null;
  const stat = await fs.promises.stat(filePath).catch(() => null);
  if (!stat) return null;
  return doUpload(key, fs.createReadStream(filePath), stat.size, contentType);
}

// 上传内存 Buffer（参考文件缓存 / 深度产物注册等）
export async function uploadBuffer(key, buf, contentType = 'application/octet-stream') {
  if (!s3() || !buf || !buf.length) return null;
  return doUpload(key, buf, buf.length, contentType);
}

// 对象是否存在（轻量 HEAD，供交付层决定走 OSS 还是本地兜底）
export async function objectExists(key) {
  const c = s3();
  if (!c) return false;
  try {
    await c.send(new HeadObjectCommand({ Bucket: OSS.bucket, Key: key }));
    return true;
  } catch (_) {
    return false;
  }
}

// 下载对象（读回内存，供后端重拼 multipart / 取回参考文件等场景）
export async function downloadObject(key) {
  const c = s3();
  if (!c) return null;
  try {
    const r = await c.send(new GetObjectCommand({ Bucket: OSS.bucket, Key: key }));
    if (!r.Body) return null;
    return Buffer.from(await r.Body.transformToByteArray());
  } catch (e) {
    log(`[oss] download ${key} failed: ${e && e.message || e}`);
    return null;
  }
}

// 删除对象（清理/纠正用）；OSS 未启用或删除失败静默
export async function deleteObject(key) {
  const c = s3();
  if (!c) return;
  try {
    await c.send(new DeleteObjectCommand({ Bucket: OSS.bucket, Key: key }));
    log(`[oss] deleted ${key}`);
  } catch (e) {
    log(`[oss] delete ${key} failed: ${e && e.message || e}`);
  }
}
