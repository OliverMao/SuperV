<script setup>
import { computed, ref } from 'vue';
import { NIcon } from 'naive-ui';
import { ImageOutline, VideocamOutline, MusicalNotesOutline, AddOutline, CloseOutline } from '@vicons/ionicons5';

// 参考文件节点正文（图像 / 视频 / 音频 共用）
//  · 图像：空态/单张 → ComfyUI 式大预览上传区；多张 → 3 列宫格（最多 9 张 + 追加格）
//  · 视频/音频：主预览/上传区 + 底部轻量标签（点击切换、悬停删除）
const props = defineProps({
  node: { type: Object, required: true }
});
const emit = defineEmits(['pick', 'remove']);

const K = {
  image: { icon: ImageOutline, accept: 'image/*', label: '图像', desc: '一张或多张参考图像' },
  video: { icon: VideocamOutline, accept: 'video/*', label: '视频', desc: '参考视频片段' },
  audio: { icon: MusicalNotesOutline, accept: 'audio/*', label: '音频', desc: '参考音频片段' }
};
const meta = computed(() => K[props.node.type] || K.image);
const isImage = computed(() => props.node.type === 'image');

const files = computed(() => props.node.data.files || []);
const GRID_MAX = 9;                 // 图像宫格最多 9 张
const pIdx = ref(0);                // 仅视频/音频使用（当前预览下标）
const cur = computed(() => files.value[pIdx.value] || files.value[0]);

function onPick(e) {
  emit('pick', e.target.files);
  e.target.value = '';
}
function del(i) {
  emit('remove', i);
  const rest = props.node.data.files.length - 1;
  if (pIdx.value >= rest) pIdx.value = Math.max(0, rest - 1);
}
</script>

<template>
  <!-- 图像：空态 / 单张 → 大预览上传区 -->
  <label
    v-if="isImage && files.length < 2"
    class="nf-preview" :class="{ empty: !files.length }"
  >
    <input type="file" :accept="meta.accept" multiple class="nf-input" @change="onPick" />
    <template v-if="files.length && cur">
      <img v-if="cur.url" :src="cur.url" class="nf-img" alt="" />
      <span v-if="files.length > 1" class="nf-page">{{ pIdx + 1 }}/{{ files.length }}</span>
      <span v-if="files.length === 1" class="nf-del-once" title="移除" @click.stop="del(0)"><n-icon :size="10"><CloseOutline /></n-icon></span>
    </template>
    <div v-else class="nf-empty">
      <n-icon :size="20"><ImageOutline /></n-icon>
      <span>点击添加图像</span>
      <em>{{ meta.desc }}</em>
    </div>
  </label>

  <!-- 图像：多张 → 3 列宫格（最多 9 张） -->
  <div v-else-if="isImage" class="nf-grid">
    <div
      v-for="(f, i) in files.slice(0, GRID_MAX)" :key="i"
      class="ng-cell" :title="f.name"
    >
      <template v-if="f.url">
        <img :src="f.url" class="ng-img" alt="" />
        <span class="ng-del" title="移除" @click.stop="del(i)"><n-icon :size="8"><CloseOutline /></n-icon></span>
      </template>
      <span v-else class="ng-ph"><n-icon :size="14"><ImageOutline /></n-icon></span>
    </div>
    <!-- 末尾追加格（未满 9 张时显示） -->
    <label v-if="files.length < GRID_MAX" class="ng-cell ng-add" title="追加图像">
      <input type="file" :accept="meta.accept" multiple class="nf-input" @change="onPick" />
      <n-icon :size="16"><AddOutline /></n-icon>
    </label>
    <!-- 超出 9 张的剩余数量角标 -->
    <span v-else-if="files.length > GRID_MAX" class="ng-more">+{{ files.length - GRID_MAX }}</span>
  </div>

  <!-- 视频 / 音频：主预览 + 标签列表 -->
  <template v-else>
    <!-- 主预览 / 上传区：点击追加文件 -->
    <label class="nf-preview" :class="{ empty: !files.length }">
      <input type="file" :accept="meta.accept" multiple class="nf-input" @change="onPick" />
      <template v-if="files.length && cur">
        <div class="nf-tile">
          <n-icon :size="20"><component :is="meta.icon" /></n-icon>
          <span>{{ cur.name }}</span>
        </div>
        <span v-if="files.length > 1" class="nf-page">{{ pIdx + 1 }}/{{ files.length }}</span>
      </template>
      <div v-else class="nf-empty">
        <n-icon :size="20"><component :is="meta.icon" /></n-icon>
        <span>点击添加{{ meta.label }}</span>
        <em>{{ meta.desc }}</em>
      </div>
    </label>

    <!-- 底部标签列表：点击切换预览，悬停 X 删除 -->
    <div v-if="files.length" class="nf-chips">
      <button
        v-for="(f, i) in files" :key="i" type="button"
        class="nf-chip" :class="{ act: i === pIdx }"
        :title="f.name" @click="pIdx = i"
      >
        <span class="nf-chip-name">{{ (f.name || '文件').slice(0, 12) }}</span>
        <span class="nf-chip-x" title="移除" @click.stop="del(i)"><n-icon :size="9"><CloseOutline /></n-icon></span>
      </button>
    </div>
  </template>
