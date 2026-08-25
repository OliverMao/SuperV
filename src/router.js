// ===== 前端路由（vue-router，hash 模式：无需服务端 SPA 回退配置）=====
//   #/        → 开始创作（原有页面）
//   #/assets  → 我的资产（用户生成的全部视频资产，数据来自 GET /api/assets）
//   #/canvas  → 画布（拖拽式节点工作流编排，可真实跑通视频生成）
//   #/login   → 登录 / 注册（前端需登录后才能进入创作/资产页）
import { createRouter, createWebHashHistory } from 'vue-router';
import { state } from './store.js';

const routes = [
  { path: '/login', name: 'login', component: () => import('./views/LoginView.vue'), meta: { public: true } },
  { path: '/', name: 'create', component: () => import('./views/CreateView.vue') },
  { path: '/assets', name: 'assets', component: () => import('./views/AssetsView.vue') },
  { path: '/canvas', name: 'canvas', component: () => import('./views/CanvasView.vue') }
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
