<script setup>
import { computed } from 'vue';
import { NIcon } from 'naive-ui';
import { ImageOutline, VideocamOutline, MusicalNotesOutline, AddOutline, CloseOutline } from '@vicons/ionicons5';
import { REF_LIMITS } from '../../../../config.js';
import InspSection from '../../insp/InspSection.vue';
import InspLinks from '../../insp/InspLinks.vue';

// 参考文件属性（图像 / 视频 / 音频 共用）：图像=缩略宫格，视频/音频=列表行
const props = defineProps({
  node: { type: Object, required: true },
  ports: { type: Object, required: true },
  portOn: { type: Function, required: true }
});
const emit = defineEmits(['pick', 'remove']);

const KIND = {
  image: { icon: ImageOutline, accept: 'image/*', label: '图像', desc: '一张或多张参考图像' },
  video: { icon: VideocamOutline, accept: 'video/*', label: '视频', desc: '参考视频片段' },
  audio: { icon: MusicalNotesOutline, accept: 'audio/*', label: '音频', desc: '参考音频片段' }
};
const meta = computed(() => KIND[props.node.type] || KIND.image);

function onPick(e) {
  emit('pick', e.target.files);
  e.target.value = '';
}
</script>

<template>
  <InspSection :title="'参考' + meta.label">
    <template #extra><em>最多 {{ REF_LIMITS[node.type] }} 个</em></template>

    <label class="ib-upload">
      <input type="file" :accept="meta.accept" multiple class="nn-file-input" @change="onPick" />
      <n-icon :size="16"><AddOutline /></n-icon>
      <span>添加{{ meta.label }}文件</span>
    </label>

    <!-- 图像：缩略图宫格 -->
    <div v-if="node.type === 'image'" class="ibf-grid">
      <div v-for="(f, i) in node.data.files" :key="i" class="ibf-cell" :title="f.name">
        <img v-if="f.url" :src="f.url" class="ibf-cell-img" alt="" />
        <span v-else class="ibf-cell-ph"><n-icon :size="15"><component :is="meta.icon" /></n-icon></span>
        <span class="ibf-cell-del" title="移除" @click.stop="emit('remove', i)"><n-icon :size="9"><CloseOutline /></n-icon></span>
      </div>
      <div v-if="!node.data.files.length" class="ib-file-empty">还没有文件，点上方添加；也可把文件直接拖到画布自动生成节点</div>
    </div>

    <!-- 视频 / 音频：列表行 -->
    <div v-else class="ib-file-list">
      <div v-for="(f, i) in node.data.files" :key="i" class="ib-file">
        <span class="ibf-tile">
          <n-icon :size="14"><VideocamOutline v-if="node.type === 'video'" /><MusicalNotesOutline v-else /></n-icon>
        </span>
        <span class="ibf-name">{{ f.name }}</span>
        <span v-if="f.id" class="ibf-id" title="已缓存到后端，可跨会话复用">已缓存</span>
        <span class="ibf-del" @click.stop="emit('remove', i)"><n-icon :size="12"><CloseOutline /></n-icon></span>
      </div>
      <div v-if="!node.data.files.length" class="ib-file-empty">还没有文件，点上方添加；也可把文件直接拖到画布自动生成节点</div>
    </div>
  </InspSection>

  <InspSection title="接线">
    <InspLinks :node="node" :ports="ports" :port-on="portOn" />
  </InspSection>
</template>

<style scoped>
.ib-upload {
  display: flex; align-items: center; justify-content: center; gap: 7px;
  padding: 13px 8px;
  border: 1px dashed var(--border);
  border-radius: 10px;
  color: var(--text3);
  font-size: 12px;
  cursor: pointer;
  transition: border-color .15s, color .15s;
}
.ib-upload:hover { border-color: color-mix(in srgb, var(--accent) 60%, var(--border)); color: var(--accent); }
.nn-file-input { display: none; }
.ibf-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; }
.ibf-cell {
  position: relative; aspect-ratio: 1 / 1;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden; border-radius: 8px;
  background: var(--bg-deep); border: 1px solid var(--border-soft);
}
.ibf-cell-img { width: 100%; height: 100%; object-fit: cover; background: var(--black); display: block; }
.ibf-cell-ph { color: var(--text6); display: flex; }
.ibf-cell-del {
  position: absolute; top: 3px; right: 3px;
  width: 15px; height: 15px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 4px;
  background: color-mix(in srgb, var(--black) 55%, transparent);
  color: var(--text1);
  cursor: pointer; opacity: 0;
  transition: opacity .12s, background .12s;
}
.ibf-cell:hover .ibf-cell-del { opacity: 1; }
.ibf-cell-del:hover { background: var(--danger-strong); }
.ibf-cell:hover { border-color: color-mix(in srgb, var(--accent) 40%, var(--border-soft)); }

.ib-file-list { display: flex; flex-direction: column; gap: 5px; }
.ib-file { display: flex; align-items: center; gap: 7px; padding: 5px; border-radius: 8px; background: var(--surface2); border: 1px solid var(--border-soft); }
.ibf-tile { width: 34px; height: 34px; flex: none; display: flex; align-items: center; justify-content: center; color: var(--text5); }
.ibf-name { flex: 1; min-width: 0; font-size: 11px; color: var(--text2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ibf-id { flex: none; font-size: 9px; color: var(--success); }
.ibf-del { flex: none; width: 20px; height: 20px; display: flex; align-items: center; justify-content: center; border-radius: 6px; color: var(--text5); cursor: pointer; transition: background .15s, color .15s; }
.ibf-del:hover { background: var(--danger-bg); color: var(--danger); }
.ib-file-empty { font-size: 11px; line-height: 1.7; color: var(--text5); }
</style>
