<script setup>
// 独立输入组件（对照参考示意图）：
//   · 参考以「卡牌叠加」形式放在输入框左侧（右下角 + 徽标可继续添加）；hover 时围绕牌堆扇形环绕展开，可逐张移除。
//   · 由父组件（Composer.vue 等）通过 @send 事件接收“发送”并决策路由（Agent 续聊 / Manual 生成）。
import { ref, computed, h } from 'vue';
import {
  NButton, NIcon, NInput, NDropdown, NPopover, NInputNumber
} from 'naive-ui';
import {
  AddOutline, MicOutline, ArrowUpOutline, SparklesOutline,
  FlashOutline, CubeOutline, SettingsOutline, LayersOutline, RibbonOutline
} from '@vicons/ionicons5';
import { state, actions, getters } from '../store.js';
import { ASPECTS, MODES } from '../config.js';
import VideoThumb from './VideoThumb.vue';

const emit = defineEmits(['send']);
const fileInput = ref(null);
const refHover = ref(false);   // 参考牌堆 hover → 扇形环绕展开
const fanHover = ref(-1);      // 当前悬停的扇面卡下标（浮到最上层 / 两旁让出 margin）
let refCloseTimer = null;
function openRefs() { clearTimeout(refCloseTimer); refHover.value = true; }
// 离开牌堆后稍等再收起：给鼠标留出跨越“牌堆→扇形卡片”间隙的时间，避免中途收起
function scheduleCloseRefs() {
  clearTimeout(refCloseTimer);
  refCloseTimer = setTimeout(() => { refHover.value = false; }, 180);
}

const sendTitle = computed(() => (state.agentMode === 'agent' ? '交给智能体分析' : '生成视频'));

// ---- Agent / Manual 模式下拉 ----
const agentModeOptions = [
  { label: 'Agent（智能体分析模式）', key: 'agent' },
  { label: 'Manual（手动模式）', key: 'manual' }
];
function onAgentModeSelect(k) { actions.setAgentMode(k); }
const isAgentActive = (k) => k === state.agentMode;
// 已开始的对话锁定模式：智能体的就是智能体的，不能中途切换
const conversationStarted = computed(() => state.agentTurns.length > 0 || state.history.length > 0);

// ---- 技能多选（选中「智能体可调用哪些 skill」；预设于 server/agent/skills，随对话持久化）----
const isSkillOn = (name) => state.enabledSkills.includes(name);
// 技能描述过长时截断展示（完整文本悬停可看）
const shortDesc = (d) => {
  const s = String(d || '').trim();
  if (s.length <= 35) return s;
  return s.slice(0, 35) + '…';
};
// 输入框占位在技能启用时给出提示，引导用户以技能专长对话
const promptPlaceholder = computed(() => {
  if (state.enabledSkills.length) return `已启用 ${state.enabledSkills.length} 个技能，用对应专长输入想法，和 Agent 一起创作…`;
  return '输入想法、剧本，+ 添加参考，和 Agent 一起创作…';
});

// ---- 生成模式（Manual 手动模式可选手动指定：首图 / 首尾图 / 图像 / 视频等；自动判定随参考匹配）----
const modeOptions = computed(() => [
  { label: '自动判定', key: 'auto' },
  ...getters.modeOptions().map(o => ({ label: o.label, key: o.value }))
]);
const genModeLabel = computed(() =>
  state.modeAuto ? '自动判定' : (MODES[state.mode] ? MODES[state.mode].label : '自动判定'));
const isGenModeActive = (k) => (k === 'auto' ? state.modeAuto : (!state.modeAuto && state.mode === k));
function onModeSelect(key) { actions.setMode(key); }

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

const isSkillActive = (k) => k === 'q:' + state.quality || k === 'd:' + state.duration;
const isModelActive = (k) => k === 'r:' + state.resolution || k === 'a:' + state.aspectRatio;

// 下拉 label 自定义渲染：尾部加当前选中对勾
function withCheck(option, isActive) {
  return h('div', { style: 'display:flex;align-items:center;gap:10px;min-width:132px;' }, [
    h('span', { style: 'flex:1;' }, option.label),
    isActive(option.key) ? h('span', { style: 'color:var(--accent);font-weight:700;' }, '✓') : null
  ]);
}

