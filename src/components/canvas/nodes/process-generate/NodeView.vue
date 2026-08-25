<script setup>
import { NSelect } from 'naive-ui';
import { MODES, MODE_ORDER, RESOLUTIONS, QUALITIES, ASPECTS } from '../../../../config.js';

// 视频生成节点正文：参数可直接在画布内下拉编辑（与右侧属性面板共享同一 node.data）
const props = defineProps({ node: { type: Object, required: true } });

const resOptions = Object.keys(RESOLUTIONS).map(k => ({ label: k, value: k }));
const aspOptions = Object.keys(ASPECTS).map(k => ({ label: k, value: ASPECTS[k].short }));
const qualOptions = Object.keys(QUALITIES).map(k => ({ label: k, value: k }));
const durOptions = [4, 5, 10, 15].map(v => ({ label: `${v} 秒`, value: v }));
const modeOptions = [{ label: '自动判定', value: 'auto' }, ...MODE_ORDER.map(k => ({ label: MODES[k].label, value: k }))];
</script>

<template>
  <div class="ng-params">
    <span class="ng-p full">
      <em>模式</em>
      <n-select v-model:value="props.node.data.mode" :options="modeOptions" size="small" class="ng-sel" />
    </span>
    <span class="ng-p">
      <em>分辨率</em>
      <n-select v-model:value="props.node.data.resolution" :options="resOptions" size="small" class="ng-sel" />
    </span>
    <span class="ng-p">
      <em>画幅</em>
      <n-select v-model:value="props.node.data.aspectRatio" :options="aspOptions" size="small" class="ng-sel" />
    </span>
    <span class="ng-p">
      <em>质量</em>
      <n-select v-model:value="props.node.data.quality" :options="qualOptions" size="small" class="ng-sel" />
    </span>
    <span class="ng-p">
      <em>时长</em>
      <n-select v-model:value="props.node.data.duration" :options="durOptions" size="small" class="ng-sel" />
    </span>
  </div>
</template>

<style scoped>
.ng-params {
  display: grid; grid-template-columns: 1fr 1fr; gap: 5px 10px;
  padding: 2px 2px 0;
}
.ng-p { display: flex; align-items: center; gap: 6px; min-width: 0; }
.ng-p.full { grid-column: 1 / -1; }
.ng-p em { flex: none; font-style: normal; font-size: 10.5px; color: var(--text5); width: 30px; }
.ng-sel { flex: 1; min-width: 0; --n-font-size: 11.5px; }
.ng-sel :deep(.n-base-selection) { font-size: 11.5px; }
</style>
