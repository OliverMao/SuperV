// ===== 手机模式识别（UA 自动切换）=====
// 默认按设备 UA 自动识别（手机/平板 → 手机版布局+组件，桌面 → 桌面版布局+组件）。
// 调试/验证可强制指定（与 setTheme 同样的控制台套路）：
//   window.setMobile('mobile')   强制手机版
//   window.setMobile('desktop')  强制桌面版
//   window.setMobile('auto')     恢复按 UA 自动判断
const KEY = 'h3-mobile-mode';   // 'auto' | 'mobile' | 'desktop'

// UA 识别：手机 / 平板常用标识
function uaMobile() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobi/i.test(ua);
}

export function isMobile() {
  try {
    const m = localStorage.getItem(KEY);
    if (m === 'mobile') return true;
    if (m === 'desktop') return false;
  } catch (_) {}
  return uaMobile();
}

// 强制指定模式（写入 localStorage 后刷新，随 setTheme 同样的套路）
export function setMobile(mode) {
  const v = ['auto', 'mobile', 'desktop'].includes(mode) ? mode : 'auto';
  try { localStorage.setItem(KEY, v); } catch (_) {}
  location.reload();
  return true;
}
