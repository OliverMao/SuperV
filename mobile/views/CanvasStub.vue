<template>
  <div class="m-canvas-stub">
    <n-icon :size="30" color="var(--text4)"><CropOutline /></n-icon>
    <p>画布工作流请使用电脑端访问</p>
    <n-button size="small" type="primary" round @click="$router.push('/')">返回对话</n-button>
  </div>
</template>

<script setup>
import { NButton, NIcon } from 'naive-ui';
import { CropOutline } from '@vicons/ionicons5';
</script>

<style scoped>
.m-canvas-stub {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 0 30px;
  color: var(--text4);
  background: var(--bg);
}
.m-canvas-stub p { font-size: 13px; color: var(--text4); }
</style>
