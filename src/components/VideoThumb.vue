<script setup>
import { ref, computed, watch } from 'vue';
import { posterUrl, localPosterUrl } from '../poster.js';

// 视频缩略图：只加载首帧预览图（jpg），不下载全量 mp4（带宽友好）。
// 候选顺序：显式 poster（OSS 直链）→ posterUrl 推导 → 本地预览端点兜底 → 静态占位图标（🎬）。
// 不回退 <video>，避免为缩略图拉起全量视频。
const props = defineProps({
  url:    { type: String, default: '' },
  poster: { type: String, default: '' }   // 后端随成片返回的 OSS 预览图直链（预签名，优先使用）
});
const candidates = computed(() => {
  const list = [props.poster, posterUrl(props.url), localPosterUrl(props.url)];
  return list.filter(Boolean).filter((x, i, a) => a.indexOf(x) === i);
});
const failedAll = ref(false);
const attempt = ref(0);   // 当前候选下标；<img> error 时切下一个，全部失败才落占位
const src = computed(() => (failedAll.value ? '' : (candidates.value[attempt.value] || '')));
function onErr() {
  if (attempt.value + 1 < candidates.value.length) attempt.value += 1;
  else failedAll.value = true;
}
watch(() => props.url, () => { failedAll.value = false; attempt.value = 0; });
watch(() => props.poster, () => { failedAll.value = false; attempt.value = 0; });
</script>

<template>
  <img
    v-if="src"
    :key="src"
    :src="src"
    class="vthumb"
    loading="lazy"
    decoding="async"
    alt=""
    @error="onErr"
  />
  <div v-else class="vthumb vthumb-ph" aria-hidden="true"><span>🎬</span></div>
</template>

<style scoped>
.vthumb {
  width: 100%; height: 100%;
  object-fit: cover;
  display: block;
  background: var(--black);
}
.vthumb-ph {
  display: flex; align-items: center; justify-content: center;
  color: var(--text5); background: var(--bg-deep);
}
.vthumb-ph span { font-size: 22px; opacity: .55; }
</style>
