#!/usr/bin/env node
// ===== 存量数据迁移：server/data 已有文件 → OSS（幂等，可重复执行）=====
// 目的：系统启用 OSS 前留在本地的成片/参考文件搬到 OSS，旧的历史链接（/api/video/result/*、/api/refs/*）
//       继续可用——本地副本缺失时后端会自动 302 到 OSS 预签名直读。
//
// 迁移范围：
//   1. 参考文件  server/data/refs/<hash>.json + .bin  →  <prefix>/refs/<hash>（meta 写入 objectKey）
//      （已带 objectKey 的跳过，即幂等；也顺带处理仅 .bin 无 meta 的孤儿）
//   2. 成片/预览图 server/data/videos/video_*.mp4|.jpg → <prefix>/video_*.mp4|.jpg
//   说明：深度产物（data/depth，任务内存态 24h TTL）与登录页背景视频（预置资产，非用户上传数据）不在迁移范围。
//
// 用法：
//   node scripts/migrate-oss.mjs            # 上传到 OSS，成功后删除本地原文件
//   node scripts/migrate-oss.mjs --keep     # 只上传，保留本地副本（不删，磁盘不加释放）
//   环境变量取 server/.env 的 OSS_* / RUSTFS_*（同后端）。
import fs from 'fs';
import path from 'path';
import { CONFIG } from '../server/config.js';
import { log } from '../server/logger.js';
import {
  isOssEnabled, mediaKey, posterKey, refKey, uploadFile, deleteObject
} from '../server/oss.js';

const KEEP = process.argv.includes('--keep');
const VID_DIR = CONFIG.videoDir;
const REF_DIR = CONFIG.refDir;

const fmt = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB'
  : n >= 1024 ? (n / 1024).toFixed(1) + ' KB' : n + ' B';

if (!isOssEnabled()) {
  console.error('[migrate-oss] OSS 未启用（检查 server/.env 的 OSS_ENDPOINT/BUCKET/ACCESS_KEY/SECRET_KEY）');
  process.exit(1);
}
console.log(`[migrate-oss] OSS=${CONFIG.oss.endpoint} bucket=${CONFIG.oss.bucket} acl=${CONFIG.oss.acl}`);
console.log(`[migrate-oss] mode=${KEEP ? '仅上传(保留本地)' : '上传并删除本地'}（--keep 可只传不删）\n`);

const t0 = Date.now();
let okRef = 0, refBytes = 0, skipRef = 0, failRef = 0;
let okVid = 0, vidBytes = 0, okPoster = 0, posterBytes = 0, failVid = 0;

// ---------- 1) 参考文件 ----------
console.log('== 参考文件（refs）==');
if (fs.existsSync(REF_DIR)) {
  const files = fs.readdirSync(REF_DIR);
  for (const f of files) {
    if (f.endsWith('.json')) {
      let meta;
      try { meta = JSON.parse(fs.readFileSync(path.join(REF_DIR, f), 'utf8')); } catch (_) { continue; }
      const id = meta.id || f.replace(/\.json$/, '');
      const bin = path.join(REF_DIR, id + '.bin');
      if (meta.objectKey) { skipRef++; continue; }              // 已在 OSS（幂等）
      if (!fs.existsSync(bin)) { continue; }                     // 无二进制，跳过
      try {
        const url = await uploadFile(refKey(id), bin, meta.contentType || 'application/octet-stream');
        if (!url) { failRef++; console.error(`  !! ref ${id.slice(0,12)}… 上传失败`); continue; }
        fs.writeFileSync(path.join(REF_DIR, f), JSON.stringify({
          ...meta, objectKey: refKey(id), migratedAt: Date.now()
        }, null, 2));
        if (!KEEP) fs.unlinkSync(bin);                          // 释放本地，serveRef 走 OSS 重定向
        okRef++; refBytes += meta.size || 0;
        console.log(`  ✓ ${id.slice(0,12)}… ${meta.name} ${fmt(meta.size || 0)} → ${refKey(id)}`);
      } catch (e) { failRef++; console.error(`  !! ref ${id.slice(0,12)}… ${e && e.message || e}`); }
    } else if (f.endsWith('.bin') && !fs.existsSync(f.replace(/\.bin$/, '.json'))) {
      // 孤儿 bin（无 meta）：无法确认 content-type，按原样 octet-stream 上传
      const id = f.replace(/\.bin$/, '');
      const p = path.join(REF_DIR, f);
      try {
        const sz = fs.statSync(p).size;
        const url = await uploadFile(refKey(id), p, 'application/octet-stream');
        if (url && !KEEP) fs.unlinkSync(p);
        okRef++; refBytes += sz;
        console.log(`  (孤儿) ${id.slice(0,12)}… ${fmt(sz)} → ${refKey(id)}`);
      } catch (e) { failRef++; console.error(`  !! 孤儿 ${id.slice(0,12)}… ${e && e.message || e}`); }
    }
  }
}

// ---------- 2) 成片 / 预览图 ----------
console.log('\n== 成片/预览图（videos）==');
if (fs.existsSync(VID_DIR)) {
  const seen = new Set();
  const mp4s = fs.readdirSync(VID_DIR).filter(f => /^video_[A-Za-z0-9_.]+\.mp4$/.test(f));
  for (const f of mp4s) {
    try {
      const mp4 = path.join(VID_DIR, f);
      const url = await uploadFile(mediaKey(f), mp4, 'video/mp4');
      if (!url) { failVid++; console.error(`  !! ${f} 上传失败`); continue; }
      okVid++; vidBytes += fs.statSync(mp4).size;
      console.log(`  ✓ ${f} ${fmt(fs.statSync(mp4).size)} → ${mediaKey(f)}`);
      // 同名预览图（若有）
      const jpg = path.join(VID_DIR, f.replace(/\.mp4$/, '.jpg'));
      if (fs.existsSync(jpg)) {
        const u2 = await uploadFile(posterKey(f), jpg, 'image/jpeg');
        if (u2) { okPoster++; posterBytes += fs.statSync(jpg).size; console.log(`    ✓ ${f.replace(/\.mp4$/,'.jpg')} → ${posterKey(f)}`); }
      }
      if (!KEEP) {
        fs.unlinkSync(mp4);
        try { fs.unlinkSync(jpg); } catch (_) {}
        try { fs.unlinkSync(path.join(VID_DIR, f + '.tmp')); } catch (_) {}
      }
      seen.add(f);
    } catch (e) { failVid++; console.error(`  !! ${f} ${e && e.message || e}`); }
  }
}

console.log('\n' + '='.repeat(56));
console.log(`参考文件: 成功 ${okRef}（${fmt(refBytes)}），跳过(已在OSS) ${skipRef}，失败 ${failRef}`);
console.log(`成片:     成功 ${okVid}（${fmt(vidBytes)}），预览图 ${okPoster}（${fmt(posterBytes)}），失败 ${failVid}`);
console.log(`模式:      ${KEEP ? '保留本地副本' : '已删除本地原文件（释放磁盘，后端 302 到 OSS 交付）'}`);
console.log(`耗时:      ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log('迁移完成（幂等，重跑会跳过已在 OSS 的对象）。');
