<script setup>
import { ref, computed, nextTick } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import {
  NButton, NIcon, NInput, NTooltip, NTag
} from 'naive-ui';
import {
  HomeOutline, SparklesOutline, CubeOutline, AppsOutline, WalletOutline,
  AddOutline, GridOutline, EllipseOutline, TrendingUpOutline,
  ShareSocialOutline, CreateOutline, HelpBuoyOutline, ChevronForwardOutline,
  PencilOutline, TrashOutline
} from '@vicons/ionicons5';
import { state, actions } from '../store.js';

const collapsed = ref(false); // 左侧第二列（面板）折叠
const editingId = ref(null);  // 正在重命名的对话 id
const editText = ref('');
const editInputEl = ref(null);

const router = useRouter();
const route = useRoute();

// 深色背景图标配色规范（色彩统一走 theme.js 令牌：var(--token)）
const ICON = {
  nav: 'var(--text4)',        // 未激活导航（保证深底可读）
  navActive: 'var(--accent)', // 激活 / 强调
  sub: 'var(--text4)',        // 弱化小图标
  panel: 'var(--text4)'       // 面板次级
};

// 细图标列（fn 对应路由跳转；无 fn 为占位/未开放）
const railTop = [
  { icon: SparklesOutline, label: '生成', fn: 'create' },
  { icon: CubeOutline, label: '资产', fn: 'assets' },
  { icon: AppsOutline, label: '画布', fn: 'canvas' }
];
// 当前激活导航：由路由器路径决定（#/ → 生成；#/assets → 资产；#/canvas → 画布）
const activeNav = computed(() => {
  if (route.path.startsWith('/assets')) return 'assets';
  if (route.path.startsWith('/canvas')) return 'canvas';
  return 'create';
});
function isNavActive(fn) { return fn === activeNav.value; }
// 「开始创作」宽面板只在对话（创作）页显示；资产/画布页仅保留细图标栏
const isAssets = computed(() => route.path.startsWith('/assets') || route.path.startsWith('/canvas'));
function railClick(item) {
  if (item.fn === 'create') { router.push('/'); }
  else if (item.fn === 'assets') { router.push('/assets'); }
  else if (item.fn === 'canvas') { router.push('/canvas'); }
  else actions.toast(`「${item.label}」栏目暂未开放`);
}

