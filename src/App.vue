<script setup>
import { onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { NConfigProvider, NMessageProvider, NGlobalStyle, darkTheme, zhCN, dateZhCN } from 'naive-ui';
import Sidebar from './components/Sidebar.vue';
import TopBar from './components/TopBar.vue';
import { state, actions } from './store.js';
import { themeOverrides } from './naive.js';

const route = useRoute();
const isLogin = () => route.path === '/login';   // 登录页全屏展示，不套主布局

onMounted(() => {
  if (state.user) actions.initHistory();   // 登录后启动时从后端拉取历史对话（自动迁移旧版 localStorage 数据）
});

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
    :theme="darkTheme"
    :theme-overrides="themeOverrides"
    :locale="zhCN"
    :date-locale="dateZhCN"
    class="app-root"
  >
    <n-global-style />
    <n-message-provider placement="top">
      <!-- 登录页：全屏（登录/注册），不显示侧栏与顶栏 -->
      <router-view v-if="isLogin()" />

      <!-- 已登录主布局：左侧导航 + 主区域 -->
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
