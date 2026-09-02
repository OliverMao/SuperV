<script setup>
import { ref, computed, h, inject, watch, onBeforeUnmount, nextTick } from 'vue';
import {
  NButton, NIcon, NInput, NDropdown, NTag, NPopover, NDrawer, NDrawerContent
} from 'naive-ui';
import {
  AddOutline, MicOutline, ArrowUpOutline, SparklesOutline,
  FlashOutline, CubeOutline, LayersOutline, TrashOutline
} from '@vicons/ionicons5';
import { state, actions, getters } from '../../src/store.js';
import { ASPECTS, MODES } from '../../src/config.js';
import AgentPanel from '../../src/components/AgentPanel.vue';
import RefStrip from '../../src/components/RefStrip.vue';

const fileInput = ref(null);
const agentPanelRef = ref(null);
const drawer = ref(false);
const refPopShow = ref(false);   // 「参考 N」弹层：上传新参考后默认展开，方便立即确认/移除

// 顶栏（mobile/Shell.vue）的「历史」按钮：通过 provide 的 bus 触发本页抽屉
const histBus = inject('m-hist-bus', ref(false));
watch(histBus, (v) => { if (v) drawer.value = true; });

// 会话视图：Agent 对话展开 / Manual 生成过（有对话轮次或结果）都弹起统一对话面板
const sessionOn = computed(() => state.agentActive || state.sessionOpen || state.agentTurns.length > 0 || state.history.length > 0);
// 已开始的对话锁定模式：不能中途切换
const conversationStarted = computed(() => state.agentTurns.length > 0 || state.history.length > 0);
// 待发送参考（已发送进对话的气泡里可见，不再计入输入区徽标）
const pendingRefs = computed(() => getters.unsentRefs());

// 智能体 / 手动模式下拉
const agentModeOptions = [
  { label: 'Agent（智能体分析模式）', key: 'agent' },
  { label: 'Manual（手动模式）', key: 'manual' }
];
function onAgentModeSelect(k) { actions.setAgentMode(k); }
const isAgentActive = (k) => k === state.agentMode;

// 生成模式（Manual 手动模式可选手动指定）
const modeOptions = computed(() => [
  { label: '自动判定', key: 'auto' },
  ...getters.modeOptions().map(o => ({ label: o.label, key: o.value }))
]);
const genModeLabel = computed(() =>
  state.modeAuto ? '自动判定' : (MODES[state.mode] ? MODES[state.mode].label : '自动判定'));
const isGenModeActive = (k) => (k === 'auto' ? state.modeAuto : (!state.modeAuto && state.mode === k));
function onModeSelect(key) { actions.setMode(key); }

// 技能下拉（质量 + 时长）
const skillOptions = computed(() => [
  {
    type: 'group', label: '生成质量', key: 'g1',
    children: getters.qualityOptions().map(o => ({ label: o.label, key: 'q:' + o.value }))
  },
  {
    type: 'group', label: '视频时长', key: 'g2',
    children: getters.durationOptions().map(d => ({ label: d + 's', key: 'd:' + d }))
  }
]);
function onSkillSelect(key) {
  if (key.startsWith('q:')) actions.setQuality(key.slice(2));
  else if (key.startsWith('d:')) state.duration = Number(key.slice(2));
}

// 模型下拉（分辨率 + 比例）
const modelOptions = computed(() => [
  {
    type: 'group', label: '分辨率', key: 'g1',
    children: getters.resolutionOptions().map(o => ({ label: o.label, key: 'r:' + o.value }))
  },
  {
    type: 'group', label: '画幅比例', key: 'g2',
    children: getters.aspectOptions().map(o => ({ label: o.short, key: 'a:' + o.value }))
  },
  { type: 'divider', key: 'div' },
  { label: `当前 ${state.width} × ${state.height}`, key: 'info', disabled: true }
]);
function onModelSelect(key) {
  if (key.startsWith('r:')) actions.setResolution(key.slice(2));
  else if (key.startsWith('a:')) actions.setAspect(key.slice(2));
}

const isSkillActive = (k) => k === 'q:' + state.quality || k === 'd:' + state.duration;
const isModelActive = (k) => k === 'r:' + state.resolution || k === 'a:' + state.aspectRatio;
// 下拉 label 尾部勾选
function withCheck(option, isActive) {
  return h('div', { style: 'display:flex;align-items:center;gap:10px;min-width:120px;' }, [
    h('span', { style: 'flex:1;' }, option.label),
    isActive(option.key) ? h('span', { style: 'color:var(--accent);font-weight:700;' }, '✓') : null
  ]);
}

