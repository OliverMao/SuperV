<script setup>
import { computed, h, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NIcon, NDropdown } from 'naive-ui';
import { PersonCircleOutline, LogOutOutline, SunnyOutline, MoonOutline } from '@vicons/ionicons5';
import { state, actions } from '../store.js';
import { activeMode, setMode } from '../styles/theme.js';

const route = useRoute();
const router = useRouter();
const show = ref(false);

// 明暗模式切换（与山峰主题正交；经 setMode 持久化后刷新，UI 展示“将要切到的模式”图标）
const isDark = activeMode === 'dark';
const modeIcon = isDark ? SunnyOutline : MoonOutline;
const modeTitle = isDark ? '切换到浅色模式' : '切换到深色模式';
function onToggleMode() { setMode(isDark ? 'light' : 'dark'); }

// 各主页面在顶部栏展示的标题与副标题（随当前路由切换；开始创作页不需要标题，保留占位）
const PAGE_TITLES = {
  '/canvas': { title: '画布工作流', sub: '节点编排 · 拖拽连线 · 一键生成' },
  '/assets': { title: '我的资产', sub: '管理已生成的视频与生成记录' }
};
const page = computed(() => PAGE_TITLES[route.path] || null);

const options = [
  { label: '退出登录', key: 'logout', icon: () => h(NIcon, null, { default: () => h(LogOutOutline) }) }
];

async function onSelect(key) {
  show.value = false;
  if (key === 'logout') {
    await actions.logout();
    router.push('/login');
  }
}
</script>

<template>
  <header class="topbar">
    <div class="tb-title-wrap">
      <template v-if="page">
        <span class="tb-title">{{ page.title }}</span>
        <span class="tb-sub">{{ page.sub }}</span>
      </template>
    </div>

    <div class="tb-right">
      <n-button quaternary size="small" round class="mode-btn" :title="modeTitle" @click="onToggleMode">
        <template #icon>
          <n-icon color="var(--text3)"><component :is="modeIcon" /></n-icon>
        </template>
      </n-button>

      <n-dropdown
        trigger="click"
        :options="options"
        :show="show"
        placement="bottom-end"
        @update:show="v => show = v"
        @select="onSelect"
      >
        <n-button quaternary size="small" round class="user-btn">
          <template #icon>
            <n-icon color="var(--text3)"><PersonCircleOutline /></n-icon>
          </template>
          {{ (state.user && (state.user.nickname || state.user.username)) || '未登录' }}
        </n-button>
      </n-dropdown>
    </div>
  </header>
</template>

<style scoped>
.topbar {
  position: sticky; top: 0; z-index: 20;
  display: flex; align-items: center; justify-content: space-between;
  padding: 12px 20px 10px;
  pointer-events: none;
}
.tb-title-wrap {
  display: flex; align-items: baseline; gap: 10px;
  pointer-events: auto;
  min-width: 0;
  min-height: 18px;   /* 生成页无标题时仍保留占位，顶栏高度/布局不塌陷 */
}
.tb-title { font-size: 16px; font-weight: 700; color: var(--text1); letter-spacing: .2px; }
.tb-sub { font-size: 11.5px; color: var(--text5); }
.topbar :deep(.n-button) { pointer-events: auto; }
.user-btn { font-size: 12px; color: var(--text3); }
.tb-right { display: flex; align-items: center; gap: 6px; pointer-events: auto; }
.mode-btn { width: 30px; color: var(--text3); }
.mode-btn:hover { color: var(--accent); }

@media (max-width: 1180px) {
  .tb-sub { display: none; }
}
</style>
