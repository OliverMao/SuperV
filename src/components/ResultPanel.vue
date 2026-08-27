<script setup>
import { ref, watch } from 'vue';
import { NTag, NButton, NIcon } from 'naive-ui';
import { CloseOutline } from '@vicons/ionicons5';
import { state, actions } from '../store.js';
import VideoThumb from './VideoThumb.vue';
import XgVideo from './XgVideo.vue';

// 结果视频不再自动播放：默认以首帧预览图（image）呈现，点击后才真正加载播放器播放。
// 切换结果（新生成/选历史）时回到预览图状态，避免偷偷在后台拉流。
const playing = ref(false);
watch(() => state.resultVideoUrl, () => { playing.value = false; });
</script>

<template>
  <div class="result">
    <div v-if="state.generating && !state.resultVideoUrl" class="loading">
      <div class="loading-row">
        <span class="spinner"></span>正在生成视频，请耐心等待…
      </div>
      <div v-if="state.progressText" class="progress-text">{{ state.progressText }}</div>
    </div>

    <div v-if="state.resultVideoUrl" class="video-card">
      <!-- 预览态：首帧图（image），点击后播放 -->
      <button v-if="!playing" type="button" class="rp-poster" @click="playing = true" :title="'点击播放 ▶' + (state.currentMeta ? ' ' + state.currentMeta : '')">
        <VideoThumb :url="state.resultVideoUrl" class="rp-thumb" />
        <span class="rp-play">▶</span>
      </button>
      <XgVideo v-else :url="state.resultVideoUrl" autoplay />
    </div>
    <div v-if="state.currentMeta" class="video-meta">
      <n-tag size="small" round :bordered="false" type="info">{{ state.currentMeta }}</n-tag>
    </div>

    <template v-if="state.history.length">
      <div class="result-subhead">我的作品 <span class="sub-count">{{ state.history.length }}</span></div>
      <div class="history-grid">
        <div
          v-for="(item, i) in state.history"
          :key="item.url"
          class="history-card"
          :class="{ active: item.url === state.resultVideoUrl }"
          @click="actions.selectHistory(item)"
        >
          <VideoThumb :url="item.url" :poster="item.poster" />
          <div class="h-label">{{ item.label }}</div>
          <n-button quaternary circle size="tiny" class="h-del" @click.stop="actions.removeHistory(i)" title="删除">
            <n-icon :size="12"><CloseOutline /></n-icon>
          </n-button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.result { width: min(860px, 100%); }
.loading {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
  padding: 80px 0; font-size: 14px; color: var(--text4);
}
.loading-row { display: flex; align-items: center; gap: 10px; }
.progress-text { font-size: 13px; color: var(--text4); font-weight: 500; font-variant-numeric: tabular-nums; }
.video-card {
  position: relative;
  border-radius: 14px; overflow: hidden; background: var(--black);
  border: 1px solid var(--border-soft); box-shadow: 0 8px 30px color-mix(in srgb, var(--black) 50%, transparent);
}
.video-card :deep(.xgv) { width: 100%; display: block; aspect-ratio: 16 / 9; background: var(--black); }
/* 预览态：首帧图铺满 + 居中播放钮 */
.rp-poster {
  position: relative; display: block; width: 100%; aspect-ratio: 16 / 9;
  padding: 0; border: none; background: var(--black); cursor: pointer;
}
.rp-poster :deep(.vthumb) { width: 100%; height: 100%; object-fit: cover; }
.rp-play {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 56px; height: 56px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font-size: 22px; color: var(--white); pointer-events: none;
  background: color-mix(in srgb, var(--black) 55%, transparent);
  border: 2px solid color-mix(in srgb, var(--white) 60%, transparent);
  backdrop-filter: blur(2px);
}
.video-meta { margin-top: 10px; }
.result-subhead { margin-top: 22px; font-size: 14px; font-weight: 600; color: var(--text2); }
.sub-count { font-size: 12px; color: var(--text5); font-weight: 400; margin-left: 4px; }
.history-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
  gap: 12px; margin-top: 12px;
}
.history-card {
  position: relative; border-radius: 10px; overflow: hidden; background: var(--black);
  border: 2px solid transparent; cursor: pointer; transition: border-color .15s;
}
.history-card:hover { border-color: var(--border); }
.history-card.active { border-color: var(--accent); }
.history-card :deep(.vthumb) { aspect-ratio: 16 / 9; object-fit: cover; }
.history-card .h-label {
  position: absolute; left: 0; right: 0; bottom: 0;
  padding: 14px 6px 4px; font-size: 10px; color: var(--white);
  background: linear-gradient(transparent, color-mix(in srgb, var(--black) 75%, transparent));
}
.h-del { position: absolute; top: 4px; right: 4px; width: 22px; height: 22px; --n-color-hover: var(--danger-strong) !important; }
</style>
