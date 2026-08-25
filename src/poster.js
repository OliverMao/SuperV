// 视频预览图映射：为「成片 mp4 URL」生成配套的轻量首帧预览图 URL。
// 网格 / 缩略图一律用 <img> 拉这张小图（几十 KB），不再为每个卡片下载全量视频（带宽友好）；
// 只有真正点开播放（主播放器 / 详情弹窗）才加载完整 mp4。
// 仅本地落盘的成片（/api/video/result/xxx.mp4）有配套预览图；外部 URL / blob 无法本地抽帧，返回 ''。
export function posterUrl(url) {
  if (!url) return '';
  const s = String(url);
  const m = s.match(/^\/api\/video\/result\/([A-Za-z0-9_.]+\.mp4)$/);
  return m ? '/api/video/poster/' + m[1].replace(/\.mp4$/, '.jpg') : '';
}
