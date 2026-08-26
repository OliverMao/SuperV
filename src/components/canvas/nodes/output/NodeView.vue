<script setup>
import { NIcon } from 'naive-ui';
import { PlayCircleOutline } from '@vicons/ionicons5';
import XgVideo from '../../../XgVideo.vue';

// 输出节点正文：成片视频（基于开源组件 xgplayer）/ 空态占位
defineProps({ node: { type: Object, required: true } });
</script>

<template>
  <div class="nn-output" :class="{ has: node.data.resultUrl }">
    <div v-if="node.data.resultUrl" class="nn-video">
      <XgVideo :url="node.data.resultUrl" />
    </div>
    <div v-else class="nn-output-empty">
      <n-icon :size="18"><PlayCircleOutline /></n-icon>
      <span class="oe-text">运行工作流后<br />在此展示成片</span>
    </div>
    <div v-if="node.data.resultUrl && node.data.meta" class="nn-meta">{{ node.data.meta }}</div>
  </div>
</template>

<style scoped>
.nn-output { display: flex; flex-direction: column; gap: 6px; }
.nn-video { width: 100%; aspect-ratio: 16 / 9; border-radius: 8px; background: var(--black); border: 1px solid var(--border-soft); overflow: hidden; }
.nn-meta { font-size: 9.5px; color: var(--text5); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nn-output-empty {
  display: flex; flex-direction: column; align-items: center; gap: 7px;
  padding: 16px 10px;
  border: 1px dashed var(--border);
  border-radius: 8px;
  color: var(--text5);
}
.oe-text { font-size: 11px; color: var(--text5); text-align: center; line-height: 1.5; }
</style>
