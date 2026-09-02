import { createApp } from 'vue';
import router from './router.js';
import App from './App.vue';
import './styles/global.css';
import { palette, toCssVars, setTheme, setMode, toggleMode, activeTheme, activeThemeMeta, activeMode, activeModeMeta } from './styles/theme.js';
import { actions } from './store.js';
import { setMobile } from './detect.js';

// 全站色彩令牌统一注入 :root（唯一色彩来源 = src/styles/theme.js；palette 已随明暗模式组装）
const themeStyle = document.createElement('style');
themeStyle.textContent = `:root { ${toCssVars(palette)} }`;
document.head.appendChild(themeStyle);

// 在 <html> 上标注当前明暗模式（供 global.css 等少量“模式语境”覆盖使用：html[data-mode="light"] …）
document.documentElement.setAttribute('data-mode', activeMode);

// 控制台换肤：setTheme('fuji') / setMode('light') / toggleMode() / setMobile('mobile')…
window.setTheme = setTheme;
window.setMode = setMode;
window.toggleMode = toggleMode;
console.log(`🌗 明暗模式：${activeModeMeta.label}（${activeMode}）｜切换：控制台 setMode("light") 或界面右上角图标、拟修改默认见 theme.js 的 ACTIVE_MODE`);
console.log(`🎨 当前主题：${activeThemeMeta.label}（${activeTheme}，海拔 ${activeThemeMeta.alt}m）`);
console.log('  切换：控制台执行 setTheme("fuji") 即换肤刷新；或改 src/styles/theme.js 的 ACTIVE_THEME');

// 控制台强制手机/桌面模式（UA 自动识别之外的调试入口，刷新生效）
window.setMobile = setMobile;
console.log('📱 手机模式按设备 UA 自动切换；调试：控制台执行 setMobile("mobile") / setMobile("desktop") / setMobile("auto")');

// 启动时先校验本地登录态（token 有效则恢复 user，无效/未登录则清空），再挂载应用。
// 登录守卫以此为准：未登录一律进入 #/login。
actions.initAuth().then(() => {
  createApp(App).use(router).mount('#app');
  actions.initSkills();   // 拉取可用技能目录（预设 server/agent/skills），供 Agent 技能选择 UI 展示
});