// 发送：Agent → 常驻输入条交给智能体（首轮由面板挂载自动消费输入，此后作为新的一轮续聊）；
// Manual → 直接生成（生成后弹起统一对话面板）
function onSend() {
  if (state.agentMode === 'agent') {
    if (agentPanelRef.value) {
      // 对话面板已展开：把常驻输入的当前内容作为新一轮发给智能体（能继续附加参考）
      if (!agentPanelRef.value.running) {
        state.agentActive = true;
        const v = state.prompt.trim();
        state.prompt = '';
        agentPanelRef.value.sendTurn(v);   // 空内容但本轮新增了参考 → 仅登记参考
      }
      return;
    }
    // 首次发送：展开对话面板，AgentPanel 挂载后自动消费当前输入/参考开始首轮
    if (!state.prompt.trim() && !state.refs.length) return;   // 空输入、无参考：不展开空面板
    state.agentActive = true;
    return;
  }
  actions.generate();
}

function onFileChange(e) {
  const before = state.refs.length;
  actions.addFiles(e.target.files);
  e.target.value = '';
  // 确实新增了参考（非全被过滤）→ 自动展开「参考 N」管理弹层
  if (state.refs.length > before) {
    nextTick(() => { refPopShow.value = true; });
  }
}

// 历史抽屉：删除 / 清空 / 打开 / 相对时间
function removeConv(c) {
  if (window.confirm(`删除对话「${c.title || '未命名'}」？该操作不可恢复。`)) actions.deleteConversation(c.id);
}
function clearAll() {
  if (window.confirm('确定清空全部历史对话？')) { actions.clearConversations(); drawer.value = false; }
}
// 列表接口只回摘要（无 turns/results 明细）：条数用后端返回的计数，兼容本地新建的完整对象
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
function openConv(id) { drawer.value = false; actions.openConversation(id); }

// 页面离场时收起历史抽屉（切 Tab 后回来不残留）
onBeforeUnmount(() => { drawer.value = false; });
</script>

