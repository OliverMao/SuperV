<script setup>
import InspSection from '../../insp/InspSection.vue';
import InspHint from '../../insp/InspHint.vue';
import XgVideo from '../../../XgVideo.vue';

defineProps({ node: { type: Object, required: true } });
</script>

<template>
  <InspSection v-if="node.data.resultUrl" title="成片预览">
    <div class="ib-video">
      <XgVideo :url="node.data.resultUrl" />
    </div>
    <p class="ib-meta">{{ node.data.meta }}</p>
  </InspSection>
  <InspHint v-else>把「视频生成」的输出端口连到这里，运行工作流后展示成片</InspHint>
</template>

<style scoped>
.ib-video { width: 100%; aspect-ratio: 16 / 9; border-radius: 10px; background: var(--black); overflow: hidden; }
.ib-meta { font-size: 10.5px; color: var(--text5); line-height: 1.6; margin: 0; }
</style>
