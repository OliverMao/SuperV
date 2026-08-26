<script setup>
import { computed, provide, ref, h } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NIcon, NDropdown } from 'naive-ui';
import {
  ChatbubbleEllipsesOutline, AlbumsOutline, AddOutline, TimeOutline,
  PersonCircleOutline, LogOutOutline, SunnyOutline, MoonOutline
} from '@vicons/ionicons5';
import { state, actions } from '../src/store.js';
import { activeMode, setMode } from '../src/styles/theme.js';

const route = useRoute();
const router = useRouter();

// 明暗模式切换（图标展示“将要切到的模式”，持久化刷新后生效）
const modeIcon = activeMode === 'dark' ? SunnyOutline : MoonOutline;
const modeTitle = activeMode === 'dark' ? '切换到浅色模式' : '切换到深色模式';
function onToggleMode() { setMode(activeMode === 'dark' ? 'light' : 'dark'); }

// 顶部标题（按路由，与底部 Tab 联动）
const TITLES = { '/': '对话', '/assets': '我的资产', '/canvas': '画布' };
const title = computed(() => TITLES[route.path] || '');
const isChat = computed(() => route.path === '/');

// 历史抽屉：Shell 顶栏的「历史」按钮触发 ChatView 内的抽屉（provide/inject 跨 router-view 通信）
const histBus = ref(false);
provide('m-hist-bus', histBus);
function openHistory() { histBus.value = true; }

// 用户菜单：退出登录（复用桌面 TopBar 的下拉模式）
const userOptions = [
  { label: '退出登录', key: 'logout', icon: () => h(NIcon, null, { default: () => h(LogOutOutline) }) }
];
function onUser(key) {
  if (key === 'logout') {
    actions.logout();          // 清空本地登录态与对话现场
    router.push('/login');     // 路由守卫放行 → 手机版登录页
  }
}

// 底部 Tab：仅「对话」「资产」
const tabs = [
  { key: 'chat', label: '对话', icon: ChatbubbleEllipsesOutline, to: '/' },
  { key: 'assets', label: '资产', icon: AlbumsOutline, to: '/assets' }
];
const activeKey = computed(() => (route.path.startsWith('/assets') ? 'assets' : 'chat'));
function go(tab) {
  if (tab.key === activeKey.value) return;
  router.push(tab.to);
}
</script>

<template>
  <div class="m-shell">
    <!-- 顶栏：标题 + 页面操作 + 用户(退出登录) -->
    <header class="m-top">
      <span class="mt-title">{{ title }}</span>
      <div class="mt-actions">
        <template v-if="isChat">
          <n-button quaternary size="small" class="mt-btn" @click="openHistory">
            <template #icon><n-icon :size="15"><TimeOutline /></n-icon></template>
            历史
          </n-button>
          <n-button quaternary size="small" class="mt-btn" @click="actions.newChat()">
            <template #icon><n-icon :size="15"><AddOutline /></n-icon></template>
            新对话
          </n-button>
        </template>
        <n-button quaternary size="small" round class="mt-btn" :title="modeTitle" @click="onToggleMode">
          <template #icon><n-icon :size="16" color="var(--text3)"><component :is="modeIcon" /></n-icon></template>
        </n-button>
        <n-dropdown trigger="click" :options="userOptions" placement="bottom-end" @select="onUser">
          <n-button quaternary size="small" round class="mt-user">
            <template #icon><n-icon :size="16" color="var(--text3)"><PersonCircleOutline /></n-icon></template>
            {{ (state.user && (state.user.nickname || state.user.username)) || '未登录' }}
          </n-button>
        </n-dropdown>
      </div>
    </header>

    <main class="m-main">
      <router-view />
    </main>

    <!-- 底部 Tab 栏 -->
    <nav class="m-tabs">
      <div
        v-for="t in tabs"
        :key="t.key"
        class="m-tab"
        :class="{ active: t.key === activeKey }"
        @click="go(t)"
      >
        <n-icon :size="22" :color="t.key === activeKey ? 'var(--accent)' : 'var(--text5)'">
          <component :is="t.icon" />
        </n-icon>
        <span class="mt-label">{{ t.label }}</span>
      </div>
    </nav>
  </div>
</template>

<style scoped>
.m-shell {
  height: 100vh;
  height: 100dvh;   /* 动态视口：跟随移动端浏览器地址栏/工具栏伸缩，避免底部 Tab 被浏览器栏遮挡（旧浏览器回退 100vh） */
  display: flex;
  flex-direction: column;
  background: var(--bg);
}

/* 顶栏：安全区顶部适配 */
.m-top {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 8px;
  border-bottom: 1px solid var(--border-divider);
}
.mt-title { font-size: 16px; font-weight: 700; color: var(--text1); }
.mt-actions { display: flex; align-items: center; gap: 2px; }
.mt-btn { --n-padding-left: 8px !important; --n-padding-right: 8px !important; }
.mt-user {
  font-size: 12px; color: var(--text3);
  max-width: 110px;
}
.mt-user :deep(.n-button__content) { overflow: hidden; text-overflow: ellipsis; }

.m-main {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* 底部 Tab 栏：细边框 + 安全区适配 */
.m-tabs {
  flex: 0 0 auto;
  display: flex;
  align-items: stretch;
  background: var(--surface2);
  border-top: 1px solid var(--border-divider);
  padding-bottom: env(safe-area-inset-bottom, 0px);
  -webkit-user-select: none;
  user-select: none;
}
.m-tab {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 7px 0 6px;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
}
.mt-label { font-size: 10.5px; line-height: 1; color: var(--text5); }
.m-tab.active .mt-label { color: var(--accent); font-weight: 600; }
</style>