// ---- 历史对话列表 ----
const filteredConvs = computed(() => state.conversations);
function convCount(c) {
  return {
    turns: Number(c.turnCount) || (Array.isArray(c.turns) ? c.turns.length : 0),
    results: Number(c.resultCount) || (Array.isArray(c.results) ? c.results.length : 0)
  };
}
function timeAgo(ts) {
  if (!ts) return '';
  const d = Date.now() - ts;
  const m = Math.floor(d / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return m + ' 分钟前';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小时前';
  const day = Math.floor(h / 24);
  if (day < 30) return day + ' 天前';
  return new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}
function openConv(id) { actions.openConversation(id); }
function startEdit(c) {
  editingId.value = c.id;
  editText.value = c.title;
  nextTick(() => { if (editInputEl.value) { editInputEl.value.focus(); } });
}
function commitEdit(c) {
  if (editingId.value !== c.id) return;
  editingId.value = null;
  actions.renameConversation(c.id, editText.value);
}
function removeConv(c) {
  if (window.confirm(`删除对话「${c.title || '未命名'}」？该操作不可恢复。`)) {
    actions.deleteConversation(c.id);
  }
}
function clearAll() {
  if (window.confirm('确定清空全部历史对话？')) actions.clearConversations();
}
</script>

<template>
  <div class="sidebar">
    <!-- 细图标列 -->
    <div class="icon-rail">
      <!-- Logo 区：星形品牌图标（内联 SVG，三色渐变由主题令牌驱动，随换肤自动配对） -->
      <div class="rail-logo" title="棱镜 AI" @click="router.push('/')">
        <svg viewBox="0 0 100 100" class="rail-logo-svg" aria-hidden="true">
          <defs>
            <linearGradient id="lg-sparkle" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" class="lgc-0" />
              <stop offset="50%" class="lgc-1" />
              <stop offset="100%" class="lgc-2" />
            </linearGradient>
            <!-- 主题发光：stdDeviation=12 对应 CSS 24px 模糊；x/y/width/height 防裁剪 -->
            <filter id="lg-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feDropShadow dx="0" dy="0" stdDeviation="12" class="lgc-glow" />
            </filter>
          </defs>
          <!-- 星形：主题三色渐变（高光=accentFrom 提亮，主色=accentFrom，亮端=accentTo），外发光同主题色 -->
          <polygon
            points="50,0 63,37 100,50 63,63 50,100 37,63 0,50 37,37"
            fill="url(#lg-sparkle)"
            filter="url(#lg-glow)"
            class="rail-logo-star"
          />
        </svg>
      </div>
      <div class="rail-logo-gap"></div>

      <n-tooltip v-for="(it, i) in railTop" :key="i" placement="right" trigger="hover">
        <template #trigger>
          <n-button
            quaternary circle size="large"
            class="rail-btn"
            :class="{ active: isNavActive(it.fn) }"
            @click="railClick(it)"
          >
            <n-icon v-if="it.icon !== 'O'" :size="19" :color="isNavActive(it.fn) ? ICON.navActive : ICON.nav">
              <component :is="it.icon" />
            </n-icon>
            <span v-else class="rail-text" :style="{ color: isNavActive(it.fn) ? ICON.navActive : ICON.nav }">O</span>
          </n-button>
        </template>
        {{ it.label }}
      </n-tooltip>

      <div class="rail-spacer"></div>

      <!-- 账户点数：钱包图标 + 点数（当前为占位值，接入后端后由接口刷新） -->
      <n-tooltip placement="right" trigger="hover">
        <template #trigger>
          <div class="rail-points" title="账户点数">
            <n-icon :size="15" color="var(--accent)"><WalletOutline /></n-icon>
            <span class="points-num" :style="{ color: ICON.sub }">{{ state.points }}</span>
          </div>
        </template>
        账户点数
      </n-tooltip>
    </div>

    <!-- 宽面板（仅对话/创作页显示：新对话 + 历史记录） -->
    <div v-if="!isAssets" class="side-panel" :class="{ collapsed }">
      <div class="panel-title">
        <span>开始创作</span>
        <span class="pt-fold" title="折叠面板" @click="collapsed = true">‹</span>
      </div>

      <n-button size="small" class="new-chat" block @click="actions.newChat()">
        <template #icon><n-icon><AddOutline /></n-icon></template>
        新对话
      </n-button>

      <!-- 历史对话列表（点击复原） -->
      <div class="history-head">
        <span class="hh-title">历史记录</span>
        <span v-if="state.conversations.length" class="hh-clear" @click="clearAll" title="清空全部">清空</span>
      </div>
      <div class="conv-list">
        <div v-if="!filteredConvs.length" class="conv-empty">暂无历史对话，点击「新对话」开始</div>
        <div
          v-for="c in filteredConvs"
          :key="c.id"
          class="conv-item"
          :class="{ active: c.id === state.convId, editing: editingId === c.id }"
          @click="editingId === c.id ? null : openConv(c.id)"
        >
          <div class="conv-main">
            <template v-if="editingId === c.id">
              <n-input
                ref="editInputEl" v-model:value="editText" size="tiny"
                class="conv-edit" @click.stop
                @keydown.enter.prevent="commitEdit(c)" @keydown.esc.prevent="editingId = null"
                @blur="commitEdit(c)"
              />
            </template>
            <template v-else>
              <div class="conv-title" :title="c.title">{{ c.title }}</div>
              <div class="conv-sub">{{ timeAgo(c.updatedAt) }} · {{ convCount(c).results }} 作品{{ convCount(c).turns ? ' · ' + convCount(c).turns + ' 条对话' : '' }}</div>
            </template>
          </div>
          <div class="conv-actions" @click.stop>
            <span class="ca-btn" title="重命名" @click="startEdit(c)"><n-icon :size="12"><PencilOutline /></n-icon></span>
            <span class="ca-btn del" title="删除" @click="removeConv(c)"><n-icon :size="12"><TrashOutline /></n-icon></span>
          </div>
        </div>
      </div>

      <div class="panel-bottom">
        <div class="pb-row" @click="actions.toast('4.0 升级说明')"><n-icon :size="14" :color="ICON.panel"><TrendingUpOutline /></n-icon><span>4.0 升级</span></div>
        <div class="pb-row" @click="actions.toast('分享')"><n-icon :size="14" :color="ICON.panel"><ShareSocialOutline /></n-icon><span>分享</span></div>
        <div class="pb-row" @click="actions.toast('反馈')"><n-icon :size="14" :color="ICON.panel"><CreateOutline /></n-icon><span>反馈</span></div>
        <div class="pb-row" @click="actions.toast('帮助：输入想法 → 选择模式/参数 → 点击 ↑ 生成；点击左侧对话可复原历史')"><n-icon :size="14" :color="ICON.panel"><HelpBuoyOutline /></n-icon><span>帮助</span></div>
      </div>
    </div>

    <!-- 折叠后展开按钮（仅对话/创作页） -->
    <div v-if="!isAssets && collapsed" class="panel-expand" title="展开面板" @click="collapsed = false">
      <n-icon :size="14" :color="ICON.nav"><ChevronForwardOutline /></n-icon>
    </div>
  </div>
</template>

<style scoped>
.sidebar { position: relative; display: flex; height: 100vh; flex: 0 0 auto; background: var(--bg); }

/* 细图标列 */
.icon-rail {
  width: 54px; flex: 0 0 54px;
  display: flex; flex-direction: column; align-items: center;
  padding: 12px 0 8px;
  border-right: 1px solid var(--border-divider);
  gap: 2px;
}
/* Logo 区：品牌星形图标（内联 SVG，三色渐变由主题令牌驱动） */
.rail-logo {
  width: 38px; height: 38px;
  display: flex; align-items: center; justify-content: center;
  margin-bottom: 4px;
  cursor: pointer;
}
.rail-logo-svg {
  width: 30px; height: 30px;
  display: block;
  filter: drop-shadow(0 2px 6px color-mix(in srgb, var(--black) 40%, transparent));
  transition: transform .18s ease, filter .18s ease;
}
/* 星形三色渐变：高光=accentFrom 白色提亮，主色=accentFrom，亮端=accentTo */
.lgc-0 { stop-color: color-mix(in srgb, var(--accent-from) 42%, var(--white)); }
.lgc-1 { stop-color: var(--accent-from); }
.lgc-2 { stop-color: var(--accent-to); }
/* 星形外发光：颜色随主题（SVG feDropShadow 的 flood-color，用 CSS 覆盖） */
.lgc-glow { flood-color: var(--accent-from); }
.rail-logo:hover .rail-logo-svg {
  transform: scale(1.08) rotate(8deg);
  filter: drop-shadow(0 3px 10px color-mix(in srgb, var(--accent) 55%, transparent));
}
.rail-logo-gap { height: 10px; flex: none; }
.rail-btn { --n-color-hover: var(--surface-hover) !important; }
.rail-btn.active { background: color-mix(in srgb, var(--accent) 14%, transparent); }
.rail-btn.small { width: 34px; height: 34px; }
.rail-text { font-size: 12px; font-weight: 700; }
.rail-spacer { flex: 1; }
/* 账户点数（左下角）：钱包图标 + 点数 */
.rail-points {
  display: flex; flex-direction: column; align-items: center;
  gap: 2px; padding: 2px 0; user-select: none;
}
.points-num {
  font-size: 9px; font-weight: 700; line-height: 1;
  max-width: 42px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* 宽面板 */
.side-panel {
  width: 212px; flex: 0 0 212px;
  display: flex; flex-direction: column;
  padding: 16px 12px 12px;
  overflow: hidden;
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
  background: var(--surface-hover); border: 1px solid var(--border-soft);
  transition: background .15s, border-color .15s;
}
.panel-expand:hover { background: var(--border-soft); border-color: var(--accent); }
.panel-title {
  display: flex; align-items: center; gap: 8px;
  font-size: 14px; font-weight: 700; color: var(--text1);
  padding: 2px 4px 14px;
}
.pt-fold { margin-left: auto; color: var(--text4); cursor: pointer; font-size: 16px; }
.pt-fold:hover { color: var(--accent); }

/* 新对话：淡蓝填充 + 亮边框，清晰可识别且不笨重 */
.new-chat {
  margin: 2px 0 12px;
  height: 32px;
  font-weight: 600;
  border-radius: 999px;
  transition: background .18s, border-color .18s;
  --n-color: color-mix(in srgb, var(--accent) 10%, transparent);
  --n-color-hover: color-mix(in srgb, var(--accent) 18%, transparent);
  --n-color-pressed: color-mix(in srgb, var(--accent) 26%, transparent);
  --n-border: 1px solid var(--accent-border);
  --n-border-hover: 1px solid var(--accent);
  --n-border-pressed: 1px solid var(--accent);
  --n-text-color: var(--text2);
  --n-text-color-hover: var(--white);
  --n-text-color-pressed: var(--white);
  --n-icon-size: 14px;
}

/* 历史对话 */
.history-head {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 4px 8px;
  margin-bottom: 2px;
  border-top: 1px solid var(--border-divider);
  font-size: 12px; font-weight: 600; color: var(--text4);
}
.hh-clear { margin-left: auto; font-size: 11px; font-weight: 400; color: var(--text5); cursor: pointer; }
.hh-clear:hover { color: var(--danger); }
.conv-list {
  flex: 1 1 auto; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 2px;
  padding-right: 2px;
  scrollbar-width: thin; scrollbar-color: var(--scrollbar) transparent;
}
.conv-list::-webkit-scrollbar { width: 5px; }
.conv-list::-webkit-scrollbar-thumb { background: var(--scrollbar); border-radius: 3px; }
.conv-empty { padding: 18px 8px; font-size: 11px; color: var(--text6); text-align: center; }
.conv-item {
  display: flex; align-items: center; gap: 4px;
  padding: 8px 8px; border-radius: 8px;
  cursor: pointer;
  transition: background .15s;
}
.conv-item:hover { background: var(--surface-hover); }
/* 选中：纯背景高亮 + 白色标题，不用左侧色带 */
.conv-item.active { background: var(--surface-active); }
.conv-main { flex: 1 1 auto; min-width: 0; }
.conv-title {
  font-size: 12px; color: var(--text2); line-height: 1.35;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.conv-item.active .conv-title { color: var(--text1); }
.conv-sub { font-size: 10px; color: var(--text5); margin-top: 2px; }
.conv-edit { --n-height: 26px !important; }
.conv-actions {
  flex: 0 0 auto; display: flex; gap: 2px; opacity: 0;
  transition: opacity .12s;
}
.conv-item:hover .conv-actions { opacity: 1; }
.ca-btn {
  width: 20px; height: 20px; display: flex; align-items: center; justify-content: center;
  border-radius: 5px; color: var(--text5); cursor: pointer;
}
.ca-btn:hover { background: var(--border-soft); color: var(--text2); }
.ca-btn.del:hover { background: var(--danger-bg); color: var(--danger); }

.panel-bottom {
  margin-top: auto; padding-top: 10px;
  border-top: 1px solid var(--border-divider);
  display: flex; flex-direction: column; gap: 2px;
}
.pb-row {
  display: flex; align-items: center; gap: 9px;
  padding: 7px 10px; border-radius: 8px;
  font-size: 12px; color: var(--text4); cursor: pointer;
  transition: background .15s, color .15s;
}
.pb-row:hover { background: var(--surface-hover); color: var(--text2); }

@media (max-width: 720px) { .side-panel { display: none; } }
</style>
