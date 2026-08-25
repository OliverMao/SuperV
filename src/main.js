import { createApp } from 'vue';
import router from './router.js';
import App from './App.vue';
import './styles/global.css';
import { actions } from './store.js';

// 启动时先校验本地登录态（token 有效则恢复 user，无效/未登录则清空），再挂载应用。
// 登录守卫以此为准：未登录一律进入 #/login。
actions.initAuth().then(() => {
  createApp(App).use(router).mount('#app');
});
