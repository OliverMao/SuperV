<script setup>
import { ref, computed } from 'vue';
import { NIcon } from 'naive-ui';
import { CloudUploadOutline, VideocamOutline } from '@vicons/ionicons5';
import XgVideo from '../../../XgVideo.vue';

// 视频参考节点正文：参考视频预览（基于开源组件 xgplayer，自带播放/暂停/进度/音量/全屏/倍速控件）
//   · 右上角：「替换」= 替换当前视频（xgplayer 在 url 变化时自动重建加载新源）
const props = defineProps({
  node: { type: Object, required: true }
});
const emit = defineEmits(['pick', 'remove']);

const ACCEPT = 'video/*';
const files = computed(() => props.node.data.files || []);
const cur = computed(() => files.value[0] || null);

const onPick = (e) => { emit('pick', e.target.files); e.target.value = ''; };

// 「替换」：先移除旧视频，再上传新文件（始终只保留一个）
function onReplace(e) {
  const f = Array.from(e.target.files || []).find(x => (x.type || '').startsWith('video/'));
  e.target.value = '';
  if (!f) return;
  if (files.value.length) emit('remove', 0);
  emit('pick', [f]);
}
</script>

<template>
  <!-- 空态：整块为上传区 -->
  <label v-if="!cur" class="nv-stage empty">
    <input type="file" :accept="ACCEPT" multiple class="nv-input" @change="onPick" />
    <span class="nv-empty">
      <n-icon :size="20"><VideocamOutline /></n-icon>
      <span>点击添加视频</span>
      <em>参考视频片段</em>
    </span>
  </label>

  <!-- 有视频：xgplayer 预览播放器（左上角扁平静音钮，符合参考设计） -->
  <div v-else class="nv-stage">
    <XgVideo :url="cur.url" muted show-mute class="nv-xgv" />

    <!-- 右上角：替换当前视频 -->
    <label class="nv-corner nv-replace" title="替换当前视频" @pointerdown.stop @click.stop>
      <input type="file" :accept="ACCEPT" class="nv-input" @change="onReplace" />
      <n-icon :size="12"><CloudUploadOutline /></n-icon>
      <span>替换</span>
    </label>
  </div>
</template>

<style scoped>
/* ---- 预览舞台 ---- */
.nv-stage {
  position: relative;
  overflow: hidden;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--bg-deep);
}
.nv-stage.empty {
  display: flex; align-items: center; justify-content: center;
  min-height: 108px;
  border: 1px dashed var(--border);
  cursor: pointer;
  transition: border-color .15s, background .15s;
}
.nv-stage.empty:hover, .nv-stage.empty:focus-within {
  border-color: var(--text3);
}

.nv-input { display: none; }
.nv-empty {
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  padding: 10px; color: var(--text5);
}
.nv-empty .n-icon { opacity: .8; }
.nv-empty span { font-size: 11px; }
.nv-empty em { font-style: normal; font-size: 9.5px; color: var(--text6); }

/* ---- 悬浮角标：替换 ---- */
.nv-corner {
  position: absolute;
  display: flex; align-items: center;
  border: none;
  border-radius: 6px;
  background: color-mix(in srgb, var(--black) 52%, transparent);
  backdrop-filter: blur(4px);
  color: var(--text1);
  cursor: pointer;
  transition: background .12s, color .12s;
  z-index: 3;
}
.nv-corner:hover { background: color-mix(in srgb, var(--white) 12%, var(--black)); }
.nv-replace { top: 5px; right: 5px; gap: 4px; height: 22px; padding: 0 7px; font-size: 10px; }
.nv-replace:hover { color: var(--text0); }
</style>
