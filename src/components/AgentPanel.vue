<script setup>
import { ref, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { NButton, NIcon, NInput, NSpin, NTag } from 'naive-ui';
import { CloseOutline, SendOutline, SparklesOutline, CheckmarkOutline } from '@vicons/ionicons5';
import { state, actions } from '../store.js';
import { MODES } from '../config.js';

const emit = defineEmits(['close']);

// 一个对话 = 一个 pi session（放项目 agent/.pi/sessions/ 下），多轮共用同一 sessionId
const sessionId = 'con' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

const turns = ref([]);        // [{role:'user'|'assistant', content, thinking, result?}]
const procs = ref([]);        // 过程事件（执行过程展示）
const running = ref(false);
const phase = ref('idle');    // idle|thinking|asking|done|error
const errMsg = ref('');
const reply = ref('');
const bodyEl = ref(null);

function scroll() {
  nextTick(() => { const el = bodyEl.value; if (el) el.scrollTop = el.scrollHeight; });
}

function pushProc(t, text) {
  procs.value.push({ t, text: text || t });
  if (procs.value.length > 60) procs.value.splice(0, procs.value.length - 60);
}

function renderParts(parts) {
  if (!Array.isArray(parts)) return;
  let text = '', thinking = '';
  for (const p of parts) {
    const s = (p && p.text) || '';
    if (!s) continue;
    if (p.type === 'text') text += s;
    else thinking += s + '\n';   // thinking / reasoning 等推理过程
  }
  const cur = turns.value[turns.value.length - 1];
  if (!cur || cur.role !== 'assistant') {
    turns.value.push({ role: 'assistant', content: '', thinking: '' });
  }
  const a = turns.value[turns.value.length - 1];
  if (text) a.content = text;
  if (thinking) a.thinking = thinking.trim();
  scroll();
}

// 气泡内显示用：解析出的结果已由结果卡片结构化展示，JSON 原文不再重复显示；
// 流式过程中一旦开始输出 JSON，也只保留 JSON 之前的说明文字
function displayContent(t) {
  const s = String((t && t.content) || '');
  if (!s) return '';
  if (t.result) {
    const m = s.match(/\{[\s\S]*\}/);
    if (m) return (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).trim();
    return s;
  }
  if (s.trimStart().startsWith('{')) return '';   // 整条消息就是 JSON：流式中先留空，解析完出结果卡片
  const first = s.indexOf('{');
  if (first > 0) return s.slice(0, first).trimEnd();  // 前文 + 正在输出的 JSON：只保留前文
  return s;
}

function tryParse(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) return false;
  try {
    const o = JSON.parse(m[0]);
    if (o && MODES[o.mode]) {
      const questions = Array.isArray(o.questions) ? o.questions : [];
      const res = {
        mode: o.mode,
        prompt: String(o.optimized_prompt || ''),
        questions,
        notes: String(o.notes || '')
      };
      const cur = turns.value[turns.value.length - 1];
      if (cur && cur.role === 'assistant') cur.result = res;
      phase.value = questions.length ? 'asking' : 'done';
      pushProc('解析', `推荐模式 ${MODES[o.mode].label}，问题 ${questions.length} 个`);
      return true;
    }
  } catch (e) {}
  return false;
}

async function startTurn(content) {
  if (running.value) return;
  content = String(content || '').trim();
  if (!content) return;   // 空内容：不建气泡、不发起请求
  turns.value.push({ role: 'user', content });
  running.value = true;
  phase.value = 'thinking';
  errMsg.value = '';
  pushProc('start', '开始分析');
  scroll();

  const body = {
    sessionId,
    content,
    refs: state.refs.map(r => ({ name: r.name, kind: r.kind }))
  };
  try {
    const resp = await fetch('/api/agent/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!resp.ok || !resp.body) throw new Error('HTTP ' + resp.status);
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    let gotResult = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx); buf = buf.slice(idx + 2);
        const line = frame.startsWith('data:') ? frame.slice(5).trim() : '';
        if (!line) continue;
        let e; try { e = JSON.parse(line); } catch (_) { continue; }
        if (e.type === 'message_start' && e.message && e.message.role === 'assistant') {
          turns.value.push({ role: 'assistant', content: '', thinking: '' });
          pushProc('思考', '智能体开始输出…');
        } else if (e.type === 'message_update') {
          renderParts(e.assistantMessageEvent && e.assistantMessageEvent.message && e.assistantMessageEvent.message.content);
        } else if (e.type === 'message_end' && e.message && e.message.role === 'assistant') {
          renderParts(e.message.content);
          if (!gotResult) gotResult = tryParse(turns.value[turns.value.length - 1].content);
        } else if (e.type === 'turn_start') {
          pushProc('turn', '开始一轮');
        } else if (e.type === 'turn_end') {
          pushProc('turn', '该轮结束');
        } else if (e.type === 'agent_error') {
          errMsg.value = e.message || '智能体启动失败';
          phase.value = 'error';
        } else if (e.type === 'agent_start' || e.type === 'session' || e.type === 'agent_end' || e.type === 'agent_settled') {
          // 忽略/静默
        }
      }
      scroll();
    }
  } catch (e) {
    errMsg.value = String(e.message || e);
    phase.value = 'error';
  }
  running.value = false;
  if (phase.value === 'thinking') phase.value = 'done';
  scroll();
}

