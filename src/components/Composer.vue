<script setup>
import { ref, computed, h } from 'vue';
import {
  NButton, NIcon, NInput, NDropdown, NPopover, NInputNumber, NTag
} from 'naive-ui';
import {
  AddOutline, MicOutline, ArrowUpOutline, SparklesOutline,
  FlashOutline, CubeOutline, SettingsOutline, LayersOutline
} from '@vicons/ionicons5';
import { state, actions, getters } from '../store.js';
import { ASPECTS, MODES } from '../config.js';
import RefStrip from './RefStrip.vue';
import AgentPanel from './AgentPanel.vue';

const fileInput = ref(null);
const agentPanelRef = ref(null);

// ---- Agent / Manual 模式下拉 ----
const agentModeOptions = [
  { label: 'Agent（智能体分析模式）', key: 'agent' },
  { label: 'Manual（手动模式）', key: 'manual' }
];
function onAgentModeSelect(k) { actions.setAgentMode(k); }
const isAgentActive = (k) => k === state.agentMode;

// ---- 生成模式（Manual 手动模式可选手动指定：首图 / 首尾图 / 图像 / 视频等；自动判定随参考匹配）----
// 与画布「视频生成」节点（components/canvas/nodes/process-generate）同一套选项
const modeOptions = computed(() => [
  { label: '自动判定', key: 'auto' },
  ...getters.modeOptions().map(o => ({ label: o.label, key: o.value }))
]);
const genModeLabel = computed(() =>
  state.modeAuto ? '自动判定' : (MODES[state.mode] ? MODES[state.mode].label : '自动判定'));
const isGenModeActive = (k) => (k === 'auto' ? state.modeAuto : (!state.modeAuto && state.mode === k));
function onModeSelect(key) { actions.setMode(key); }
// 已开始的对话锁定模式：智能体的就是智能体的，不能中途切换
const conversationStarted = computed(() => state.agentTurns.length > 0 || state.history.length > 0);
// 会话视图：Agent 对话展开 / Manual 生成过（有对话轮次或结果）都弹起统一对话面板
const sessionOn = computed(() => state.agentActive || state.sessionOpen || state.agentTurns.length > 0 || state.history.length > 0);

function onSend() {
  if (state.agentMode === 'agent') {
    if (state.agentActive) {
      // 对话已展开：把输入框内容作为新的一轮发给智能体继续对话
      const v = state.prompt.trim();
      if (v && agentPanelRef.value && !agentPanelRef.value.running) {
        state.prompt = '';
        agentPanelRef.value.sendTurn(v);
      }
      return;
    }
    state.agentActive = true;   // 展开内嵌对话（AgentPanel 挂载后自动以当前 prompt 开始首轮）
    return;
  }
  actions.generate();
}

function onFileChange(e) {
  actions.addFiles(e.target.files);
  e.target.value = '';
}
function onDrop(e) {
  actions.addFiles(e.dataTransfer && e.dataTransfer.files);
  state.dragOver = false;
}

// ---- Agent 模式自动识别（无需手动选择，依据上传内容） ----

// ---- 技能下拉（质量 + 时长）----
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

// ---- 模型下拉（分辨率 + 比例）----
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

const renderIcon = (Icon) => () => h(NIcon, null, { default: () => h(Icon) });

// 当前选中判定（让显示值 / 下拉对勾 / 选项三者强对应）
const isSkillActive = (k) => k === 'q:' + state.quality || k === 'd:' + state.duration;
const isModelActive = (k) => k === 'r:' + state.resolution || k === 'a:' + state.aspectRatio;

// 下拉 label 自定义渲染：尾部加当前选中对勾（Naive 用 render-label，非选项 render）
function withCheck(option, isActive) {
  return h('div', { style: 'display:flex;align-items:center;gap:10px;min-width:132px;' }, [
    h('span', { style: 'flex:1;' }, option.label),
    isActive(option.key) ? h('span', { style: 'color:var(--accent);font-weight:700;' }, '✓') : null
  ]);
}
</script>

