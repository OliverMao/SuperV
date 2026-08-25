<script setup>
import ResultPanel from '../components/ResultPanel.vue';
import Composer from '../components/Composer.vue';
import HelpFab from '../components/HelpFab.vue';
import { state } from '../store.js';
</script>

<template>
  <!-- 主内容区：无结果时欢迎语 / 有结果显示 + 底部输入条 -->
  <section class="content" v-show="!state.agentActive">
    <template v-if="!state.resultVideoUrl && !state.generating">
      <div class="greeting">你好，想创作什么？</div>
    </template>
    <ResultPanel v-else />
  </section>

  <Composer />
  <HelpFab />
</template>

<style scoped>
.content {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 10px 28px 10px 48px;   /* 左侧留白：避开折叠面板的展开按钮 */
}
.greeting {
  font-size: 30px;
  font-weight: 700;
  color: var(--text1);
  margin: 0 0 28px;
  letter-spacing: .5px;
}
</style>
