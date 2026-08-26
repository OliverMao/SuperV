<script setup>
import { ref, computed, watch, onBeforeUnmount } from 'vue';
import { NIcon } from 'naive-ui';
import {
  Play, Pause,
  VolumeMute, VolumeHigh,
  CloudUploadOutline,
  ExpandOutline, ContractOutline,
  VideocamOutline
} from '@vicons/ionicons5';

// 视频参考节点正文：参考图风格预览播放器（单视频）
//   · 主预览：可播放 / 暂停 / 拖动进度 / 静音切换 / 全屏
//   · 左上角：静音切换    右上角：「替换」=替换当前视频
//   · 底部：播放暂停 + 时间 + 进度条 + 时长 + 全屏
const props = defineProps({
  node: { type: Object, required: true }
});
const emit = defineEmits(['pick', 'remove']);

const ACCEPT = 'video/*';
const files = computed(() => props.node.data.files || []);
const cur = computed(() => files.value[0] || null);

const videoEl = ref(null);
const stageEl = ref(null);
const trackEl = ref(null);

const playing = ref(false);
const muted = ref(true);
const curTime = ref(0);
const duration = ref(0);
const scrubbing = ref(false);
const full = ref(false);

const onPick = (e) => { emit('pick', e.target.files); e.target.value = ''; };

// 「替换」：先移除旧视频，再上传新文件（始终只保留一个）
function onReplace(e) {
  const f = Array.from(e.target.files || []).find(x => (x.type || '').startsWith('video/'));
  e.target.value = '';
  if (!f) return;
  if (files.value.length) emit('remove', 0);
  emit('pick', [f]);
}

// ---- 播放 / 暂停 ----
function togglePlay() {
  const v = videoEl.value;
  if (!v) return;
  if (v.paused) { v.play().catch(() => {}); }
  else v.pause();
}
function onPlay()  { playing.value = true; }
function onPause() { playing.value = false; }
function onTime()  { curTime.value = videoEl.value ? videoEl.value.currentTime : 0; }
function onMeta()  { duration.value = videoEl.value && isFinite(videoEl.value.duration) ? videoEl.value.duration : 0; }
function onEnded() { playing.value = false; curTime.value = 0; }

// ---- 进度条（拖动 & 点击跳转） ----
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function seekTo(e) {
  const t = trackEl.value, v = videoEl.value;
  if (!t || !v || !(v.duration > 0)) return;
  const r = t.getBoundingClientRect();
  const ratio = clamp((e.clientX - r.left) / r.width, 0, 1);
  v.currentTime = ratio * v.duration;
  curTime.value = v.currentTime;
}
function onSeekDown(e) {
  if (!e.isPrimary) return;
  e.preventDefault();
  scrubbing.value = true;
  if (trackEl.value && trackEl.value.setPointerCapture) {
    try { trackEl.value.setPointerCapture(e.pointerId); } catch (_) {}
  }
  seekTo(e);
}
function onSeekMove(e) { if (scrubbing.value) seekTo(e); }
function onSeekUp() { scrubbing.value = false; }

// ---- 全屏 ----
function toggleFull() {
  const el = stageEl.value;
  if (!el) return;
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  } else if (el.requestFullscreen) {
    el.requestFullscreen().catch(() => {});
  }
}
function onFull() { full.value = !!document.fullscreenElement; }

// ---- 时间格式：9.4s / 32.5s ----
const fmt = t => (t >= 0 && isFinite(t) ? t.toFixed(1) : '0.0') + 's';