// ---- 参考：输入框左侧卡牌叠加，hover 扇形环绕展开 ----
// 已随消息发进对话线程（用户气泡快照）的参考 id：这些「已发送的参考」不再重复展示在底部输入区
const committedIds = computed(() => {
  const s = new Set();
  for (const t of state.agentTurns) {
    if (t.role !== 'user') continue;
    for (const r of (t.refs || [])) if (r.id) s.add(r.id);
  }
  return s;
});
// 输入区只展示「尚未发送」的参考：已发送的在对话气泡里可见，Agent 会话的参考仍保留在工作集中供智能体使用
const visibleRefs = computed(() => getters.unsentRefs());
const pileRefs = computed(() => visibleRefs.value.slice(0, 3));   // 牌堆最多叠 3 张露角
// 可见下标 → state.refs 真实下标（可见列表过滤掉了已发送参考，移除时要换算）
function refIndex(vi) {
  let seen = -1;
  for (let i = 0; i < state.refs.length; i++) {
    if (committedIds.value.has(state.refs[i].id)) continue;
    seen++;
    if (seen === vi) return i;
  }
  return -1;
}
// 扇形展开：扇面开在「上→右」象限（不向左溢出卡片）。
// hover 某张时：该张浮到最顶层并放大（lift），其左/右两侧卡片向外让出 margin，产生“分开”的生动动画。
function fanCardStyle(i, n) {
  const span = n <= 1 ? 0 : Math.min(95, 20 + (n - 1) * 11);
  const angle = n === 1 ? 45 : (i * span) / (n - 1);
  const rad = (angle * Math.PI) / 180;
  const R = 46;
  const x = Math.sin(rad) * R;
  const y = -Math.cos(rad) * R;
  const lift = fanHover.value === i;
  let dx = 0;
  if (fanHover.value >= 0) {          // 两侧让位：左推开 / 右推开
    dx = i < fanHover.value ? -7 : (i > fanHover.value ? 7 : 0);
  }
  const tx = x + dx;
  return {
    transform: lift
      ? `translate(${tx}px, ${y}px) scale(1.14) rotate(0deg)`
      : `translate(${tx}px, ${y}px) rotate(${angle * 0.35}deg)`,
    zIndex: lift ? 999 : 20 + i
  };
}

function addFiles(list) {
  actions.addFiles(list);
}
function onFileChange(e) {
  addFiles(e.target.files);
  e.target.value = '';
}
function onDrop(e) {
  addFiles(e.dataTransfer && e.dataTransfer.files);
  state.dragOver = false;
}

function sendHandler() {
  emit('send');
}
</script>

