<script setup>
import { computed } from 'vue';

// 通用接线清单：列出节点所有输入/输出端口及连接状态
const props = defineProps({
  node: { type: Object, required: true },
  ports: { type: Object, required: true },     // { inputs: [...], outputs: [...] }
  portOn: { type: Function, required: true }
});

const rows = computed(() => {
  const list = [];
  (props.ports.inputs || []).forEach(p => list.push({ key: 'in:' + p.key, label: p.label, side: 'in', port: p.key }));
  (props.ports.outputs || []).forEach(p => list.push({ key: 'out:' + p.key, label: p.label, side: 'out', port: p.key }));
  return list;
});
</script>

<template>
  <div class="ib-links">
    <div v-for="r in rows" :key="r.key" class="il-row">
      <span class="il-dot" :class="{ on: portOn(node, r.side, r.port) }"></span>
      <span>{{ r.label }}</span>
      <span class="il-state">{{ portOn(node, r.side, r.port) ? '已连接' : '未连接' }}</span>
    </div>
  </div>
</template>

<style scoped>
.ib-links { display: flex; flex-direction: column; gap: 2px; }
.il-row { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--text2); padding: 4px 2px; }
.il-dot { width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid var(--text6); background: transparent; flex: none; }
.il-dot.on { border-color: var(--accent); background: var(--accent); }
.il-state { margin-left: auto; font-size: 10px; color: var(--text5); }
.il-dot.on ~ .il-state { color: var(--success); }
</style>