</template>

<style scoped>
/* ---- 图像宫格 ---- */
.nf-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 5px;
}
.ng-cell {
  position: relative;
  aspect-ratio: 1 / 1;
  display: flex; align-items: center; justify-content: center;
  overflow: hidden;
  border-radius: 8px;
  background: var(--bg-deep);
  border: 1px solid var(--border-soft);
}
.ng-add {
  cursor: pointer;
  color: var(--text5);
  border-style: dashed;
  transition: border-color .15s, color .15s;
}
.ng-add:hover { border-color: color-mix(in srgb, var(--accent) 60%, var(--border)); color: var(--accent); }
.ng-img {
  width: 100%; height: 100%;
  object-fit: cover; display: block;
  background: var(--black);
}
.ng-del {
  position: absolute; top: 3px; right: 3px;
  width: 15px; height: 15px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 4px;
  background: color-mix(in srgb, var(--black) 55%, transparent);
  color: var(--text1);
  cursor: pointer; opacity: 0;
  transition: opacity .12s, background .12s;
}
.ng-cell:hover .ng-del { opacity: 1; }
.ng-del:hover { background: var(--danger-strong); }
.ng-ph { color: var(--text6); display: flex; }
.ng-more {
  display: flex; align-items: center; justify-content: center;
  aspect-ratio: 1 / 1;
  border-radius: 8px;
  background: var(--bg-deep);
  border: 1px solid var(--border-soft);
  font-size: 10px; color: var(--text5);
}

/* ---- 主预览 / 上传区（视频 / 音频 & 图像空态/单张） ---- */
.nf-preview {
  position: relative;
  display: flex; align-items: center; justify-content: center;
  min-height: 74px;
  overflow: hidden;
  border: 1px dashed var(--border);
  border-radius: 8px;
  background: var(--bg-deep);
  cursor: pointer;
  transition: border-color .15s, background .15s;
}
.nf-preview:hover, .nf-preview:focus-within {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
}
.nf-preview.empty { min-height: 86px; }
.nf-img { width: 100%; max-height: 150px; object-fit: contain; background: var(--black); display: block; }
.nf-tile {
  display: flex; align-items: center; gap: 8px;
  padding: 12px; color: var(--text5); font-size: 11px;
  max-width: 100%;
}
.nf-tile span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nf-page {
  position: absolute; right: 6px; bottom: 6px;
  font-size: 9.5px; color: var(--text1);
  background: color-mix(in srgb, var(--black) 60%, transparent);
  padding: 1px 6px; border-radius: 4px;
}
.nf-del-once {
  position: absolute; top: 6px; right: 6px;
  width: 18px; height: 18px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 5px;
  background: color-mix(in srgb, var(--black) 55%, transparent);
  color: var(--text1);
  cursor: pointer; opacity: 0;
  transition: opacity .12s, background .12s;
}
.nf-preview:hover .nf-del-once, .nf-preview:focus-within .nf-del-once { opacity: 1; }
.nf-del-once:hover { background: var(--danger-strong); }
.nf-empty {
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  padding: 10px; color: var(--text5);
}
.nf-empty .n-icon { opacity: .8; }
.nf-empty span { font-size: 11px; }
.nf-empty em { font-style: normal; font-size: 9.5px; color: var(--text6); }

/* ---- 标签列表（视频 / 音频） ---- */
.nf-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.nf-chip {
  display: inline-flex; align-items: center; gap: 4px;
  max-width: 100%;
  padding: 3px 5px 3px 8px;
  border-radius: 6px;
  border: 1px solid var(--border-soft);
  background: var(--bg-deep);
  color: var(--text4); font-size: 10px;
  cursor: pointer;
  transition: border-color .12s, color .12s;
}
.nf-chip:hover { border-color: color-mix(in srgb, var(--accent) 42%, var(--border-soft)); }
.nf-chip.act { border-color: color-mix(in srgb, var(--accent) 62%, var(--border-soft)); color: var(--accent); }
.nf-chip-name { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nf-chip-x { display: flex; color: var(--text6); border-radius: 3px; }
.nf-chip-x:hover { color: var(--danger); }
.nf-input { display: none; }
</style>