// 更换视频时重置播放器状态
watch(cur, () => { curTime.value = 0; duration.value = 0; playing.value = false; });

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', onFull);
});
if (typeof document !== 'undefined') {
  document.addEventListener('fullscreenchange', onFull);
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

  <!-- 有视频：预览播放器 -->
  <div v-else ref="stageEl" class="nv-stage">
    <video
      ref="videoEl"
      :key="cur.url"
      :src="cur.url"
      :muted="muted"
      playsinline
      preload="metadata"
      @loadedmetadata="onMeta"
      @loadeddata="onMeta"
      @timeupdate="onTime"
      @play="onPlay"
      @pause="onPause"
      @ended="onEnded"
    ></video>

    <!-- 左上角：静音切换 -->
    <button class="nv-corner nv-mute" :class="{ on: !muted }" title="静音 / 有声" @pointerdown.stop @click.stop="muted = !muted">
      <n-icon :size="13"><VolumeMute v-if="muted" /><VolumeHigh v-else /></n-icon>
    </button>

    <!-- 右上角：替换当前视频 -->
    <label class="nv-corner nv-replace" title="替换当前视频" @pointerdown.stop @click.stop>
      <input type="file" :accept="ACCEPT" class="nv-input" @change="onReplace" />
      <n-icon :size="12"><CloudUploadOutline /></n-icon>
      <span>替换</span>
    </label>

    <!-- 底部播放控制条 -->
    <div class="nv-bar" @pointerdown.stop>
      <button class="nv-play" title="播放 / 暂停" @click.stop="togglePlay">
        <n-icon :size="11"><Play v-if="!playing" /><Pause v-else /></n-icon>
      </button>
      <span class="nv-time">{{ fmt(curTime) }}</span>
      <div
        ref="trackEl"
        class="nv-track"
        title="拖动定位"
        @pointerdown="onSeekDown"
        @pointermove="onSeekMove"
        @pointerup="onSeekUp"
        @pointercancel="onSeekUp"
      >
        <i class="nv-track-fill" :style="{ width: (duration > 0 ? clamp(curTime / duration, 0, 1) * 100 : 0) + '%' }"></i>
        <i class="nv-thumb" :style="{ left: (duration > 0 ? clamp(curTime / duration, 0, 1) * 100 : 0) + '%' }"></i>
      </div>
      <span class="nv-time">{{ fmt(duration) }}</span>
      <button class="nv-full" title="全屏" @click.stop="toggleFull">
        <n-icon :size="11"><ExpandOutline v-if="!full" /><ContractOutline v-else /></n-icon>
      </button>
    </div>
  </div>
</template>

<style scoped>
/* ---- 预览舞台 ---- */
.nv-stage {
  position: relative;
  min-height: 108px;
  overflow: hidden;
  border: 1px solid var(--border-soft);
  border-radius: 8px;
  background: var(--bg-deep);
}
.nv-stage.empty {
  display: flex; align-items: center; justify-content: center;
  border: 1px dashed var(--border);
  cursor: pointer;
  transition: border-color .15s, background .15s;
}
.nv-stage.empty:hover, .nv-stage.empty:focus-within {
  border-color: var(--text3);
}
.nv-stage video {
  position: absolute;
  inset: 0;
  width: 100%; height: 100%;
  object-fit: contain;
  background: var(--black);
  display: block;
}
.nv-stage:fullscreen video { object-fit: contain; }
.nv-stage:fullscreen { background: var(--black); }

.nv-input { display: none; }
.nv-empty {
  display: flex; flex-direction: column; align-items: center; gap: 5px;
  padding: 10px; color: var(--text5);
}
.nv-empty .n-icon { opacity: .8; }
.nv-empty span { font-size: 11px; }
.nv-empty em { font-style: normal; font-size: 9.5px; color: var(--text6); }

/* ---- 悬浮角标 ---- */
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
}
.nv-corner:hover { background: color-mix(in srgb, var(--white) 12%, var(--black)); }
.nv-mute { top: 5px; left: 5px; width: 22px; height: 22px; justify-content: center; }
.nv-mute.on { color: var(--accent); }
.nv-replace { top: 5px; right: 5px; gap: 4px; height: 22px; padding: 0 7px; font-size: 10px; }
.nv-replace:hover { color: var(--text0); }

/* ---- 播放控制条 ---- */
.nv-bar {
  position: absolute; left: 0; right: 0; bottom: 0;
  display: flex; align-items: center; gap: 6px;
  padding: 4px 6px;
  background: linear-gradient(to top, color-mix(in srgb, var(--black) 78%, transparent), transparent);
}
.nv-play, .nv-full {
  flex: none;
  width: 20px; height: 20px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 50%;
  background: transparent;
  color: var(--text1);
  cursor: pointer;
  transition: color .12s;
}
.nv-play:hover, .nv-full:hover { color: var(--accent); }
.nv-time {
  flex: none; font-size: 9.5px; color: var(--text1);
  font-variant-numeric: tabular-nums;
}
.nv-track {
  position: relative; flex: 1; height: 14px;
  display: flex; align-items: center;
  cursor: pointer;
}
.nv-track::before {
  content: '';
  position: absolute; left: 0; right: 0;
  height: 3px; border-radius: 2px;
  background: color-mix(in srgb, var(--white) 22%, transparent);
}
.nv-track-fill {
  position: absolute; left: 0;
  height: 3px; border-radius: 2px;
  background: var(--text1);
}
.nv-thumb {
  position: absolute;
  top: 50%;
  width: 7px; height: 7px;
  border-radius: 50%;
  background: var(--white);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--black) 45%, transparent);
  transform: translate(-50%, -50%);
}
</style>
