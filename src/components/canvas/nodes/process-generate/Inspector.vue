<script setup>
import { NSelect } from 'naive-ui';
import { MODES, MODE_ORDER, RESOLUTIONS, QUALITIES, ASPECTS } from '../../../../config.js';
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

const resOptions = Object.keys(RESOLUTIONS).map(k => ({ label: k, value: k }));
const aspOptions = Object.keys(ASPECTS).map(k => ({ label: k, value: ASPECTS[k].short }));
const qualOptions = Object.keys(QUALITIES).map(k => ({ label: k, value: k }));
const durOptions = [4, 5, 10, 15].map(v => ({ label: `${v} 秒`, value: v }));
const modeOptions = [{ label: '自动判定', value: 'auto' }, ...MODE_ORDER.map(k => ({ label: MODES[k].label, value: k }))];
</script>

<template>
  <InspSection title="生成参数">
    <InspField label="生成模式">
      <n-select v-model:value="node.data.mode" :options="modeOptions" size="small" />
    </InspField>
    <InspHint>「自动判定」按已连接参考自动匹配；手动选择将按该模式校验参考是否满足</InspHint>
    <InspGrid>
      <InspField label="分辨率">
        <n-select v-model:value="node.data.resolution" :options="resOptions" size="small" />
      </InspField>
      <InspField label="画幅比例">
        <n-select v-model:value="node.data.aspectRatio" :options="aspOptions" size="small" />
      </InspField>
      <InspField label="生成质量">
        <n-select v-model:value="node.data.quality" :options="qualOptions" size="small" />
      </InspField>
      <InspField label="视频时长">
        <n-select v-model:value="node.data.duration" :options="durOptions" size="small" />
      </InspField>
    </InspGrid>
  </InspSection>
  <InspSection title="接线">
    <InspLinks :node="node" :ports="ports" :port-on="portOn" />
  </InspSection>
  <InspHint>把「文本」与参考节点连到端口后，点击顶部「运行工作流」生成成片</InspHint>
</template>
