<script setup>
import { NButton, NIcon, NTooltip } from 'naive-ui';
import { HelpBuoyOutline } from '@vicons/ionicons5';
import { actions } from '../store.js';
</script>

<template>
  <n-tooltip placement="left" trigger="hover">
    <template #trigger>
      <n-button circle quaternary class="help-fab" @click="actions.toast('输入想法 → 选择模式/参数 → 点击 ↑ 生成')">
        <n-icon :size="18" color="var(--text4)"><HelpBuoyOutline /></n-icon>
      </n-button>
    </template>
    帮助
  </n-tooltip>
</template>

<style scoped>
.help-fab {
  position: fixed; right: 22px; bottom: 20px; z-index: 30;
  width: 38px; height: 38px;
  background: var(--surface-hover);
}
</style>
