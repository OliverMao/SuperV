#!/usr/bin/env node
// ===== OSS 旧对象 → 会话化目录迁移 =====
// 背景：对象键从「<prefix>/video_*.mp4 · <prefix>/refs/<sha> · <prefix>/depth/<taskId>/<file>」
//       调整为「kagent/session-<会话>/result|ref|depth/<file>」。
// 本脚本把历史对象复制到会话化路径，并回写引用元数据（ref 的 objectKey、成片的 .key.json），
// 使旧的 /api/video/result/<name> 与 /api/refs/<id> 无需改库即可改从新路径交付。
//
// 用法：
//   node scripts/migrate-oss-session.mjs             # 干跑：打印迁移计划，不写 OSS
//   node scripts/migrate-oss-session.mjs --apply     # 真正执行
// 幂等：已处于会话化路径（或目标已存在）的对象自动跳过。
import fs from 'fs';
import path from 'path';
import { S3Client, CopyObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { CONFIG } from '../server/config.js';
import { log } from '../server/logger.js';
import { isOssEnabled } from '../server/oss.js';
import { initDb, models, closeDb } from '../server/db/index.js';

const APPLY = process.argv.includes('--apply');
const PRUNE = process.argv.includes('--prune-old');   // 删除旧对象（需与 --apply 一起，确认新副本已存在）
const OSS = CONFIG.oss;
const ROOT = 'kagent';
const REF_DIR = CONFIG.refDir;
const VIDEO_DIR = CONFIG.videoDir;
const OLD_PREFIX = (OSS.prefix || 'videos').replace(/^\/+|\/+$/g, '');
const NEW_PREFIX = 'kagent';
const isNew = (key) => String(key || '').startsWith(NEW_PREFIX + '/');

let client = null;
function s3() {
  if (!client) {
    client = new S3Client({
      region: OSS.region,
      endpoint: OSS.endpoint,
      forcePathStyle: OSS.forcePathStyle,
      maxAttempts: 2,
      credentials: { accessKeyId: OSS.accessKeyId, secretAccessKey: OSS.secretAccessKey }
    });
  }
  return client;
}
async function head(key) {
  try { await s3().send(new HeadObjectCommand({ Bucket: OSS.bucket, Key: key })); return true; }
  catch (_) { return false; }
}
async function copy(src, dst) {
  if (src === dst) return false;
  if (!(await head(src))) return false;      // 源不存在
  if (await head(dst)) return true;          // 目标已存在（幂等）
  if (!APPLY) { console.log(`  copy ${src}\n    -> ${dst}`); return true; }
  try {
    await s3().send(new CopyObjectCommand({ Bucket: OSS.bucket, Key: dst, CopySource: `/${OSS.bucket}/${src}` }));
    console.log(`  COPY ${src}\n    -> ${dst}`);
    return true;
  } catch (e) {
    console.error(`  FAIL ${src} -> ${dst}: ${e && e.message || e}`);
    return false;
  }
}
async function del(key) {
  try { await s3().send(new DeleteObjectCommand({ Bucket: OSS.bucket, Key: key })); console.log(`  DEL ${key}`); return true; }
  catch (e) { console.error(`  DEL FAIL ${key}: ${e && e.message || e}`); return false; }
}
async function listAll(prefix) {
  const out = [];
  let token;
  do {
    const r = await s3().send(new ListObjectsV2Command({ Bucket: OSS.bucket, Prefix: prefix, ContinuationToken: token }));
    for (const o of r.Contents || []) out.push(o.Key);
    token = r.NextContinuationToken;
  } while (token);
  return out;
}
function sKey(id) {
  const s = String(id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
  return s ? `${ROOT}/session-${s}` : ROOT;
}
function refTarget(id, sess) { return `${sKey(sess)}/ref/${String(id || '').replace(/[^A-Za-z0-9._-]/g, '')}`; }
function resTarget(name, sess) { return `${sKey(sess)}/result/${path.basename(String(name || '')).split('/').pop()}`; }

// 从历史对话 + 资产库里提取 会话 → { 参考id集合, 成片名 }；同时收集老对象键候选。
// 资产库里的成片 URL 也要纳入：它可能不属于任何现存对话，但同样需要会话化交付。
async function collectFromConversations() {
  const refToSession = new Map();      // refId -> session
  const videoToSession = new Map();    // videoName -> session
  const videoOldKeys = new Map();      // videoName -> [候选旧对象键]
  await initDb();
  let convCount = 0, assetCount = 0;
  try {
    const rows = await models.Conversation.findAll({ attributes: ['id', 'refs', 'results', 'turns'] });
    for (const r of rows) {
      const cid = String(r.id || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
      const refs = JSON.parse(r.refs || '[]').filter(x => x && x.id);
      const results = JSON.parse(r.results || '[]');
      const turns = JSON.parse(r.turns || '[]');
      convCount++;
      for (const ref of refs) if (!refToSession.has(String(ref.id))) refToSession.set(String(ref.id), cid);
      for (const t of turns) {
        for (const rf of (t && t.refs) || []) if (rf && rf.id && !refToSession.has(String(rf.id))) refToSession.set(String(rf.id), cid);
      }
      const noteVideo = (u) => {
        if (!u) return;
        const m = String(u).split('?')[0].split('#')[0].match(/(video_[A-Za-z0-9_.]+\.mp4)\/?$/);
        if (m) {
          const name = m[1];
          if (!videoToSession.has(name)) videoToSession.set(name, cid);
          let old = '';
          try { old = new URL(String(u)).pathname.replace(/^\/+/, ''); } catch (_) { old = ''; }
          const cands = new Set();
          if (old && old.includes(name)) cands.add(old);
          cands.add(`${OLD_PREFIX}/${name}`);
          if (!videoOldKeys.has(name)) videoOldKeys.set(name, Array.from(cands));
        }
      };
      for (const h of results) noteVideo(h && h.url);
      for (const t of turns) noteVideo(t && t.video && t.video.url);
    }
    // ---- 资产库补充（URL 里的 video_* 也按会话/资产归属迁移）----
    const assets = await models.Asset.findAll({ attributes: ['url', 'conversationId'] });
    for (const a of assets) {
      assetCount++;
      const u = String(a.url || '');
      const m = u.split('?')[0].split('#')[0].match(/(video_[A-Za-z0-9_.]+\.mp4)\/?$/);
      if (!m) continue;
      const name = m[1];
      const sess = String(a.conversationId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);
      if (!videoToSession.has(name)) videoToSession.set(name, sess);   // 会话归属：资产绑定对话优先，空则根
      let old = '';
      try { old = new URL(u).pathname.replace(/^\/+/, ''); } catch (_) { old = ''; }
      const cands = new Set();
      if (old && old.includes(name)) cands.add(old);
      cands.add(`${OLD_PREFIX}/${name}`);
      if (!videoOldKeys.has(name)) videoOldKeys.set(name, Array.from(cands));
    }
  } finally { /* 不关 db，调用方统一处理 */ }
  console.log(`[会话] 扫描 ${convCount} 条对话 + ${assetCount} 条资产`);
  return { refToSession, videoToSession, videoOldKeys };
}

async function main() {
  if (!isOssEnabled()) {
    console.error('OSS 未启用（缺端点/桶/凭据），无需迁移或用不了迁移。');
    process.exit(1);
  }
  if (PRUNE && !APPLY) {
    console.error('--prune-old 需要与 --apply 一起使用（删除前必须确认新副本已写入）。');
    process.exit(1);
  }
  console.log(`[OSS] ${OSS.endpoint}/${OSS.bucket}  旧前缀=${OLD_PREFIX}  ${APPLY ? '【执行】' : '【干跑】'}`);
  const { refToSession, videoToSession, videoOldKeys } = await collectFromConversations();
  let refMoved = 0, resMoved = 0, keyMeta = 0;

  // ---- 参考文件：按 (会话×id) 复制到 kagent/session-<s>/ref/<sha>，并回写 objectKey ----
  if (fs.existsSync(REF_DIR)) {
    for (const f of fs.readdirSync(REF_DIR)) {
      if (!f.endsWith('.json') || f === 'refs.json') continue;
      let meta;
      try { meta = JSON.parse(fs.readFileSync(path.join(REF_DIR, f), 'utf8')); } catch (_) { continue; }
      if (!meta || !meta.id || !meta.objectKey || isNew(meta.objectKey)) continue;
      const target = refTarget(meta.id, refToSession.get(meta.id) || '');
      if (await copy(meta.objectKey, target)) {
        if (APPLY) {
          meta.objectKey = target;
          try { fs.writeFileSync(path.join(REF_DIR, f), JSON.stringify(meta)); } catch (_) {}
        }
        refMoved++;
      }
    }
  }

  // ---- 成片/预览图：复制到 kagent/session-<s>/result/，写 .key.json 供交付回查 ----
  // ---- 无主孤儿成片：桶里存在、但任何对话/资产都不引用的 video_*，收敛到根 result 目录 ----------------
  const oldKeys = (await listAll(OLD_PREFIX + '/')).filter(k => /video_[A-Za-z0-9_.]+\.mp4$/.test(k.split('/').pop()));
  let orphans = 0;
  for (const oldKey of oldKeys) {
    const name = path.basename(oldKey);
    if (videoToSession.has(name)) continue;             // 已有归属/已计划迁移
    const tgt = resTarget(name, '');                     // 根目录 kagent/result/<name>
    if (await head(tgt)) {                               // 已有新副本
      continue;
    }
    videoToSession.set(name, '');
    videoOldKeys.set(name, [oldKey]);
    orphans++;
  }
  if (orphans) console.log(`[孤儿] 另发现 ${orphans} 个无引用的旧成片，收敛到 kagent/result/（无会话归属）`);

  for (const [name, sess] of videoToSession) {
    const base = path.basename(name, '.mp4');
    const target = resTarget(name, sess);
    const jpgTarget = target.replace(/\.mp4$/i, '.jpg');
    // 首选会话化目录是否已有（迁移过/新键）→ 仍需确保 .key.json 写对
    const migrated = await head(target);
    let ok = migrated;
    if (!migrated) {
      const cands = videoOldKeys.get(name) || [`${OLD_PREFIX}/${name}`];
      for (const src of cands) {
        if (await copy(src, target)) { ok = true; break; }
      }
    }
    if (ok) {
      // 预览图（同名 .jpg）尽力一并迁移
      await copy(`${OLD_PREFIX}/${base}.jpg`, jpgTarget);
      if (APPLY) {
        fs.mkdirSync(VIDEO_DIR, { recursive: true });
        try { fs.writeFileSync(path.join(VIDEO_DIR, base + '.key.json'), JSON.stringify({ o: target })); keyMeta++; } catch (_) {}
      } else {
        console.log(`meta ${base}.key.json = ${target}`);
      }
      resMoved++;
    }
  }

  await closeDb().catch(() => {});
  console.log(`\n[完成] ${APPLY ? '已迁移（含新增元数据）' : '干跑计划'}: 参考 ${refMoved} · 成片 ${resMoved} · 写 .key.json ${keyMeta}`);

  // ---- 清理旧对象（--prune-old --apply）：仅当新目录存在同名副本时才删旧对象，深度产物一律保留 ----
  if (PRUNE && APPLY) {
    console.log('\n[清理] 删除已迁移的旧对象（新副本已确认存在；深度产物&无新副本的跳过）…');
    const newList = await listAll(ROOT + '/');
    const oldAll = await listAll(OLD_PREFIX + '/');
    let delCount = 0, skipCount = 0, failCount = 0;
    for (const k of oldAll) {
      const base = k.split('/').pop();
      const isRef = k.includes('/refs/');
      const isVid = /video_[A-Za-z0-9_.]+\.(mp4|jpg)$/.test(base);
      if (!isRef && !isVid) { skipCount++; continue; }   // depth / 其它：不动
      let ok = false;
      if (isRef) {
        const id = base;
        let meta = null;
        try { meta = JSON.parse(fs.readFileSync(path.join(REF_DIR, id + '.json'), 'utf8')); } catch (_) {}
        ok = !!(meta && meta.objectKey && isNew(meta.objectKey) && (await head(meta.objectKey)));
      } else {
        const mp4Base = base.replace(/\.(mp4|jpg)$/i, '.mp4');
        for (const n of newList) {
          if (n.split('/').pop() === mp4Base && (await head(n))) { ok = true; break; }
        }
      }
      if (!ok) { skipCount++; continue; }
      if (await del(k)) delCount++; else failCount++;
    }
    console.log(`\n[清理完成] 删除 ${delCount} · 跳过 ${skipCount} · 失败 ${failCount}`);
  } else if (PRUNE) {
    // 已在上方拦截，这里仅占位
  }
  if (!APPLY) console.log('提示：确认无误后加 `--apply` 再执行一次即可落盘；清理历史对象再加 `--prune-old`。');
}

main().catch((e) => { console.error('migrate error:', e && e.stack || e); process.exit(1); });
