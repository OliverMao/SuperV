<script setup>
import { NIcon, NInput } from 'naive-ui';
import { ChatboxEllipsesOutline } from '@vicons/ionicons5';

// 文本节点正文：图标内嵌于输入框左上角（不再独占一列），下方紧凑显示字数
defineProps({ node: { type: Object, required: true } });
</script>

<template>
  <div class="nn-prompt">
    <n-icon :size="13" class="np-ic"><ChatboxEllipsesOutline /></n-icon>
    <n-input
      v-model:value="node.data.text"
      type="textarea" :autosize="{ minRows: 3, maxRows: 6 }"
      placeholder="描述要生成的视频内容…"
      class="nn-textarea"
    />
  </div>
  <div class="nn-count">{{ (node.data.text || '').length }} 字</div>
</template>

<style scoped>
.nn-prompt {
  position: relative;
  border-radius: 8px;
  background: var(--bg-deep);
  border: 1px solid var(--border-soft);
  transition: border-color .15s;
}
.nn-prompt:focus-within { border-color: color-mix(in srgb, var(--accent) 55%, var(--border-soft)); }
.np-ic {
  position: absolute; top: 10px; left: 11px; z-index: 1;
  color: var(--text5); pointer-events: none;
}
.nn-textarea :deep(.n-input) {
  border: none; box-shadow: none;
  background: transparent;
  height: 100%;
}
.nn-textarea :deep(.n-input-wrapper) { padding: 1px 10px 1px 32px; }
.nn-textarea :deep(textarea) { font-size: 12px; line-height: 1.6; background: transparent; }
.nn-count { font-size: 10.5px; color: var(--text5); text-align: right; }
</style>
