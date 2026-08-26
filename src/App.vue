<script setup>
import { onUnmounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NConfigProvider, NMessageProvider, NGlobalStyle, zhCN, dateZhCN } from 'naive-ui';
import Sidebar from './components/Sidebar.vue';
import TopBar from './components/TopBar.vue';
import MobileShell from '../mobile/Shell.vue';
import { isMobile } from './detect.js';
import { state, actions } from './store.js';
import { themeOverrides, naiveTheme } from './naive.js';

const route = useRoute();
const isLogin = () => route.path === '/login';   // 登录页全屏展示，不套布局
const isMobileDevice = isMobile();               // 设备 UA 自动切换：手机 → 手机版布局+组件

// 登录态变化时同步该用户的对话数据：
//   · 登录/注册/恢复登录态（user 从 null → 有值）→ 拉取该用户历史对话
//   · 登出（user → null）→ 清空对话与创作现场，避免串用上个用户的记忆
watch(
  () => state.user,
  async (u) => {
    if (state.authLoaded && u) {
      await actions.initHistory();   // 拉取当前用户历史对话（登录后自动切本人数据）
    }
  },
  { immediate: true }
);

onUnmounted(() => {
  state.refs.forEach(r => URL.revokeObjectURL(r.url));
  state.history.forEach(h => URL.revokeObjectURL(h.url));
  if (state.resultVideoUrl && state.resultVideoUrl.startsWith('blob:')) {
    URL.revokeObjectURL(state.resultVideoUrl);
  }
});
</script>

<template>
  <n-config-provider
    :theme="naiveTheme"
    :theme-overrides="themeOverrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
    class="app-root"
  >
    <n-global-style />
    <n-message-provider placement="top">
      <!-- 登录页：全屏（登录/注册），不显示侧栏/顶栏/底部 Tab -->
      <router-view v-if="isLogin()" />

      <!-- 手机模式（UA 自动识别）：底部 Tab 壳 + 手机版页面 -->
      <MobileShell v-else-if="isMobileDevice" />

      <!-- 桌面模式主布局：左侧导航 + 主区域 -->
      <div v-else class="app-body">
        <Sidebar />
        <main class="main">
          <TopBar />
          <router-view />
        </main>
      </div>
    </n-message-provider>
  </n-config-provider>
</template>

<style scoped>
.app-body {
  display: flex;
  height: 100vh;
}
.main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100vh;
}
</style>
