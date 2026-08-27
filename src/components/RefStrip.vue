<script setup>
import { computed } from 'vue';
import { state, actions, getters } from '../store.js';
import VideoThumb from './VideoThumb.vue';

// 与主输入区一致：已随消息发进对话线程/气泡的参考（气泡里可见）不再重复展示在参考条里
const visibleRefs = computed(() => getters.unsentRefs());
const sentIds = computed(() => {
  const s = new Set();
  for (const t of state.agentTurns) {
    if (t.role !== 'user') continue;
    for (const r of (t.refs || [])) if (r.id) s.add(r.id);
  }
  return s;
});
// 可见下标 → state.refs 真实下标（可见列表过滤掉了已发送参考，移除时要换算）
function refIndex(vi) {
  let seen = -1;
  for (let i = 0; i < state.refs.length; i++) {
    if (sentIds.value.has(state.refs[i].id)) continue;
    seen++;
    if (seen === vi) return i;
  }
  return -1;
}
</script>

<template>
  <div v-if="visibleRefs.length" class="ref-strip">
    <div v-for="(ref, i) in visibleRefs" :key="i" class="ref-card" :class="{ restored: ref.restored && !ref.id }">
      <span class="badge">{{ i + 1 }}</span>
      <button type="button" class="rm" @click="actions.removeRef(refIndex(i))" title="移除">×</button>
      <img v-if="ref.kind === 'image' && ref.url" :src="ref.url" alt="" />
      <VideoThumb v-else-if="ref.kind === 'video' && ref.url" :url="ref.url" />
      <div v-else-if="ref.kind === 'audio' && ref.url" class="audio-thumb">🎵</div>
      <div v-else class="ph-thumb" :title="ref.restored ? ref.name + '（缓存失效，需重新上传）' : ref.name">{{ ref.name }}</div>
    </div>
  </div>
</template>

<style scoped>
.ref-strip {
  width: min(860px, 100%);
  display: flex; gap: 8px;
  padding: 0 0 10px;
}
.ref-card {
  position: relative; width: 56px; height: 56px; flex: 0 0 56px;
  border-radius: 9px; overflow: hidden; background: var(--black); border: 1px solid var(--border);
}
.ref-card img, .ref-card video { width: 100%; height: 100%; object-fit: cover; display: block; }
.audio-thumb {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  font-size: 20px; background: linear-gradient(135deg, var(--accent-from), var(--accent-to));
}
.ph-thumb {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  padding: 4px; box-sizing: border-box;
  font-size: 8px; line-height: 1.2; color: var(--text4); text-align: center;
  background: repeating-linear-gradient(45deg, var(--border-soft), var(--border-soft) 6px, var(--border-inner) 6px, var(--border-inner) 12px);
  word-break: break-all; overflow: hidden;
}
.ref-card.restored { outline: 1px dashed var(--scrollbar); }
.badge {
  position: absolute; top: 2px; left: 2px; z-index: 2;
  background: color-mix(in srgb, var(--black) 60%, transparent); color: var(--white); border-radius: 4px;
  padding: 0 5px; font-size: 10px; line-height: 15px;
}
.rm {
  position: absolute; top: 2px; right: 2px; z-index: 2;
  width: 16px; height: 16px; line-height: 14px; padding: 0;
  font-size: 13px; color: var(--white); background: color-mix(in srgb, var(--black) 60%, transparent);
  border: none; border-radius: 4px; cursor: pointer;
}
.rm:hover { background: var(--danger-strong); }
</style>
