<script setup>
import { NInputNumber } from 'naive-ui';

// 色彩调整节点正文：亮度 / 对比度 / 饱和度（画布内可直接改，0~200%）
defineProps({ node: { type: Object, required: true } });
</script>

<template>
  <div class="cc-list">
    <span class="cc">
      <em>亮度</em>
      <n-input-number v-model:value="node.data.brightness" :min="0" :max="200" size="small" :show-button="false" class="cc-num" />
      <b>%</b>
    </span>
    <span class="cc">
      <em>对比</em>
      <n-input-number v-model:value="node.data.contrast" :min="0" :max="200" size="small" :show-button="false" class="cc-num" />
      <b>%</b>
    </span>
    <span class="cc">
      <em>饱和</em>
      <n-input-number v-model:value="node.data.saturation" :min="0" :max="200" size="small" :show-button="false" class="cc-num" />
      <b>%</b>
    </span>
  </div>
</template>

<style scoped>
.cc-list { display: flex; flex-direction: column; gap: 5px; padding: 2px 2px 0; }
.cc { display: flex; align-items: center; gap: 6px; min-width: 0; }
.cc em { flex: none; font-style: normal; font-size: 10.5px; color: var(--text5); width: 26px; }
.cc-num { flex: 1; min-width: 0; --n-font-size: 11.5px; }
.cc-num :deep(.n-base-selection), .cc-num :deep(input) { font-size: 11.5px; }
.cc b { flex: none; font-size: 10px; color: var(--text6); font-weight: 400; }
</style>