<template>
  <div class="chat">
    <!-- 主区：无会话时欢迎语 / 有会话统一对话面板（顶栏标题/历史/新对话在 mobile/Shell.vue） -->
    <div class="ch-body" :class="{ session: sessionOn }">
      <template v-if="sessionOn">
        <div class="agent-slot">
          <AgentPanel ref="agentPanelRef" />
        </div>
      </template>
      <template v-else>
        <div class="greet">
          <div class="greet-big">你好，想创作什么？</div>
          <div class="greet-sub">输入想法、上传参考，与 Agent 一起创作视频</div>
        </div>
      </template>
    </div>

    <!-- 底部：常驻输入条 + 配置栏。上传的参考在对话未开始（还没发送信息）时直接显示在输入区上方，
         对话开始后参考转「参考池」，收进下方「参考 N」弹层管理 -->
    <div class="ch-foot">
      <RefStrip v-if="!conversationStarted" />

      <div class="input-bar" :class="{ dragover: state.dragOver }">
        <n-button quaternary circle size="small" class="ib-btn" title="添加参考" @click="fileInput && fileInput.click()">
          <n-icon :size="20" color="var(--text4)"><AddOutline /></n-icon>
        </n-button>
        <n-input
          v-model:value="state.prompt"
          type="textarea"
          :autosize="{ minRows: 1, maxRows: 5 }"
          class="prompt-input"
          :bordered="false"
          placeholder="输入想法…"
          @keydown.enter.exact.prevent="onSend"
        />
        <n-button quaternary circle size="small" class="ib-btn" title="语音输入" @click="actions.toast('语音输入暂未支持')">
          <n-icon :size="18" color="var(--text4)"><MicOutline /></n-icon>
        </n-button>
        <n-button circle type="primary" size="small" class="send-btn" :disabled="state.generating || state.agentRunning" :title="state.agentMode === 'agent' ? '交给智能体' : '生成'" @click="onSend">
          <span v-if="state.generating" class="btn-spinner"></span>
          <n-icon v-else :size="18" color="var(--text4)"><ArrowUpOutline /></n-icon>
        </n-button>
      </div>

      <!-- 配置栏：模式 / 生成 / 输出 / 配置 -->
      <div class="toolbar">
        <n-dropdown :options="agentModeOptions" trigger="click" placement="top-start" :disabled="conversationStarted" @select="onAgentModeSelect" :render-label="o => withCheck(o, isAgentActive)">
          <n-button quaternary size="tiny" class="tool-btn">
            <n-icon :size="13" color="var(--accent)"><SparklesOutline /></n-icon>
            <b class="tool-val">{{ state.agentMode === 'agent' ? 'Agent' : 'Manual' }}</b>
          </n-button>
        </n-dropdown>

        <n-dropdown v-if="state.agentMode === 'manual'" :options="modeOptions" trigger="click" placement="top-start" @select="onModeSelect" :render-label="o => withCheck(o, isGenModeActive)">
          <n-button quaternary size="tiny" class="tool-btn">
            <n-icon :size="13" color="var(--accent)"><LayersOutline /></n-icon>
            <b class="tool-val">{{ genModeLabel }}</b>
          </n-button>
        </n-dropdown>

        <n-dropdown :options="skillOptions" trigger="click" placement="top-start" @select="onSkillSelect" :render-label="o => withCheck(o, isSkillActive)">
          <n-button quaternary size="tiny" class="tool-btn">
            <n-icon :size="13" color="var(--accent)"><FlashOutline /></n-icon>
            <b class="tool-val">{{ state.quality }} · {{ state.duration }}s</b>
          </n-button>
        </n-dropdown>

        <n-dropdown :options="modelOptions" trigger="click" placement="top-start" @select="onModelSelect" :render-label="o => withCheck(o, isModelActive)">
          <n-button quaternary size="tiny" class="tool-btn">
            <n-icon :size="13" color="var(--accent)"><CubeOutline /></n-icon>
            <b class="tool-val">{{ state.resolution }} · {{ ASPECTS[state.aspectRatio].short }}</b>
          </n-button>
        </n-dropdown>

        <n-popover
          v-if="pendingRefs.length"
          v-model:show="refPopShow"
          trigger="click"
          placement="top-end"
          :width="340"
        >
          <template #trigger>
            <n-tag size="tiny" round :bordered="false" type="info" class="tool-refs">参考 {{ pendingRefs.length }}</n-tag>
          </template>
          <div class="refs-pop">
            <RefStrip />
            <div class="refs-pop-tip">参考池：智能体按意图判断实际使用哪些；点 × 可移除。</div>
          </div>
        </n-popover>
      </div>

      <!-- 手动模式高质量生成确认 -->
      <div v-if="state.pendingConfirm" class="manual-confirm">
        <span>质量「{{ state.quality }}」为 {{ state.steps }} 步，确认生成？</span>
        <n-button size="tiny" type="primary" @click="actions.confirmGenerate(true)">确认</n-button>
        <n-button size="tiny" quaternary @click="actions.confirmGenerate(false)">取消</n-button>
      </div>
    </div>

    <input ref="fileInput" type="file" class="hidden-input" :accept="'image/*,video/*,audio/*'" multiple @change="onFileChange" />

    <!-- 历史对话抽屉 -->
    <n-drawer v-model:show="drawer" placement="bottom" :height="'72%'" :auto-focus="false">
      <n-drawer-content title="历史对话" closable class="hist-drawer">
        <div class="hist-list">
          <div v-if="!state.conversations.length" class="hist-empty">暂无历史对话，点击「新对话」开始</div>
          <div
            v-for="c in state.conversations"
            :key="c.id"
            class="hist-item"
            :class="{ active: c.id === state.convId }"
            @click="openConv(c.id)"
          >
            <div class="hi-main">
              <div class="hi-title">{{ c.title }}</div>
              <div class="hi-sub">{{ timeAgo(c.updatedAt) }} · {{ convCount(c).results }} 作品{{ convCount(c).turns ? ' · ' + convCount(c).turns + ' 条对话' : '' }}</div>
            </div>
            <span class="hi-del" title="删除" @click.stop="removeConv(c)">
              <n-icon :size="14" color="var(--danger)"><TrashOutline /></n-icon>
            </span>
          </div>
        </div>
        <div class="hist-foot">
          <n-button size="tiny" quaternary type="error" :disabled="!state.conversations.length" @click="clearAll">清空历史</n-button>
        </div>
      </n-drawer-content>
    </n-drawer>
  </div>
</template>

<style scoped>
.chat { flex: 1; min-height: 0; display: flex; flex-direction: column; background: var(--bg); }

/* 主区 */
.ch-body {
  flex: 1; min-height: 0;
  display: flex; flex-direction: column;
}
.ch-body.session { overflow: hidden; }
.agent-slot {
  flex: 1; min-height: 0;
  display: flex; flex-direction: column;
  overflow: hidden;
}
.greet {
  flex: 1; min-height: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 10px; padding: 0 24px; text-align: center;
}
.greet-big { font-size: 24px; font-weight: 700; color: var(--text1); }
.greet-sub { font-size: 12.5px; color: var(--text5); }

