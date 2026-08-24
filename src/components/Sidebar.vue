<script setup>
import { ref } from 'vue';
import {
  NButton, NIcon, NInput, NTooltip, NTag
} from 'naive-ui';
import {
  HomeOutline, SparklesOutline, CubeOutline, AppsOutline, TimeOutline,
  NotificationsOffOutline, EllipsisHorizontalOutline, SearchOutline,
  AddOutline, GridOutline, EllipseOutline, TrendingUpOutline,
  ShareSocialOutline, CreateOutline, HelpBuoyOutline, ChevronForwardOutline
} from '@vicons/ionicons5';
import { state, actions } from '../store.js';

const searchText = ref('');
const collapsed = ref(false); // 左侧第二列（面板）折叠

// 深色背景图标配色规范
const ICON = {
  nav: '#9aa0ab',        // 未激活导航（保证深底可读）
  navActive: '#38bdf8',  // 激活 / 强调
  sub: '#7d838f',        // 弱化小图标
  panel: '#8a909c'       // 面板次级
};

// 细图标列
const railTop = [
  { icon: SparklesOutline, label: '生成', fn: 'create' },
  { icon: CubeOutline, label: '资产', fn: 'goHistory' },
  { icon: AppsOutline, label: '应用', fn: 'discover' }
];
const railBottom = [
  { icon: TimeOutline, label: '时钟' },
  { icon: NotificationsOffOutline, label: '勿扰' },
  { icon: '30', label: '30天' },
  { icon: EllipsisHorizontalOutline, label: '更多' }
];
function railClick(item) {
  if (item.fn === 'create') { state.view = 'create'; actions.toast('创作'); }
  else if (item.fn === 'goHistory') actions.goHistory();
  else actions.toast(`「${item.label}」栏目暂未开放`);
}
</script>

<template>
  <div class="sidebar">
    <!-- 细图标列 -->
    <div class="icon-rail">
      <n-tooltip v-for="(it, i) in railTop" :key="i" placement="right" trigger="hover">
        <template #trigger>
          <n-button
            quaternary circle size="large"
            class="rail-btn"
            :class="{ active: i === 0 && state.view === 'create' }"
            @click="railClick(it)"
          >
            <n-icon v-if="it.icon !== 'O'" :size="19" :color="(i === 0 && state.view === 'create') ? ICON.navActive : ICON.nav">
              <component :is="it.icon" />
            </n-icon>
            <span v-else class="rail-text" :style="{ color: (i === 0 && state.view === 'create') ? ICON.navActive : ICON.nav }">O</span>
          </n-button>
        </template>
        {{ it.label }}
      </n-tooltip>

      <div class="rail-spacer"></div>

      <n-tooltip v-for="(it, i) in railBottom" :key="'b' + i" placement="right" trigger="hover">
        <template #trigger>
          <n-button quaternary circle size="small" class="rail-btn small" @click="actions.toast(`「${it.label}」暂未开放`)">
            <n-icon v-if="it.icon !== '30'" :size="17" :color="ICON.sub"><component :is="it.icon" /></n-icon>
            <span v-else class="rail-text" :style="{ color: ICON.sub }">30</span>
          </n-button>
        </template>
        {{ it.label }}
      </n-tooltip>
    </div>

    <!-- 宽面板 -->
    <div class="side-panel" :class="{ collapsed }">
      <div class="panel-title">
        <n-icon :size="16" :color="ICON.navActive"><SparklesOutline /></n-icon>
        <span>开始创作</span>
        <span class="pt-fold" title="折叠面板" @click="collapsed = true">‹</span>
      </div>

      <n-input
        v-model:value="searchText" placeholder="搜索"
        size="small" :bordered="true"
        @focus="actions.toast('搜索暂未开放')"
      >
        <template #prefix><n-icon :size="14" :color="ICON.panel"><SearchOutline /></n-icon></template>
      </n-input>

      <n-button size="small" class="new-chat" dashed block @click="actions.newChat()">
        <template #icon><n-icon :color="ICON.navActive"><AddOutline /></n-icon></template>
        新对话
      </n-button>

      <div class="proj-list">
        <div class="proj-item active" @click="actions.newChat()">
          <n-icon :size="14" :color="ICON.navActive"><EllipseOutline /></n-icon>
          <span>未命名项目</span>
          <n-tag size="tiny" round :bordered="false" type="info" class="proj-tag">当前</n-tag>
        </div>
      </div>

      <div class="panel-bottom">
        <div class="pb-row" @click="actions.toast('4.0 升级说明')"><n-icon :size="14" :color="ICON.panel"><TrendingUpOutline /></n-icon><span>4.0 升级</span></div>
        <div class="pb-row" @click="actions.toast('分享')"><n-icon :size="14" :color="ICON.panel"><ShareSocialOutline /></n-icon><span>分享</span></div>
        <div class="pb-row" @click="actions.toast('反馈')"><n-icon :size="14" :color="ICON.panel"><CreateOutline /></n-icon><span>反馈</span></div>
        <div class="pb-row" @click="actions.toast('帮助：输入想法 → 选择模式/参数 → 点击 ↑ 生成')"><n-icon :size="14" :color="ICON.panel"><HelpBuoyOutline /></n-icon><span>帮助</span></div>
      </div>
    </div>

    <!-- 折叠后展开按钮 -->
    <div v-if="collapsed" class="panel-expand" title="展开面板" @click="collapsed = false">
      <n-icon :size="14" :color="ICON.nav"><ChevronForwardOutline /></n-icon>
    </div>
  </div>
