<script setup>
import { ref, computed } from 'vue';
import { NButton } from 'naive-ui';
import { state, actions } from '../store.js';
import AgentPanel from './AgentPanel.vue';
import InputComposer from './InputComposer.vue';

const agentPanelRef = ref(null);

// 会话视图：Agent 对话展开 / Manual 生成过（有对话轮次或结果）都弹起统一对话面板
const sessionOn = computed(() => state.agentActive || state.sessionOpen || state.agentTurns.length > 0 || state.history.length > 0);

// 发送路由：Agent → 交给智能体（展开面板 / 续聊）；Manual → 直接生成。
// 由 InputComposer（独立的输入组件）触发 @send 事件。
function onSend() {
  if (state.agentMode === 'agent') {
    const v = state.prompt.trim();
    if (agentPanelRef.value) {
      // 对话面板已展开：把常驻输入的当前内容作为新一轮发给智能体（能继续附加参考）
      if (!agentPanelRef.value.running) {
        state.agentActive = true;
        state.prompt = '';
        agentPanelRef.value.sendTurn(v);   // 空内容但本轮新增了参考 → 仅登记参考；否则首轮由挂载逻辑消费
      }
      return;
    }
    // 首次发送（面板尚未挂载）：展开内嵌对话，AgentPanel 挂载后自动消费当前输入/参考开始首轮
    if (!v && !state.refs.length) return;   // 空输入、无参考：不展开空面板
    state.agentActive = true;
    return;
  }
  actions.generate();
}
</script>

<template>
  <div class="composer" :class="{ 'agent-active': state.agentActive, 'session': sessionOn && !state.agentActive }">
    <!-- 统一对话面板：Agent / Manual 会话都在这展示（含参考气泡、生成过程、结果） -->
    <div v-if="sessionOn" class="agent-slot">
      <AgentPanel ref="agentPanelRef" />
    </div>

    <!-- 独立输入组件（参考内嵌缩略图 + 提示词 + 工具/操作行） -->
    <InputComposer @send="onSend" />

    <!-- 手动模式下的高质量生成确认（非弹窗，写在界面里） -->
    <div v-if="state.pendingConfirm && !state.agentActive" class="manual-confirm">
      <span>质量「{{ state.quality }}」为 {{ state.steps }} 步，确认生成？</span>
      <n-button size="small" type="primary" @click="actions.confirmGenerate(true)">确认</n-button>
      <n-button size="small" quaternary @click="actions.confirmGenerate(false)">取消</n-button>
    </div>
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
/* agent / Manual 会话展开时：智能体/对话面板占据中部弹性高度，输入卡片固定在底部 */
.composer.agent-active, .composer.session {
  flex: 1 1 auto;
  min-height: 0;
  padding-top: 0;
}
/* 未开始对话（欢迎页）时：输入卡已很紧凑（参考为叠加牌堆不占高度），保持 visible 让扇形环绕可浮出卡片 */
.composer:not(.agent-active):not(.session) {
  min-height: 0;
  overflow: visible;
}
.agent-slot {
  width: min(860px, 100%);
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  margin-bottom: 10px;
}

.manual-confirm {
  width: min(860px, 100%);
  display: flex; align-items: center; gap: 10px;
  padding: 8px 6px 0; font-size: 12px; color: var(--text2);
}
</style>
