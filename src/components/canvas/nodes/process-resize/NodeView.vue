<script setup>
import { NInputNumber } from 'naive-ui';

// 尺寸调整节点正文：目标宽 / 高（画布内可直接改）
defineProps({ node: { type: Object, required: true } });
</script>

<template>
  <div class="rx-grid">
    <span class="rx">
      <em>宽</em>
      <n-input-number
        v-model:value="node.data.width" :min="64" :max="2048" :step="32"
        size="small" :show-button="false" class="rx-num"
      />
    </span>
    <span class="rx">
      <em>高</em>
      <n-input-number
        v-model:value="node.data.height" :min="64" :max="2048" :step="32"
        size="small" :show-button="false" class="rx-num"
      />
    </span>
    <span class="rx-unit">px</span>
  </div>
</template>

<style scoped>
.rx-grid {
  display: grid; grid-template-columns: 1fr 1fr auto;
  gap: 5px 6px; align-items: center;
  padding: 2px 2px 0;
}
.rx { display: flex; align-items: center; gap: 5px; min-width: 0; }
.rx em { flex: none; font-style: normal; font-size: 10.5px; color: var(--text5); }
.rx-num { flex: 1; min-width: 0; --n-font-size: 11.5px; }
.rx-num :deep(.n-base-selection), .rx-num :deep(input) { font-size: 11.5px; }
.rx-unit { font-size: 10px; color: var(--text6); padding-right: 2px; }
</style>
