// ===== 前端路由（vue-router，hash 模式：无需服务端 SPA 回退配置）=====
//   #/        → 开始创作（桌面） / 对话（手机，UA 自动切换后渲染手机版 ChatView）
//   #/assets  → 我的资产（用户生成的全部视频资产，数据来自 GET /api/assets）
//   #/canvas  → 画布（拖拽式节点工作流编排，可真实跑通视频生成；手机版仅提示用电脑端）
//   #/login   → 登录 / 注册（前端需登录后才能进入创作/资产页）
// 手机模式：启动时按设备 UA 判定（src/detect.js），登录/对话/资产/画布均渲染手机版组件，
//           布局壳（App.vue）按同一判定切换桌面侧栏 vs 手机底部 Tab。
import { createRouter, createWebHashHistory } from 'vue-router';
import { state } from './store.js';
import { isMobile } from './detect.js';

const MOBILE = isMobile();   // 设备 UA 确定后不再变化

// 桌面版组件（懒加载）
const DesktopLogin = () => import('./views/LoginView.vue');
const DesktopCreate = () => import('./views/CreateView.vue');
const DesktopAssets = () => import('./views/AssetsView.vue');
const DesktopCanvas = () => import('./views/CanvasView.vue');
// 手机版组件（代码单独放 mobile/ 目录，按 UA 选分支）
const MobileLogin = () => import('../mobile/views/LoginView.vue');
const MobileChat = () => import('../mobile/views/ChatView.vue');
const MobileAssets = () => import('../mobile/views/AssetsView.vue');
const MobileCanvasStub = () => import('../mobile/views/CanvasStub.vue');

const routes = [
  { path: '/login', name: 'login', component: MOBILE ? MobileLogin : DesktopLogin, meta: { public: true } },
  { path: '/', name: 'create', component: MOBILE ? MobileChat : DesktopCreate },
  { path: '/assets', name: 'assets', component: MOBILE ? MobileAssets : DesktopAssets },
  { path: '/canvas', name: 'canvas', component: MOBILE ? MobileCanvasStub : DesktopCanvas }
];

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  linkActiveClass: 'router-link-active'
});

// 登录守卫：未登录 → #/login；已登录访问 #/login → 回到首页。
// 注意：main.js 挂载前已 await actions.initAuth()，此处 state.user 已是最新登录态。
router.beforeEach((to) => {
  if (to.path === '/login') return state.user ? { path: '/' } : true;
  return state.user ? true : { path: '/login' };
});

export default router;
