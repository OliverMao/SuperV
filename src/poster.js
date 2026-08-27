// 视频预览图映射：为「成片 mp4 URL」生成配套的轻量首帧预览图 URL。
// 网格 / 缩略图一律用 <img> 拉这张小图（几十 KB），不再为每个卡片下载全量视频（带宽友好）；
// 只有真正点开播放（主播放器 / 详情弹窗）才加载完整 mp4。
// 预览图命名规则与后端/OSS 完全一致：成片 video_x.mp4 → 同目录换扩展名 video_x.jpg。
//   · 本地落盘：/api/video/result/video_x.mp4 → /api/video/poster/video_x.jpg（后端按需抽帧）
//   · OSS 托管：<base>/<prefix>/video_x.mp4 → 同目录 .jpg（公有读直链，直接从 OSS 拉小图）
//   · 私域预签名 URL（带查询串）无法推算出 jpg 的签名 → 回退本地预览端点兜底
// 仅识别本项目成片命名（video_*.mp4）；上游外部 URL / blob 无法本地抽帧，返回 ''→占位图标。
export function posterUrl(url) {
  if (!url) return '';
  const s = String(url).trim();
  if (s.includes('?')) return localPosterUrl(s);   // 预签名直链：退回本地预览端点
  let m = s.match(/^\/api\/video\/result\/([A-Za-z0-9_.]+\.mp4)$/);
  if (m) return '/api/video/poster/' + m[1].replace(/\.mp4$/, '.jpg');
  // OSS 托管成片（含 CDN 域名或多级桶路径）：<scheme>://host/<…>/video_x.mp4 → <…>/video_x.jpg
  m = s.match(/^(https?:\/\/[^/]+(?:\/[^/]+)*\/)(video_[A-Za-z0-9_.]+\.mp4)$/);
  if (m) return m[1] + m[2].replace(/\.mp4$/, '.jpg');
  return '';
}

// 本地预览端点兜底：任何 video_*.mp4 成片都可映射（后端保留的 7 天本地副本上按需抽帧；
// OSS 直链的小图未上传/已删除时，前端 <img> 失败后回溯到它，避免直接落占位图标）。
export function localPosterUrl(url) {
  if (!url) return '';
  const s = String(url).split('?')[0];   // 预签名 URL 先去掉查询串再取文件名
  const m = s.match(/(video_[A-Za-z0-9_.]+\.mp4)$/);
  return m ? '/api/video/poster/' + m[1].replace(/\.mp4$/, '.jpg') : '';
}