<template>
  <!-- 主输入卡片：上行 = 参考牌堆（左，hover 扇形展开）+ 提示词；下行 = 工具 + 语音/发送 -->
  <div
    class="input-card"
    :class="{ dragover: state.dragOver }"
    @dragover.prevent="state.dragOver = true"
    @dragleave.prevent="state.dragOver = false"
    @drop.prevent="onDrop"
  >
    <!-- 上行 -->
    <div class="in-top">
      <!-- 参考牌堆：叠加露角，右下角 + 徽标；hover 围绕牌堆扇形环绕展开 -->
      <div
        class="ref-hub"
        @mouseenter="openRefs"
        @mouseleave="scheduleCloseRefs"
      >
        <div class="ref-pile">
          <!-- 无待发送参考：叠放的空卡（示意“上传参考”入口） -->
          <template v-if="!visibleRefs.length">
            <div class="pile-card pile-c2"><span class="pile-ghost-ic">🎞</span></div>
            <div class="pile-card pile-c1"><span class="pile-ghost-ic">🖼</span></div>
            <button type="button" class="pile-card pile-c0 pile-add-ic" title="添加参考（图像最多 9 个 / 视频 3 段 / 音频 3 段）" @click.stop="fileInput && fileInput.click()">
              <n-icon :size="22" color="var(--text4)"><AddOutline /></n-icon>
            </button>
          </template>
          <!-- 有参考：叠前 3 张，露角展示 -->
          <template v-else>
            <div
              v-for="(r, i) in pileRefs"
              :key="'p' + i"
              class="pile-card"
              :class="['pile-c' + i, { 'pile-ph': !r.url }]"
            >
              <img v-if="r.kind === 'image' && r.url" :src="r.url" alt="" />
              <VideoThumb v-else-if="r.kind === 'video' && r.url" :url="r.url" />
              <span v-else class="pile-ico">{{ r.kind === 'audio' ? '🎵' : '🎬' }}</span>
            </div>
            <!-- 仅 1 个待发送参考时不展开扇形，卡片右上角直接给 × 便于移除 -->
            <button v-if="visibleRefs.length === 1" type="button" class="pile-rm" title="移除参考" @click.stop="actions.removeRef(refIndex(0))">×</button>
          </template>
          <button type="button" class="ref-add-badge" title="添加参考（图像最多 9 个 / 视频 3 段 / 音频 3 段）" @click.stop="fileInput && fileInput.click()">
            <n-icon :size="11" color="var(--white)"><AddOutline /></n-icon>
          </button>
        </div>

        <!-- hover 扇形环绕展开：仅 2 个及以上待发送参考时展开（1 个不需要展开），悬停常驻、可逐张移除 -->
        <div v-if="visibleRefs.length > 1" class="ref-fan" :class="{ show: refHover }" @click.stop>
          <div
            v-for="(r, i) in visibleRefs"
            :key="'f' + i"
            class="fan-card"
            :class="{ 'fan-active': fanHover === i }"
            :style="fanCardStyle(i, visibleRefs.length)"
            :title="(r.name || '参考') + '（点 × 移除）'"
            @mouseenter="fanHover = i"
            @mouseleave="fanHover = -1"
          >
            <img v-if="r.kind === 'image' && r.url" :src="r.url" alt="" />
            <VideoThumb v-else-if="r.kind === 'video' && r.url" :url="r.url" />
            <span v-else class="fan-ico">{{ r.kind === 'audio' ? '🎵' : r.kind === 'video' ? '🎬' : '🖼' }}</span>
            <button class="fan-rm" title="移除参考" @click.stop="actions.removeRef(refIndex(i))">×</button>
          </div>
        </div>
      </div>

      <!-- 提示词（输入框透明，左侧参考牌堆不占据输入宽度） -->
      <div class="in-text">
        <n-input
          v-model:value="state.prompt"
          type="textarea"
          :autosize="{ minRows: 3, maxRows: 8 }"
          class="prompt-input"
          :bordered="false"
          :placeholder="promptPlaceholder"
          @keydown.enter.exact="sendHandler"
        />
      </div>
    </div>

    <!-- 下行：工具 + 操作 -->
    <div class="in-ctrl">
      <div class="in-tools">
        <n-dropdown :options="agentModeOptions" trigger="click" placement="top-start" :disabled="conversationStarted" @select="onAgentModeSelect" :render-label="o => withCheck(o, isAgentActive)">
          <button type="button" class="tool-btn" :class="{ 'tool-locked': conversationStarted }" :title="conversationStarted ? '对话已开始，模式不可更改（智能体的就是智能体的）' : '选择 Agent / Manual 模式'">
            <n-icon :size="13" :color="state.agentMode === 'agent' ? 'var(--accent)' : 'var(--text4)'"><SparklesOutline /></n-icon>
            <span class="tool-name" :class="{ 'tool-accent': state.agentMode === 'agent' }">{{ state.agentMode === 'agent' ? 'Agent' : 'Manual' }}</span>
            <span class="tool-arrow" v-if="!conversationStarted">▾</span>
          </button>
        </n-dropdown>

        <!-- 技能多选：用户直接选中当前智能体可调用哪些 skill（预设于 server/agent/skills） -->
        <n-popover
          v-if="state.agentMode === 'agent' && state.availableSkills.length"
          trigger="click" placement="top-start" :width="320" class="skill-pop"
        >
          <template #trigger>
            <button type="button" class="tool-btn" :class="{ 'tool-skill-on': state.enabledSkills.length }" title="为当前智能体选择可调用的技能（可多选，随对话保存）">
              <n-icon :size="13" :color="state.enabledSkills.length ? 'var(--accent)' : 'var(--text4)'"><RibbonOutline /></n-icon>
              <span class="tool-name" :class="{ 'tool-accent': state.enabledSkills.length }">技能</span>
              <span v-if="state.enabledSkills.length" class="tool-val">{{ state.enabledSkills.length }} 个</span>
              <span class="tool-arrow">▾</span>
            </button>
          </template>
          <div class="skill-panel">
            <div class="sp-head">选中智能体可调用的技能</div>
            <div v-if="!state.availableSkills.length" class="sp-empty">暂无可用技能</div>
            <div
              v-for="sk in state.availableSkills"
              :key="sk.name"
              class="sp-item"
              :class="{ on: isSkillOn(sk.name) }"
              @click="actions.toggleSkill(sk.name)"
            >
              <span class="sp-check">{{ isSkillOn(sk.name) ? '✓' : '' }}</span>
              <div class="sp-body">
                <div class="sp-name">{{ sk.name }}<span v-if="sk.title" class="sp-title"> · {{ sk.title }}</span></div>
                <div class="sp-desc" :title="sk.description">{{ shortDesc(sk.description) }}</div>
              </div>
            </div>
          </div>
        </n-popover>

        <n-dropdown v-if="state.agentMode === 'manual'" :options="modeOptions" trigger="click" placement="top-start" @select="onModeSelect" :render-label="o => withCheck(o, isGenModeActive)">
          <button type="button" class="tool-btn" title="生成模式">
            <n-icon :size="13" color="var(--text4)"><LayersOutline /></n-icon>
            <span class="tool-val">{{ genModeLabel }}</span>
            <span class="tool-arrow">▾</span>
          </button>
        </n-dropdown>

        <n-dropdown :options="skillOptions" trigger="click" placement="top-start" @select="onSkillSelect" :render-label="o => withCheck(o, isSkillActive)">
          <button type="button" class="tool-btn" title="生成质量 / 视频时长">
            <n-icon :size="13" color="var(--text4)"><FlashOutline /></n-icon>
            <span class="tool-val">{{ state.quality }} · {{ state.duration }}s</span>
            <span class="tool-arrow">▾</span>
          </button>
        </n-dropdown>

        <n-dropdown :options="modelOptions" trigger="click" placement="top-start" @select="onModelSelect" :render-label="o => withCheck(o, isModelActive)">
          <button type="button" class="tool-btn" title="分辨率 / 画幅比例">
            <n-icon :size="13" color="var(--text4)"><CubeOutline /></n-icon>
            <span class="tool-val">{{ state.resolution }} · {{ ASPECTS[state.aspectRatio].short }}</span>
            <span class="tool-arrow">▾</span>
          </button>
        </n-dropdown>

        <n-popover trigger="click" placement="top-start" :width="330">
          <template #trigger>
            <button type="button" class="tool-btn" title="高级参数">
              <n-icon :size="13" color="var(--text4)"><SettingsOutline /></n-icon>
              <span class="tool-name">高级</span>
            </button>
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
      </div>

      <div class="in-actions">
        <n-button quaternary circle size="small" class="mic-btn" title="语音输入" @click="actions.toast('语音输入暂未支持')">
          <n-icon :size="17" color="var(--text4)"><MicOutline /></n-icon>
        </n-button>

        <n-button circle size="small" class="send-btn" :disabled="state.generating || state.agentRunning" :title="sendTitle" @click="sendHandler">
          <span v-if="state.generating" class="btn-spinner"></span>
          <n-icon v-else :size="18" color="var(--black)"><ArrowUpOutline /></n-icon>
        </n-button>
      </div>
    </div>

    <input ref="fileInput" type="file" class="hidden-input" :accept="'image/*,video/*,audio/*'" multiple @change="onFileChange" />
  </div>