</template>

<style scoped>
.sidebar { position: relative; display: flex; height: 100vh; flex: 0 0 auto; background: #0a0b0e; }

/* 细图标列 */
.icon-rail {
  width: 54px; flex: 0 0 54px;
  display: flex; flex-direction: column; align-items: center;
  padding: 12px 0 8px;
  border-right: 1px solid #181a20;
  gap: 2px;
}
.rail-btn { --n-color-hover: #171a21 !important; }
.rail-btn.active { background: rgba(56,189,248,.14); }
.rail-btn.small { width: 34px; height: 34px; }
.rail-text { font-size: 12px; font-weight: 700; }
.rail-spacer { flex: 1; }

/* 宽面板 */
.side-panel {
  width: 212px; flex: 0 0 212px;
  display: flex; flex-direction: column;
  padding: 16px 12px 12px;
  overflow-y: auto;
  transition: width .2s ease, flex-basis .2s ease, padding .2s ease, opacity .2s ease;
  white-space: nowrap;
}
.side-panel.collapsed {
  width: 0; flex-basis: 0;
  padding-left: 0; padding-right: 0;
  overflow: hidden;
  opacity: 0;
}
.panel-expand {
  position: absolute; top: 15px; left: 62px; z-index: 5;
  width: 26px; height: 26px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 8px; cursor: pointer;
  background: #171a21; border: 1px solid #22252d;
  transition: background .15s, border-color .15s;
}
.panel-expand:hover { background: #22252d; border-color: #38bdf8; }
.panel-title {
  display: flex; align-items: center; gap: 8px;
  font-size: 14px; font-weight: 700; color: #f2f3f5;
  padding: 2px 4px 14px;
}
.pt-fold { margin-left: auto; color: #7d838f; cursor: pointer; font-size: 16px; }
.pt-fold:hover { color: #38bdf8; }

.new-chat { margin: 10px 0; }
.proj-list { display: flex; flex-direction: column; gap: 2px; }
.proj-item {
  display: flex; align-items: center; gap: 8px;
  padding: 8px 10px; border-radius: 8px;
  font-size: 12px; color: #9aa0ab; cursor: pointer;
  transition: background .15s, color .15s;
}
.proj-item:hover { background: #171a21; color: #e6e8ec; }
.proj-item.active { background: #1a1d26; color: #f2f3f5; }
.proj-tag { margin-left: auto; }

.panel-bottom {
  margin-top: auto; padding-top: 10px;
  border-top: 1px solid #181a20;
  display: flex; flex-direction: column; gap: 2px;
}
.pb-row {
  display: flex; align-items: center; gap: 9px;
  padding: 7px 10px; border-radius: 8px;
  font-size: 12px; color: #8a909c; cursor: pointer;
  transition: background .15s, color .15s;
}
.pb-row:hover { background: #171a21; color: #dfe2e8; }

@media (max-width: 720px) { .side-panel { display: none; } }
</style>
