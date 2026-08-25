<script setup>
import { NInput } from 'naive-ui';
import InspSection from '../../insp/InspSection.vue';

defineProps({ node: { type: Object, required: true } });
</script>

<template>
  <InspSection title="文本描述">
    <n-input
      v-model:value="node.data.text"
      type="textarea" :autosize="{ minRows: 6, maxRows: 14 }"
      placeholder="描述要生成的视频内容…"
      class="it-ta"
    />
    <p class="it-meta">{{ (node.data.text || '').length }} 字 · 输出端口连接到「视频生成」的文本端口</p>
  </InspSection>
</template>

<style scoped>
.it-ta :deep(textarea) { font-size: 12.5px; line-height: 1.6; }
.it-meta { font-size: 10.5px; color: var(--text5); line-height: 1.6; margin: 0; }
</style>
