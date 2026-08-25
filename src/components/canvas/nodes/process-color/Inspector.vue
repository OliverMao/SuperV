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
  <InspSection title="色彩调整">
    <InspGrid>
      <InspField label="亮度">
        <n-input-number v-model:value="node.data.brightness" :min="0" :max="200" size="small" />
      </InspField>
      <InspField label="对比度">
        <n-input-number v-model:value="node.data.contrast" :min="0" :max="200" size="small" />
      </InspField>
      <InspField label="饱和度">
        <n-input-number v-model:value="node.data.saturation" :min="0" :max="200" size="small" />
      </InspField>
    </InspGrid>
    <InspHint>以百分比调节（100% 为原始），可接在「图像参考」或尺寸调整之后</InspHint>
  </InspSection>
  <InspSection title="接线">
    <InspLinks :node="node" :ports="ports" :port-on="portOn" />
  </InspSection>
</template>