</template>

<style scoped>
/* 主输入卡片：单张圆角容器，上行输入、下行工具 */
.input-card {
  width: min(860px, 100%);
  display: flex; flex-direction: column; flex-shrink: 0;
  background: var(--surface1);
  border: 1px solid var(--border);
  border-radius: 14px;
  overflow: visible;      /* 参考扇形环绕可浮出卡片 */
  transition: border .2s, box-shadow .2s;
}
.input-card.dragover { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 14%, transparent); }

/* 上行：参考牌堆（左）+ 提示词（右，占满剩余宽度） */
.in-top {
  display: flex; align-items: center; gap: 10px;
  padding: 8px 10px 4px;
  min-height: 0;
}

/* ===== 参考牌堆（长方形，高度与右侧输入框协调；整体已缩小 1/4） ===== */
.ref-hub { position: relative; flex: 0 0 auto; width: 48px; height: 63px; }
.ref-pile { position: absolute; inset: 0; cursor: pointer; }
.pile-card {
  position: absolute; inset: 0; border-radius: 10px; overflow: hidden;
  background: var(--black); border: 1px solid var(--border);
  display: flex; align-items: center; justify-content: center;
  transition: transform .18s ease, box-shadow .18s ease;
}
/* 无参考：叠放两张“空纸” + 一个 + 入口卡 */
.pile-c0 { transform: translate(0, 0) rotate(-1deg); z-index: 4; }
.pile-c1 { transform: translate(3px, 4px) rotate(3deg); z-index: 3; background: var(--surface2); }
.pile-c2 { transform: translate(6px, 8px) rotate(6deg); z-index: 2; background: var(--surface3); }
.pile-ghost-ic { font-size: 16px; opacity: .5; }
.pile-add-ic { border: 1px dashed var(--border); background: var(--surface-hover); cursor: pointer; }
.pile-add-ic:hover { border-color: var(--accent); }
/* 有参考：前 3 张露角叠加 */
.pile-card.pile-c0, .pile-card.pile-c1, .pile-card.pile-c2 { position: absolute; }
.with-refs .pile-c0 {}
.pile-card img, .pile-card video { width: 100%; height: 100%; object-fit: cover; display: block; }
.pile-ico { font-size: 16px; }
.pile-ph { outline: 1px dashed var(--scrollbar); }
.pile-rm {
  position: absolute; top: -6px; right: -6px; z-index: 8;
  width: 18px; height: 18px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font-size: 14px; line-height: 1; color: var(--white);
  background: var(--surface-active); border: 1px solid var(--border);
  cursor: pointer; box-shadow: 0 0 0 2px var(--surface1);
}
.pile-rm:hover { background: var(--danger-strong); border-color: var(--danger-strong); }
.ref-add-badge {
  position: absolute; right: -6px; bottom: -6px; z-index: 8;
  width: 18px; height: 18px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  background: var(--surface-active); border: 1px solid var(--border); color: var(--white);
  cursor: pointer; box-shadow: 0 0 0 2px var(--surface1);
  transition: background .15s, border-color .15s;
}
.ref-add-badge:hover { background: var(--accent); border-color: var(--accent); }