<template>
  <div class="composer" :class="{ 'agent-active': state.agentActive, 'session': sessionOn && !state.agentActive }">
    <!-- 统一对话面板：Agent / Manual 会话都在这展示（含参考气泡、生成过程、结果） -->
    <div v-if="sessionOn" class="agent-slot">
      <AgentPanel ref="agentPanelRef" />
    </div>

    <!-- 参考条 + 主输入条：仅非智能体对话展开时显示（智能体对话用面板自己的输入框继续） -->
    <template v-if="!state.agentActive">
      <RefStrip />

      <!-- 输入条（居中限宽） -->
      <div
        class="input-bar"
        :class="{ dragover: state.dragOver }"
        @dragover.prevent="state.dragOver = true"
        @dragleave.prevent="state.dragOver = false"
        @drop.prevent="onDrop"
      >
        <n-button quaternary circle size="medium" class="attach-btn" title="添加参考（图像最多 9 个 / 视频最多 3 段 / 音频最多 3 段）" @click="fileInput && fileInput.click()">
          <n-icon :size="18" color="var(--text4)"><AddOutline /></n-icon>
        </n-button>

        <n-input
          v-model:value="state.prompt"
          type="textarea"
          :autosize="{ minRows: 1, maxRows: 6 }"
          class="prompt-input"
          :bordered="false"
          placeholder="输入想法，按 + 或点击上传参考，和 Agent 一起创作"
          @keydown.enter.exact.prevent="onSend"
        />

        <n-button quaternary circle size="medium" class="mic-btn" title="语音输入" @click="actions.toast('语音输入暂未支持')">
          <n-icon :size="17" color="var(--text4)"><MicOutline /></n-icon>
        </n-button>

        <n-button
          circle type="primary" size="medium" class="send-btn"
          :disabled="state.generating"
          title="生成视频"
          @click="onSend()"
        >
          <span v-if="state.generating" class="btn-spinner"></span>
          <n-icon v-else :size="18" color="var(--text4)"><ArrowUpOutline /></n-icon>
        </n-button>
      </div>
    </template>

    <!-- 配置栏：智能体对话展开时也保持可用（可中途改步数/质量/分辨率/时长，并同步给智能体） -->
    <div class="toolbar" :class="{ 'toolbar-under-agent': sessionOn }">      <n-dropdown :options="agentModeOptions" trigger="click" placement="top-start" :disabled="conversationStarted" @select="onAgentModeSelect" :render-label="o => withCheck(o, isAgentActive)">
        <n-button quaternary size="small" class="tool-btn" :class="{ 'tool-locked': conversationStarted }" :title="conversationStarted ? '对话已开始，模式不可更改（智能体的就是智能体的）' : '选择 Agent / Manual 模式'">
          <n-icon :size="14" color="var(--accent)"><SparklesOutline /></n-icon>
          <span class="tool-name">模式</span>
          <b class="tool-val">{{ state.agentMode === 'agent' ? 'Agent' : 'Manual' }}</b>
          <span class="tool-arrow" v-if="!conversationStarted">▾</span>
        </n-button>
      </n-dropdown>

      <n-dropdown v-if="state.agentMode === 'manual'" :options="modeOptions" trigger="click" placement="top-start" @select="onModeSelect" :render-label="o => withCheck(o, isGenModeActive)">
        <n-button quaternary size="small" class="tool-btn">
          <n-icon :size="14" color="var(--accent)"><LayersOutline /></n-icon>
          <span class="tool-name">生成</span>
          <b class="tool-val">{{ genModeLabel }}</b>
          <span class="tool-arrow">▾</span>
        </n-button>
      </n-dropdown>

      <n-dropdown :options="skillOptions" trigger="click" placement="top-start" @select="onSkillSelect" :render-label="o => withCheck(o, isSkillActive)">
        <n-button quaternary size="small" class="tool-btn">
          <n-icon :size="14" color="var(--accent)"><FlashOutline /></n-icon>
          <span class="tool-name">输出</span>
          <b class="tool-val">{{ state.quality }} · {{ state.duration }}s</b>
          <span class="tool-arrow">▾</span>
        </n-button>
      </n-dropdown>

      <n-dropdown :options="modelOptions" trigger="click" placement="top-start" @select="onModelSelect" :render-label="o => withCheck(o, isModelActive)">
        <n-button quaternary size="small" class="tool-btn">
          <n-icon :size="14" color="var(--accent)"><CubeOutline /></n-icon>
          <span class="tool-name">配置</span>
          <b class="tool-val">{{ state.resolution }} · {{ ASPECTS[state.aspectRatio].short }}</b>
          <span class="tool-arrow">▾</span>
        </n-button>
      </n-dropdown>

      <n-popover trigger="click" placement="top-start" :width="330">
        <template #trigger>
          <n-button quaternary size="small" class="tool-btn">
            <n-icon :size="14" color="var(--accent)"><SettingsOutline /></n-icon>
            <span class="tool-name">高级</span>
          </n-button>
        </template>
        <div class="adv-grid">
          <div class="adv-item"><label>Width</label><n-input-number v-model:value="state.width" :min="256" :max="5760" :step="16" size="small" /></div>
          <div class="adv-item"><label>Height</label><n-input-number v-model:value="state.height" :min="256" :max="5760" :step="16" size="small" /></div>
          <div class="adv-item"><label>Seed（-1 随机）</label><n-input-number v-model:value="state.seed" size="small" /></div>
          <div class="adv-item"><label>Steps</label><n-input-number v-model:value="state.steps" :min="1" :max="200" size="small" /></div>
          <div class="adv-item"><label>Flow Shift</label><n-input-number v-model:value="state.flowShift" :step="0.1" size="small" /></div>
          <div class="adv-item"><label>Audio Flow Shift</label><n-input-number v-model:value="state.audioFlowShift" :step="0.1" size="small" /></div>
        </div>
      </n-popover>

      <n-tag v-if="getters.allowsRefs()" size="small" round :bordered="false" type="info" class="tool-refs">
        参考 {{ state.refs.length }}
      </n-tag>
    </div>

    <!-- 手动模式下的高质量生成确认（非弹窗，写在界面里） -->
    <div v-if="state.pendingConfirm && !state.agentActive" class="manual-confirm">
      <span>质量「{{ state.quality }}」为 {{ state.steps }} 步，确认生成？</span>
      <n-button size="small" type="primary" @click="actions.confirmGenerate(true)">确认</n-button>
      <n-button size="small" quaternary @click="actions.confirmGenerate(false)">取消</n-button>
    </div>

    <input ref="fileInput" type="file" class="hidden-input" :accept="'image/*,video/*,audio/*'" multiple @change="onFileChange" />
  </div>
