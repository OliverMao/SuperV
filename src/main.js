import { createApp } from 'vue';
import router from './router.js';
import App from './App.vue';
import './styles/global.css';
import { palette, toCssVars, setTheme, activeTheme, activeThemeMeta } from './styles/theme.js';
import { actions } from './store.js';

// 全站色彩令牌统一注入 :root（唯一色彩来源 = src/styles/theme.js）
const themeStyle = document.createElement('style');
themeStyle.textContent = `:root { ${toCssVars(palette)} }`;
document.head.appendChild(themeStyle);

// 控制台换肤：setTheme('fuji') / setTheme('kilimanjaro') / setTheme('everest')…
window.setTheme = setTheme;
console.log(`🎨 当前主题：${activeThemeMeta.label}（${activeTheme}，海拔 ${activeThemeMeta.alt}m）`);
console.log('  切换：控制台执行 setTheme("fuji") 即换肤刷新；或改 src/styles/theme.js 的 ACTIVE_THEME');

// 启动时先校验本地登录态（token 有效则恢复 user，无效/未登录则清空），再挂载应用。
// 登录守卫以此为准：未登录一律进入 #/login。
actions.initAuth().then(() => {
  createApp(App).use(router).mount('#app');
});
