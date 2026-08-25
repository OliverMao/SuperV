<script setup>
defineProps({ label: String });
</script>

<template>
  <div class="ib-field">
    <label v-if="label">{{ label }}</label>
    <slot />
  </div>
</template>

<style scoped>
.ib-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ib-field label { font-size: 10px; color: var(--text5); }
/* 面板内下拉框 / 输入框：缩小字号、更紧凑精致 */
.ib-field :deep(.n-select) { --n-font-size: 12px; }
.ib-field :deep(.n-select .n-base-selection) { font-size: 12px; }
.ib-field :deep(.n-select .n-base-selection-label),
.ib-field :deep(.n-select .n-base-selection-placeholder),
.ib-field :deep(.n-select .n-base-selection-input) { font-size: 12px; }
.ib-field :deep(.n-input-number) { --n-font-size: 12px; }
.ib-field :deep(.n-input-number .n-input) { font-size: 12px; }
</style>