</template>

<style scoped>
.composer {
  position: relative; z-index: 40;
  display: flex; flex-direction: column; align-items: center;
  padding: 8px 28px 20px 48px;   /* 左侧留白：避开折叠面板的展开按钮 */
  pointer-events: none;
}
.composer > * { pointer-events: auto; }
/* agent / Manual 会话展开时：智能体/对话面板占据中部弹性高度，输入条固定在底部 */
.composer.agent-active, .composer.session {
  flex: 1 1 auto;
  min-height: 0;
  padding-top: 0;
}
.agent-slot {
  width: min(860px, 100%);
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  margin-bottom: 10px;
}

.input-bar {
  width: min(860px, 100%);
  display: flex; align-items: center; gap: 6px;
  background: var(--surface1);
  border: 1px solid var(--border);
  border-radius: 14px;
  padding: 6px 8px;
  transition: border .2s, box-shadow .2s;
}
.input-bar.dragover { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }
.attach-btn { flex: 0 0 auto; --n-color-hover: var(--border-soft) !important; }
.mic-btn { flex: 0 0 auto; }
.send-btn { flex: 0 0 auto; --n-color: linear-gradient(135deg,var(--accent-from),var(--accent-to)) !important; --n-color-hover: linear-gradient(135deg,var(--accent-hover),var(--accent-to-hover)) !important; --n-color-pressed: linear-gradient(135deg,var(--accent-pressed),var(--accent-to-pressed)) !important; --n-color-disabled: linear-gradient(135deg,var(--accent-from),var(--accent-to)) !important; }
.btn-spinner {
  width: 15px; height: 15px;
  border: 2px solid color-mix(in srgb, var(--white) 35%, transparent);
  border-top-color: var(--white);
  border-radius: 50%;
  animation: spin .7s linear infinite;
  display: block;
}
.prompt-input { flex: 1; min-width: 0; }
.prompt-input :deep(.n-input__textarea-el) {
  font-size: 14px; color: var(--text1);
  line-height: 22px; padding: 8px 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar) transparent;
}
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar) { width: 6px; height: 6px; }
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar-track) { background: transparent; }
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar-thumb) {
  background: var(--scrollbar); border-radius: 3px;
}
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar-thumb:hover) { background: var(--accent); }
.prompt-input :deep(.n-input__placeholder) { color: var(--text6); }

.toolbar {
  width: min(860px, 100%);
  display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
  padding: 8px 6px 0;
}
.toolbar-under-agent {
  flex: 0 0 auto;
  padding: 10px 6px 2px;
  border-top: 1px solid var(--border);
}
.manual-confirm {
  width: min(860px, 100%);
  display: flex; align-items: center; gap: 10px;
  padding: 8px 6px 0; font-size: 12px; color: var(--text2);
}
.tool-btn { color: var(--text4); }
.tool-btn :deep(.n-button__content) { gap: 6px; }
.tool-name { font-size: 12px; color: var(--text4); }
.tool-val { font-size: 12px; color: var(--text5); font-weight: 600; }
.tool-arrow { font-size: 10px; color: var(--text5); }
.tool-locked { cursor: default; opacity: .55; }
.tool-chip {
  display: inline-flex; align-items: center; gap: 6px;
  height: 28px; padding: 0 10px; box-sizing: border-box;
  border-radius: 8px; cursor: default;
}
.tool-refs { margin-left: auto; }

.adv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.adv-item label { display: block; font-size: 11px; color: var(--text4); margin-bottom: 4px; }
.adv-item :deep(.n-input-number) { width: 100%; }

.hidden-input { display: none; }
</style>