function sendReply() {
  const v = reply.value.trim();
  if (!v || running.value) return;
  reply.value = '';
  startTurn(v);
}

function retry() {
  const last = turns.value[turns.value.length - 1];
  const q = last && last.role === 'user' ? last.content : (state.prompt || '');
  turns.value.pop();
  startTurn(q);
}

function applyOnlyPrompt() {
  const r = currentResult();
  if (!r) return;
  if (r.prompt) state.prompt = r.prompt;
  emit('close');
  actions.toast('已应用优化后的提示词到输入框');
}
function applyAndGenerate() {
  const r = currentResult();
  if (!r) return;
  if (r.prompt) state.prompt = r.prompt;
  state.mode = r.mode;
  emit('close');
  actions.generate();
}
function currentResult() {
  const a = [...turns.value].reverse().find(t => t.role === 'assistant' && t.result);
  return a ? a.result : null;
}

// 供父组件（Composer 输入框发送）继续对话
function sendTurn(content) {
  startTurn(content);
}

onMounted(() => {
  startTurn(state.prompt || '');
});
onBeforeUnmount(() => {});

defineExpose({ running, sendTurn });
</script>

<template>
  <div class="agent-panel">
    <!-- 头部：标题 + 状态 + 关闭 -->
    <div class="agent-head">
      <n-icon :size="16" color="#38bdf8"><SparklesOutline /></n-icon>
      <b>Pi 智能体 · 提示词分析与模式建议</b>
      <span class="agent-sub">Qwen3.8-27B · {{ state.refs.length ? '已带参考' : '无参考' }}</span>
      <n-button quaternary circle size="small" class="agent-close" @click="emit('close')" title="收起对话">
        <n-icon :size="16" color="#9aa0ab"><CloseOutline /></n-icon>
      </n-button>
    </div>

    <!-- 对话区（ChatGPT 式，实时流式显示） -->
    <div ref="bodyEl" class="agent-body">
      <div v-for="(t, i) in turns" :key="i" class="msg">
        <!-- 用户消息：右对齐（ChatGPT 风格）；空内容不渲染，避免空白气泡 -->
        <div v-if="t.role === 'user' && t.content.trim()" class="msg-user">
          <div class="bubble user">{{ t.content }}</div>
        </div>
        <!-- 智能体消息：左对齐 -->
        <div v-else class="msg-ai">
          <div class="ai-box">
            <div v-if="t.thinking" class="think">
              <details open>
                <summary>🧠 推理过程（{{ t.thinking.length }} 字）</summary>
                <pre>{{ t.thinking }}</pre>
              </details>
            </div>
            <div v-if="displayContent(t)" class="bubble ai">{{ displayContent(t) }}</div>
            <!-- 尚无可见内容且仍在运行：显示 loading 图标；结束后仍无内容（纯 JSON）则不渲染，不出现空白气泡 -->
            <div v-else-if="running.value && i === turns.length - 1" class="bubble ai ai-loading">
              <NSpin size="small" /><span>思考中…</span>
            </div>

            <!-- 结果卡片 -->
            <div v-if="t.result" class="result-card">
              <div class="rc-row">
                <span class="rc-label">推荐模式</span>
                <n-tag size="small" :bordered="false" type="info">{{ MODES[t.result.mode].dit }} · {{ MODES[t.result.mode].label }}</n-tag>
                <span class="rc-task">{{ t.result.mode }}（{{ MODES[t.result.mode].task }}）</span>
              </div>
              <div class="rc-row">
                <span class="rc-label">优化后提示词</span>
                <div class="rc-prompt">{{ t.result.prompt }}</div>
              </div>
              <div v-if="t.result.questions && t.result.questions.length" class="rc-row">
                <span class="rc-label">需澄清</span>
                <ul class="rc-questions">
                  <li v-for="(q, qi) in t.result.questions" :key="qi">{{ q }}</li>
                </ul>
              </div>
              <div v-if="t.result.notes" class="rc-notes">{{ t.result.notes }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 执行过程（实时显示在对话流下方） -->
      <div v-if="running.value || procs.length" class="proc">
        <span class="proc-title">执行过程</span>
        <span v-if="running.value" class="proc-spin"><NSpin size="small" /> 分析中…</span>
        <div class="proc-chips">
          <span v-for="(p, i) in procs" :key="i" class="chip">{{ p.text }}</span>
        </div>
      </div>

      <div v-if="errMsg" class="agent-err">⚠️ {{ errMsg }}</div>
    </div>

    <!-- 底部操作区：澄清提问输入 / 应用按钮 / 重试 -->
    <div class="agent-foot">
      <template v-if="phase === 'asking'">
        <div class="ask-box">
          <n-input v-model:value="reply" type="textarea" :autosize="{ minRows: 1, maxRows: 3 }"
            placeholder="回答智能体的澄清问题，或补充你的想法…" @keydown.enter.exact.prevent="sendReply" />
          <n-button type="primary" :disabled="!reply.trim() || running.value" class="ask-send" @click="sendReply">
            <n-icon :size="16"><SendOutline /></n-icon>
          </n-button>
        </div>
      </template>
      <template v-else-if="phase === 'done' && currentResult()">
        <div class="done-btns">
          <n-button size="small" quaternary @click="applyOnlyPrompt">仅应用提示词</n-button>
          <n-button size="small" type="primary" @click="applyAndGenerate">
            <n-icon :size="15" style="margin-right:4px"><CheckmarkOutline /></n-icon>应用并生成
          </n-button>
        </div>
      </template>
      <template v-else-if="phase === 'error'">
        <n-button size="small" type="primary" @click="retry">重试</n-button>
      </template>
      <span v-else-if="phase === 'thinking'" class="foot-hint">智能体正在分析，请稍候…</span>
    </div>
  </div>
</template>

<style scoped>
.agent-panel {
  width: 100%; height: 100%;
  display: flex; flex-direction: column; min-height: 0;
  /* 去掉独立卡片感：无边框 / 无阴影 / 透明底，融入系统整体风格 */
  background: transparent; border: none; border-radius: 0;
  box-shadow: none; overflow: hidden;
}
.agent-head {
  display: flex; align-items: center; gap: 8px;
  padding: 4px 14px 10px; border-bottom: 1px solid #262931; flex: 0 0 auto;
}
.agent-head b { font-size: 13px; color: #f2f3f5; }
.agent-sub { font-size: 11px; color: #6a707c; margin-left: auto; }
.agent-close { margin-left: 2px; }

.agent-body {
  flex: 1 1 auto; overflow-y: auto; padding: 14px;
  display: flex; flex-direction: column; gap: 12px;
  scrollbar-width: thin; scrollbar-color: #3a4050 transparent;
}
.agent-body::-webkit-scrollbar { width: 6px; }
.agent-body::-webkit-scrollbar-thumb { background: #3a4050; border-radius: 3px; }

.msg { display: flex; flex-direction: column; gap: 6px; }
.msg-user { display: flex; justify-content: flex-end; }
.msg-ai { display: flex; align-items: flex-start; gap: 8px; }
.bubble {
  padding: 8px 12px; border-radius: 12px; font-size: 13px; line-height: 1.6;
  color: #dfe1e6; word-break: break-word; white-space: pre-wrap; max-width: 480px;
}
.bubble.user { background: #274a78; border: 1px solid #3461a0; border-top-right-radius: 3px; }
.bubble.ai { background: #171a21; border: 1px solid #23262f; border-top-left-radius: 3px; }
.bubble.ai-loading {
  display: inline-flex; align-items: center; gap: 8px;
  font-size: 12px; color: #7d838f; min-height: 34px;
}
.ai-box { display: flex; flex-direction: column; align-items: flex-start; max-width: 480px; }

.think { margin-bottom: 6px; width: 100%; }
.think summary { font-size: 11px; color: #7d838f; cursor: pointer; }
.think pre {
  font-size: 11px; line-height: 1.5; color: #8a909c; background: #0e1015;
  border: 1px solid #20232b; border-radius: 8px; padding: 8px; margin: 6px 0 0;
  max-height: 140px; overflow: auto; white-space: pre-wrap; word-break: break-word;
}

.result-card {
  margin-top: 8px; background: #10131a; border: 1px solid #232c3f; border-radius: 10px;
  padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; width: 100%;
}
.rc-row { display: flex; flex-direction: column; gap: 4px; }
.rc-label { font-size: 11px; color: #6a707c; }
.rc-prompt { font-size: 13px; color: #e8eaf0; line-height: 1.6; }
.rc-questions { margin: 0; padding-left: 18px; color: #c9d2e0; font-size: 13px; }
.rc-notes { font-size: 12px; color: #8a909c; border-top: 1px solid #1c2029; padding-top: 6px; }

.proc { display: flex; flex-direction: column; gap: 6px; }
.proc-title { font-size: 11px; color: #565b66; }
.proc-spin { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: #38bdf8; }
.proc-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip {
  font-size: 10px; color: #7d838f; background: #171a21; border: 1px solid #23262f;
  padding: 2px 7px; border-radius: 99px;
}
.agent-err { color: #f87171; font-size: 13px; }

.agent-foot {
  flex: 0 0 auto; padding: 10px 14px; border-top: 1px solid #262931;
  display: flex; align-items: center; justify-content: center; min-height: 48px;
}
.ask-box { display: flex; align-items: flex-end; gap: 8px; width: 100%; }
.ask-box :deep(.n-input) { flex: 1; }
.ask-send { flex: 0 0 auto; }
.done-btns { display: flex; gap: 10px; }
.foot-hint { font-size: 13px; color: #7d838f; }
</style>
