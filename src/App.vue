<script setup>
import { onMounted, onUnmounted } from 'vue';
import { NConfigProvider, NMessageProvider, NGlobalStyle, darkTheme, zhCN, dateZhCN } from 'naive-ui';
import Sidebar from './components/Sidebar.vue';
import TopBar from './components/TopBar.vue';
import ResultPanel from './components/ResultPanel.vue';
import Composer from './components/Composer.vue';
import HelpFab from './components/HelpFab.vue';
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
        <Sidebar />
        <main class="main">
          <TopBar />

          <section class="content" v-show="!state.agentActive">
            <template v-if="!state.resultVideoUrl && !state.generating">
              <div class="greeting">你好，想创作什么？</div>
            </template>
            <ResultPanel v-else />
          </section>

          <Composer />
          <HelpFab />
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
.content {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 10px 28px;
}
.greeting {
  font-size: 30px;
  font-weight: 700;
  color: #f2f3f5;
  margin: 0 0 28px;
  letter-spacing: .5px;
}
</style>