/* ===== hover 扇形环绕展开 ===== */
.ref-fan {
  position: absolute; left: 24px; top: 32px; z-index: 50;   /* 牌堆（48×63）中心 */
  width: 0; height: 0;
  opacity: 0; pointer-events: none;
  transition: opacity .16s ease;
}
.ref-fan.show { opacity: 1; pointer-events: auto; }
.fan-card {
  position: absolute; left: 0; top: 0;
  width: 42px; height: 54px; margin: -27px 0 0 -21px;
  border-radius: 9px; overflow: hidden;
  background: var(--black); border: 1px solid var(--border-soft);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--black) 40%, transparent);
  cursor: default;
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease;
}
.fan-card.fan-active {
  box-shadow: 0 12px 24px color-mix(in srgb, var(--black) 60%, transparent);
  border-color: var(--accent-border);
}
.fan-card img, .fan-card video { width: 100%; height: 100%; object-fit: cover; display: block; }
.fan-ico {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  font-size: 17px; color: var(--text4);
  background: linear-gradient(135deg, var(--surface2), var(--surface3));
}
.fan-ph { outline: 1px dashed var(--scrollbar); }
.fan-rm {
  position: absolute; top: 2px; right: 2px; z-index: 2;
  width: 15px; height: 15px; line-height: 13px; padding: 0;
  font-size: 13px; color: var(--white);
  background: color-mix(in srgb, var(--black) 62%, transparent);
  border: none; border-radius: 4px; cursor: pointer;
}
.fan-rm:hover { background: var(--danger-strong); }

