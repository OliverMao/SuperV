<script setup>
import { h } from 'vue';
import { NButton, NIcon } from 'naive-ui';
import { PersonOutline } from '@vicons/ionicons5';
import { actions } from '../store.js';

const renderIcon = (Icon) => () => h(NIcon, null, { default: () => h(Icon) });
</script>

<template>
  <header class="topbar">
    <n-button quaternary size="small" round @click="actions.toast('本地模式运行，无需登录')">
      <template #icon><n-icon color="#a6abb6"><PersonOutline /></n-icon></template>
      登录
    </n-button>
  </header>
</template>

<style scoped>
.topbar {
  position: sticky; top: 0; z-index: 20;
  display: flex; justify-content: flex-end;
  padding: 12px 20px 0;
  pointer-events: none;
}
.topbar :deep(.n-button) { pointer-events: auto; }
</style>
