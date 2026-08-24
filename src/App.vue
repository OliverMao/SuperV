<script setup>
import { onMounted, onUnmounted } from 'vue';
import { NConfigProvider, NMessageProvider, NGlobalStyle, darkTheme, zhCN, dateZhCN } from 'naive-ui';
import Sidebar from './components/Sidebar.vue';
import TopBar from './components/TopBar.vue';
import { state, actions } from './store.js';
import { themeOverrides } from './naive.js';

onMounted(() => {
  actions.initHistory();   // 启动时从后端拉取历史对话（自动迁移旧版 localStorage 数据）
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
      <div class="app-body">
        <!-- 左侧导航：icon 列 + 面板 -->
        <Sidebar />

        <!-- 主区域：顶部栏 + 各路由页面（开始创作 #/、我的资产 #/assets） -->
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