/* ===== 提示词输入（透明，NInput 变量已在根元素覆盖）===== */
.in-text { flex: 1; min-width: 0; }
.prompt-input {
  flex: 1; min-width: 0;
  --n-color: transparent !important;
  --n-color-hover: transparent !important;
  --n-color-focus: transparent !important;
  --n-color-disabled: transparent !important;
  --n-border: none !important;
  --n-border-hover: none !important;
  --n-border-focus: none !important;
  --n-box-shadow: none !important;
  --n-box-shadow-focus: none !important;
  --n-caret-color: var(--accent);
}
.prompt-input :deep(.n-input__textarea),
.prompt-input :deep(.n-input__textarea-el) {
  background: transparent !important;
  box-shadow: none !important;
}
.prompt-input :deep(.n-input__border),
.prompt-input :deep(.n-input__state-border) { display: none; }
.prompt-input :deep(.n-input__textarea) { min-height: 0; padding: 0; }
.prompt-input :deep(.n-input__textarea-el) {
  font-size: 14px; color: var(--text1);
  line-height: 20px; height: auto; min-height: 0;
  padding: 11px 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar) transparent;
}
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar) { width: 6px; height: 6px; }
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar-track) { background: transparent; }
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar-thumb) { background: var(--scrollbar); border-radius: 3px; }
.prompt-input :deep(.n-input__textarea-el::-webkit-scrollbar-thumb:hover) { background: var(--accent); }
.prompt-input :deep(.n-input__placeholder) { color: var(--text6); }

/* 下行：左侧工具 + 右侧操作 */
.in-ctrl {
  display: flex; align-items: center; gap: 6px;
  padding: 4px 10px 8px;
  border-top: 1px solid var(--border-inner);
  margin-top: 2px;
}
.in-tools { flex: 1; min-width: 0; display: flex; flex-wrap: wrap; gap: 2px; }
.tool-btn {
  display: inline-flex; align-items: center; gap: 5px;
  border: none; background: transparent;
  padding: 4px 8px; border-radius: 8px;
  color: var(--text4); font-size: 12px; font-family: inherit;
  cursor: pointer;
}
.tool-btn:hover, .tool-btn:active { background: transparent; }   /* 输入组件内不做 hover 背景色 */
.tool-name { font-size: 12px; color: var(--text4); }
.tool-accent { color: var(--accent); font-weight: 700; }
.tool-val { font-size: 12px; color: var(--text5); font-weight: 600; }
.tool-arrow { font-size: 10px; color: var(--text5); }
.tool-skill-on { border: 1px solid var(--accent-border); }  /* 技能已启用时按钮描边强化 */

/* 技能多选面板（选中智能体可调用哪些 skill） */
.skill-panel { display: flex; flex-direction: column; gap: 2px; }
.sp-head { font-size: 12px; color: var(--text4); padding: 2px 4px 8px; line-height: 1.5; }
.sp-empty { font-size: 12px; color: var(--text5); padding: 6px 4px; }
.sp-item {
  display: flex; align-items: flex-start; gap: 8px;
  padding: 7px 8px; border-radius: 8px; cursor: pointer;
  transition: background .15s;
}
.sp-item:hover { background: var(--surface-hover); }
.sp-item.on { background: color-mix(in srgb, var(--accent) 10%, transparent); }
.sp-check {
  flex: 0 0 16px; width: 16px; height: 16px; margin-top: 2px;
  border-radius: 5px; font-size: 12px; font-weight: 700; line-height: 14px; text-align: center;
  color: transparent; border: 1px solid var(--border-soft);
}
.sp-item.on .sp-check {
  color: var(--accent); border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}
.sp-body { flex: 1; min-width: 0; }
.sp-name { font-size: 12px; color: var(--text2); font-weight: 600; word-break: break-all; }
.sp-title { color: var(--text4); font-weight: 400; }
.sp-desc { font-size: 11px; color: var(--text5); line-height: 1.5; margin-top: 2px; }
.tool-locked { cursor: default; opacity: .55; }

.in-actions { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; }
.mic-btn { flex: 0 0 auto; }   /* 无 hover 背景色 */
.send-btn {
  flex: 0 0 auto;
  --n-height: 32px !important;
  --n-width: 32px !important;
  --n-color: var(--white) !important;
  --n-color-hover: var(--white) !important;
  --n-color-pressed: var(--surface-hover) !important;
  --n-color-disabled: color-mix(in srgb, var(--white) 40%, transparent) !important;
  box-shadow: 0 1px 5px color-mix(in srgb, var(--black) 45%, transparent);
}
.btn-spinner {
  width: 15px; height: 15px;
  border: 2px solid color-mix(in srgb, var(--black) 30%, transparent);
  border-top-color: var(--black);
  border-radius: 50%;
  animation: spin .7s linear infinite;
  display: block;
}

.adv-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.adv-item label { display: block; font-size: 11px; color: var(--text4); margin-bottom: 4px; }
.adv-item :deep(.n-input-number) { width: 100%; }

.hidden-input { display: none; }
</style>
