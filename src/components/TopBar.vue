<script setup>
import { h, ref } from 'vue';
import { useRouter } from 'vue-router';
import { NButton, NIcon, NDropdown, NA } from 'naive-ui';
import { PersonCircleOutline, LogOutOutline } from '@vicons/ionicons5';
import { state, actions } from '../store.js';

const router = useRouter();
const show = ref(false);

const options = [
  { label: '退出登录', key: 'logout', icon: () => h(NIcon, null, { default: () => h(LogOutOutline) }) }
];

async function onSelect(key) {
  show.value = false;
  if (key === 'logout') {
    await actions.logout();
    router.push('/login');
  }
}
</script>

<template>
  <header class="topbar">
    <n-dropdown
      trigger="click"
      :options="options"
      :show="show"
      placement="bottom-end"
      @update:show="v => show = v"
      @select="onSelect"
    >
      <n-button quaternary size="small" round class="user-btn">
        <template #icon>
          <n-icon color="var(--text3)"><PersonCircleOutline /></n-icon>
        </template>
        {{ (state.user && (state.user.nickname || state.user.username)) || '未登录' }}
      </n-button>
    </n-dropdown>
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
.user-btn { font-size: 12px; color: var(--text3); }
</style>
