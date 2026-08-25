<script setup>
import { NInputNumber } from 'naive-ui';
import InspSection from '../../insp/InspSection.vue';
import InspGrid from '../../insp/InspGrid.vue';
import InspField from '../../insp/InspField.vue';
import InspHint from '../../insp/InspHint.vue';
import InspLinks from '../../insp/InspLinks.vue';

defineProps({
  node: { type: Object, required: true },
  ports: { type: Object, required: true },
  portOn: { type: Function, required: true }
});
</script>

<template>
  <InspSection title="目标尺寸">
    <InspGrid>
      <InspField label="宽度 (px)">
        <n-input-number v-model:value="node.data.width" :min="64" :max="2048" :step="32" size="small" />
      </InspField>
      <InspField label="高度 (px)">
        <n-input-number v-model:value="node.data.height" :min="64" :max="2048" :step="32" size="small" />
      </InspField>
    </InspGrid>
    <InspHint>接在「图像参考」之后、视频生成之前，用于调整送入生成的参考图分辨率</InspHint>
  </InspSection>
  <InspSection title="接线">
    <InspLinks :node="node" :ports="ports" :port-on="portOn" />
  </InspSection>
</template>
