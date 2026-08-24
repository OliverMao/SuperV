// ===== 前端路由（vue-router，hash 模式：无需服务端 SPA 回退配置）=====
//   #/        → 开始创作（原有页面）
//   #/assets  → 我的资产（用户生成的全部视频资产，数据来自 GET /api/assets）
import { createRouter, createWebHashHistory } from 'vue-router';

const routes = [
  { path: '/', name: 'create', component: () => import('./views/CreateView.vue') },
  { path: '/assets', name: 'assets', component: () => import('./views/AssetsView.vue') }
];

export default createRouter({
  history: createWebHashHistory(),
  routes,
  linkActiveClass: 'router-link-active'
});