/* 底部 */
.ch-foot {
  flex: 0 0 auto;
  display: flex; flex-direction: column;
  padding: 8px 12px calc(10px + env(safe-area-inset-bottom, 0px));
  gap: 8px;
  border-top: 1px solid var(--border-divider);
  background: var(--bg);
}

.input-bar {
  display: flex; align-items: flex-end; gap: 6px;
  background: var(--surface1);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 5px 6px;
  transition: border .2s, box-shadow .2s;
}
.input-bar.dragover { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.ib-btn { flex: 0 0 auto; }
.send-btn {
  flex: 0 0 auto;
  --n-color: linear-gradient(135deg,var(--accent-from),var(--accent-to)) !important;
  --n-color-hover: linear-gradient(135deg,var(--accent-hover),var(--accent-to-hover)) !important;
  --n-color-pressed: linear-gradient(135deg,var(--accent-pressed),var(--accent-to-pressed)) !important;
  --n-color-disabled: linear-gradient(135deg,var(--accent-from),var(--accent-to)) !important;
}
.btn-spinner {
  width: 14px; height: 14px;
  border: 2px solid color-mix(in srgb, var(--white) 35%, transparent);
  border-top-color: var(--white);
  border-radius: 50%;
  animation: spin .7s linear infinite;
  display: block;
}
.prompt-input { flex: 1; min-width: 0; }
.prompt-input :deep(.n-input__textarea-el) { font-size: 14px; color: var(--text1); line-height: 22px; padding: 6px 2px; }
.prompt-input :deep(.n-input__placeholder) { color: var(--text6); }

/* 配置栏 */
.toolbar {
  display: flex; align-items: center; flex-wrap: wrap; gap: 4px;
  min-height: 24px;
}
.tool-btn { --n-padding-left: 7px !important; --n-padding-right: 7px !important; }
.tool-btn :deep(.n-button__content) { gap: 4px; }
.tool-val { font-size: 11.5px; color: var(--text4); font-weight: 600; }
.tool-refs { margin-left: auto; }

/* 参考池管理弹层 */
.refs-pop { max-height: 50vh; overflow-y: auto; }
.refs-pop :deep(.ref-strip) { width: 100%; padding: 0 0 6px; }
.refs-pop-tip {
  font-size: 10.5px; color: var(--text6); line-height: 1.6;
  margin-top: 4px; padding-top: 8px; border-top: 1px solid var(--border-inner);
}

.manual-confirm {
  display: flex; align-items: center; gap: 8px;
  font-size: 12px; color: var(--text3);
  background: var(--surface3); border: 1px solid var(--border-soft); border-radius: 10px;
  padding: 8px 10px;
}

.hidden-input { display: none; }

/* 历史抽屉 */
.hist-list {
  display: flex; flex-direction: column; gap: 2px;
  padding-bottom: 10px;
}
.hist-empty { padding: 24px 8px; font-size: 12px; color: var(--text5); text-align: center; }
.hist-item {
  display: flex; align-items: center; gap: 8px;
  padding: 10px 12px; border-radius: 10px;
  cursor: pointer;
  transition: background .15s;
}
.hist-item:hover { background: var(--surface-hover); }
.hist-item.active { background: var(--surface-active); }
.hi-main { flex: 1; min-width: 0; }
.hi-title {
  font-size: 13px; color: var(--text2); line-height: 1.4;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.hist-item.active .hi-title { color: var(--text1); }
.hi-sub { font-size: 10.5px; color: var(--text5); margin-top: 2px; }
.hi-del { flex: 0 0 auto; width: 26px; height: 26px; display: flex; align-items: center; justify-content: center; border-radius: 7px; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.hi-del:hover { background: var(--danger-bg); }
.hist-foot { border-top: 1px solid var(--border-divider); padding-top: 8px; display: flex; justify-content: flex-end; }
.hist-drawer :deep(.n-drawer-header) { padding: 12px 16px 8px; }

/* 复用 AgentPanel 时压缩桌面端的宽内边距，贴近手机屏幕 */
.ch-body :deep(.agent-head) { padding: 4px 14px 10px; }
.ch-body :deep(.agent-body) { padding: 14px 14px; }
.ch-body :deep(.agent-foot) { padding: 8px 12px calc(4px + env(safe-area-inset-bottom, 0px)); min-height: 44px; }
.ch-body :deep(.bubble) { max-width: 86%; }
.ch-body :deep(.ai-box) { max-width: 88%; }
.ch-body :deep(.refs-bubble) { max-width: 46vw; }
</style>
