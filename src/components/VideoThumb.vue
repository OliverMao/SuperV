<script setup>
import { ref, computed, watch } from 'vue';
import { posterUrl } from '../poster.js';

// 视频缩略图：优先加载后端首帧预览图（jpg），不下载全量 mp4。
// 预览图不存在 / 加载失败时退回静态占位图标（🎬），而不是回退 <video>（避免重新拉起全量视频带宽）。
const props = defineProps({
  url: { type: String, default: '' }
});
const poster = computed(() => posterUrl(props.url));
const posterFailed = ref(false);
watch(() => props.url, () => { posterFailed.value = false; });
</script>

<template>
  <img
    v-if="poster && !posterFailed"
    :src="poster"
    class="vthumb"
    loading="lazy"
    decoding="async"
    alt=""
    @error="posterFailed = true"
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
