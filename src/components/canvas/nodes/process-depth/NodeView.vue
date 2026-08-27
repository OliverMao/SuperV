<script setup>
import { computed } from 'vue';
import { NIcon } from 'naive-ui';
import { ScanOutline, CloseCircleOutline, FlashOutline, RepeatOutline, AlertCircleOutline } from '@vicons/ionicons5';
import XgVideo from '../../../XgVideo.vue';

// 深度视频节点正文：预处理按钮 + 运行状态 + 结果预览（数据与右侧属性面板共享 node.data）
// 「预处理」：提前运行深度处理并缓存结果（输出 = 灰度深度视频），之后「运行工作流」直接复用 → 提升整体速度；
//            处理完成后按「视频参考」组件的样式用 xgplayer 查看视频。
// 按钮是否禁用以真实在途标记 busy（由画布 depthBusy 维护）为准；节点自带的 running 状态若为陈旧值
// （上次运行被中断/刷新遗留），会降级为「上次中断」提示而非卡死，保证永远可以重新预处理。
const props = defineProps({
  node: { type: Object, required: true },
  busy: { type: Boolean, default: false }   // 画布维护的「真正在途」标记
});
const emit = defineEmits(['preprocess']);

const d = computed(() => props.node.data || {});
const raw = computed(() => d.value.status || '');
const done = computed(() => raw.value === 'done' && !!d.value.resultUrl);
const error = computed(() => raw.value === 'error');
const running = computed(() => raw.value === 'running' || raw.value === 'queued');
const stale = computed(() => running.value && !props.busy && !done.value && !error.value);

function onPreprocess() { emit('preprocess', props.node); }
</script>

<template>
  <div class="nd-body">
    <!-- 预处理按钮：提前跑深度处理并缓存结果，之后「运行工作流」直接复用 -->
    <button
      class="nd-pre"
      :class="{ busy }"
      :disabled="busy"
      :title="'提前运行深度视频处理并缓存结果，之后「运行工作流」将直接复用，无需重复等待'"
      @pointerdown.stop
      @click.stop="onPreprocess"
    >
      <n-icon v-if="!busy" :size="13"><RepeatOutline v-if="done" /><FlashOutline v-else /></n-icon>
      <span v-else class="nd-spin"></span>
      <span>{{ busy ? '预处理中…' : (done ? '重新预处理' : '预处理') }}</span>
    </button>

    <!-- 状态行 -->
    <div v-if="busy && running" class="nd-status nd-run">
      <span>{{ node.data.message || '深度处理中…' }}（{{ node.data.progress || 0 }}%）</span>
    </div>
    <div v-else-if="stale" class="nd-status nd-warn">
      <n-icon :size="14"><AlertCircleOutline /></n-icon>
      <span>上次处理未完成（已中断），点上方按钮重新预处理</span>
    </div>
    <div v-else-if="error" class="nd-status nd-err">
      <n-icon :size="14"><CloseCircleOutline /></n-icon>
      <span class="nd-err-msg">{{ node.data.message || '处理失败，请检查参考视频与上游服务' }}</span>
    </div>
    <div v-else-if="done" class="nd-status nd-ok">
      <n-icon :size="14"><ScanOutline /></n-icon>
      <span v-if="node.data.meta && node.data.meta.includes('快速模式')">快速模式 · 已登记参考</span>
      <span v-else>处理完成 · 灰度深度视频</span>
    </div>
    <div v-else class="nd-status nd-idle">
      <n-icon :size="14"><ScanOutline /></n-icon>
      <span>为它连接「视频参考」后可直接预处理</span>
    </div>

    <!-- 结果预览：完成后显示输出视频（与「视频参考」组件一致的 xgplayer 播放器，带播放/进度/静音等控件） -->
    <div v-if="done" class="nd-preview">
      <XgVideo :url="node.data.resultUrl" muted show-mute class="nd-xgv" />
    </div>
  </div>
</template>

<style scoped>
.nd-body { display: flex; flex-direction: column; gap: 7px; padding: 2px 2px 0; }

/* ---- 预处理按钮 ---- */
.nd-pre {
  display: flex; align-items: center; justify-content: center; gap: 6px;
  height: 26px; padding: 0 10px; width: 100%;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
  border-radius: 7px;
  background: color-mix(in srgb, var(--accent) 12%, var(--surface-hover));
  color: var(--accent);
  font-size: 11px; cursor: pointer;
  transition: background .12s, border-color .12s, color .12s;
}
.nd-pre:hover:not(:disabled) {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 20%, var(--surface-hover));
}
.nd-pre:disabled { cursor: default; opacity: .8; }
.nd-pre.busy { border-color: transparent; }

/* ---- 状态行 ---- */
.nd-status {
  display: flex; align-items: flex-start; gap: 6px;
  font-size: 11px; line-height: 1.5; padding: 6px 8px; border-radius: 7px;
}
.nd-idle { color: var(--text5); background: var(--surface-hover); }
.nd-run { color: var(--accent); background: color-mix(in srgb, var(--accent) 10%, var(--surface-hover)); }
.nd-warn { color: var(--warning); background: color-mix(in srgb, var(--warning) 10%, var(--surface-hover)); }
.nd-err { color: var(--danger); background: color-mix(in srgb, var(--danger) 10%, var(--surface-hover)); }
.nd-ok { color: var(--success); background: color-mix(in srgb, var(--success) 10%, var(--surface-hover)); }
.nd-err-msg {
  min-width: 0;
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical;
  overflow: hidden; word-break: break-all;
}
.nd-spin {
  width: 10px; height: 10px; flex: none;
  border: 2px solid color-mix(in srgb, var(--accent) 35%, transparent);
  border-top-color: var(--accent);
  border-radius: 50%; animation: nd-rot .7s linear infinite;
}
@keyframes nd-rot { to { transform: rotate(360deg); } }

/* ---- 结果预览（xgplayer，与「视频参考」组件一致）---- */
.nd-preview { position: relative; border-radius: 8px; overflow: hidden; background: var(--bg-deep); border: 1px solid var(--border-soft); }
.nd-xgv { width: 100%; }
</style>
