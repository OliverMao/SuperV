<script setup>
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { NIcon } from 'naive-ui';
import { VolumeMute, VolumeHigh } from '@vicons/ionicons5';
import Player from 'xgplayer';
import 'xgplayer/dist/index.min.css';
import '../styles/xgplayer-modern.css';   // 扁平极简皮肤（无毛玻璃/无倍速，仅作用于本封装）

// 全局视频播放器（基于开源组件 xgplayer / 西瓜播放器，MIT，bytedance/xgplayer）。
// UI 遵循项目参考：全宽扁平底部条 [播放] [时间] [进度·亮蓝/灰·白圆滑块] [时长] [全屏]，
// 不启用毛玻璃 / 倍速 / 音量条；需要静音场景时用顶部左侧扁平静音钮（showMute）。
//
// 控制条显隐直接用 xgplayer 官方机制（PC 插件）：hover/移动自动弹出、
// 空闲 inactive(ms) 自动隐藏、移出 leavePlayerTime(ms) 收起——无需自造逻辑。
//
// props 说明：
//   url       视频地址（变化时重建实例以加载新源）
//   autoplay  挂载/换源后自动播放（内部处理浏览器自动播放限制）
//   muted     初始静音
//   showMute  是否显示左上角静音切换钮（参考视频节点等单视频预览）
//   controls  是否显示控件条（纯装饰预览时可关闭）
//   stretch   是否撑满父级剩余高度（AssetsView 详情弹窗左栏 flex 布局用）
//   fill      画面适配：contain（完整显示，默认）| cover（填满裁剪）| fill（拉伸）
const props = defineProps({
  url:        { type: String, default: '' },
  autoplay:   { type: Boolean, default: false },
  muted:      { type: Boolean, default: false },
  showMute:   { type: Boolean, default: false },
  controls:   { type: Boolean, default: true },
  stretch:    { type: Boolean, default: false },
  fill:       { type: String, default: 'contain' }   // contain | cover | fill
});
const emit = defineEmits(['ready', 'play', 'pause', 'ended']);

const rootEl = ref(null);
const isMuted = ref(props.muted);
let player = null;

function create() {
  if (player || !rootEl.value || !props.url) return;
  try {
    player = new Player({
      el: rootEl.value,
      url: props.url,
      autoplay: props.autoplay,
      autoplayMuted: props.autoplay && props.muted,
      loop: false,
      fluid: !props.stretch,                 // 非 stretch：宽 100%、高度自适应视频比例
      controls: props.controls,
      videoFillMode: props.fill,             // contain / cover / fill
      keyShortcut: false,
      cssFullscreen: true,
      // 官方控制条显隐：空闲 2.5s 自动隐藏 / 移出后 700ms 收起
      inactive: 2500,
      leavePlayerTime: 700,
      // 隐藏默认预设里的冗余按钮：旋转/投屏/截图/清晰度/画中画/CSS全屏/倍速/音量条
      // （项目参考设计仅保留：播放、时间、进度、全屏；静音交给左上角 showMute 钮）
      ignores: ['playNext', 'rotate', 'screenShot', 'definition', 'pip', 'cssFullscreen', 'playbackRate', 'volume']
    });
    if (props.muted) { try { player.muted = true; } catch (_) {} }
    syncMuted();
    player.on('play',  () => emit('play'));
    player.on('pause', () => emit('pause'));
    player.on('ended', () => emit('ended'));
    emit('ready', player);
  } catch (e) {
    player = null;
  }
}

function destroy() {
  if (player) { try { player.destroy(); } catch (_) {} player = null; }
}

function syncMuted() {
  isMuted.value = player ? player.muted : !!props.muted;
}
function toggleMute() {
  if (!player) return;
  player.muted = !player.muted;
  syncMuted();
}

watch(() => props.url, (nv, ov) => {
  if (nv === ov) return;
  destroy();
  if (nv) nextTick(create);
}, { flush: 'post' });

onMounted(create);
onBeforeUnmount(destroy);

defineExpose({
  play:     () => player && player.play(),
  pause:    () => player && player.pause(),
  seek:     t => { if (player && player.seek) player.seek(t); },
  setMuted: m => { if (player) { try { player.muted = !!m; } catch (_) {} } syncMuted(); },
  get instance() { return player; }
});
</script>

<template>
  <div ref="rootEl" class="xgv" :class="{ 'xgv-stretch': stretch }">
    <button
      v-if="showMute"
      type="button"
      class="xgv-mute"
      :class="{ on: !isMuted }"
      :title="isMuted ? '取消静音' : '静音'"
      @click.stop="toggleMute"
    >
      <n-icon :size="12"><VolumeMute v-if="isMuted" /><VolumeHigh v-else /></n-icon>
    </button>
  </div>
</template>

<style scoped>
.xgv { width: 100%; }
.xgv-stretch { flex: 1; min-width: 0; min-height: 0; width: 100%; height: 100%; }
.xgv-mute {
  position: absolute;
  top: 8px;
  left: 8px;
  z-index: 40;
  width: 26px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 7px;
  background: color-mix(in srgb, var(--black) 55%, transparent);
  color: var(--text1);
  cursor: pointer;
  transition: color .12s ease;
}
.xgv-mute:hover { color: var(--text0); }
.xgv-mute.on { color: var(--accent); }
</style>
