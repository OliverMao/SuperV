<script setup>
import { ref, nextTick, onMounted, onBeforeUnmount, computed } from 'vue';
import { NButton, NIcon } from 'naive-ui';
import { AddOutline, SparklesOutline } from '@vicons/ionicons5';
import { state, actions } from '../store.js';
import { MODES, RESOLUTIONS, QUALITIES, ASPECTS } from '../config.js';
import VideoThumb from './VideoThumb.vue';
import XgVideo from './XgVideo.vue';

// 一个对话 = 一个 pi session（放项目 agent/.pi/sessions/ 下），多轮共用同一 sessionId。
// 对话轮次持久化在 store（state.agentTurns），随会话一起存储/复原。
const turns = computed(() => state.agentTurns);
const procs = ref([]);        // 过程事件（执行过程展示，临时）
const running = ref(false);
const phase = ref('idle');    // idle|thinking|asking|done|error
const errMsg = ref('');
// 智能体方向的 loading 气泡：用户刚发送、还没等到真实回答产出时显示；
// 一旦智能体开始输出内容（或给出结果卡片），loading 消失、被真正回答替换
const showLoading = computed(() => {
  if (!running.value || !state.agentActive) return false;   // Manual 会话不用「导演思考」loading
  const arr = state.agentTurns;
  for (let i = arr.length - 1; i >= 0; i--) {
    const t = arr[i];
    if (t.role === 'assistant' && (String(t.content || '').trim() || t.result)) return false;  // 已有真实回答
    if (t.role === 'user') return true;                                                        // 最新用户消息后面还没有回答
  }
  return false;
});
const bodyEl = ref(null);
const viewVideo = ref('');   // 放大查看的当前视频 url
const viewRef = ref(null);   // 放大查看的当前参考 { kind, url, name }

// ---- 用户气泡内的参考展示：ChatGPT 式随消息附上；多个参考用资产页同源的堆叠卡 ----
const MAX_REFS = 5;                       // 参考气泡内最多展示的参考数（超出折叠为 +N）
const userRefs = (t) => ((t && t.refs) || []).slice(0, MAX_REFS);
const refsMore = (t) => Math.max(0, (((t && t.refs) || []).length) - MAX_REFS);
const kindLabel = (k) => k === 'video' ? '视频' : k === 'audio' ? '音频' : '图像';
// 展示 url：新建（blob）→ 本地；复原（仅缓存 id）→ 由缓存地址重建；都没有 → 空（占位）
const refUrl = (r) => (r && (r.url || (r.id ? '/api/refs/' + r.id : ''))) || '';
function openRef(r) {
  const url = refUrl(r);
  if (!url) return;
  viewRef.value = { kind: r.kind, url, name: r.name || '参考' };
}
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
  const cur = state.agentTurns[state.agentTurns.length - 1];
  if (!cur || cur.role !== 'assistant') {
    state.agentTurns.push({ role: 'assistant', content: '', thinking: '' });
  }
  const a = state.agentTurns[state.agentTurns.length - 1];
  if (text) a.content = text;
  if (thinking) a.thinking = thinking.trim();
  scroll();
}

// 气泡内显示用：解析出的结果已由结果卡片结构化展示，JSON 原文不再重复显示
function displayContent(t) {
  const s = String((t && t.content) || '');
  if (!s) return '';
  if (t.result) {
    const m = s.match(/\{[\s\S]*\}/);
    if (m) return (s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).trim();
    return s;
  }
  if (s.trimStart().startsWith('{')) return '';
  const first = s.indexOf('{');
  if (first > 0) return s.slice(0, first).trimEnd();
  return s;
}

// 解析智能体随方案给出的生成参数调整（config_changes）：只接受允许范围内的值，其余忽略；
// 兼容模型偶尔把参数直接放在 JSON 顶层（而非 config_changes 内）的情况。
function parseConfigChanges(o) {
  const c = (o && typeof o.config_changes === 'object' && o.config_changes) || {};
  const src = Object.assign({}, c);
  ['resolution', 'quality', 'steps', 'duration', 'aspect_ratio'].forEach(k => {
    if (src[k] === undefined && o && o[k] !== undefined) src[k] = o[k];
  });
  const out = {};
  if (src.resolution && RESOLUTIONS[src.resolution]) out.resolution = String(src.resolution);
  if (src.quality && QUALITIES[src.quality]) out.quality = String(src.quality);
  const steps = Number(src.steps);
  if (Number.isInteger(steps) && steps >= 1 && steps <= 150) out.steps = steps;
  if ([4, 5, 10, 15].includes(Number(src.duration))) out.duration = Number(src.duration);
  if (src.aspect_ratio && ASPECTS[src.aspect_ratio]) out.aspectRatio = String(src.aspect_ratio);
  return out;
}
// 把智能体要求修改的生成参数应用到配置栏（立即生效，无需用户手动操作选项）
function applyAgentConfig(res) {
  const ch = (res && res.configChanges) || {};
  const changed = [];
  if (ch.aspectRatio) { actions.setAspect(ch.aspectRatio); changed.push(`画幅 ${state.aspectRatio}`); }
  if (ch.resolution) { actions.setResolution(ch.resolution); changed.push(`分辨率 ${state.resolution}（${state.width}×${state.height}）`); }
  if (ch.quality) { actions.setQuality(ch.quality); changed.push(`质量 ${state.quality}·${state.steps}步`); }
  if (ch.steps) { state.steps = ch.steps; changed.push(`步数 ${state.steps}`); }
  if (ch.duration) { state.duration = ch.duration; changed.push(`时长 ${state.duration}s`); }
  if (changed.length) {
    pushProc('参数', '已按你的要求调整生成参数：' + changed.join('、'));
    actions.toast('智能体已调整生成参数：' + changed.join('、'));
  }
}
// 结果卡片展示用：把本次智能体修改过的参数数成一行摘要
function configSummary(ch) {
  if (!ch || !Object.keys(ch).length) return '';
  const parts = [];
  if (ch.resolution) parts.push(`分辨率 ${ch.resolution}`);
  if (ch.quality) parts.push(`质量 ${ch.quality}`);
  if (ch.steps) parts.push(`步数 ${ch.steps}`);
  if (ch.duration) parts.push(`时长 ${ch.duration}s`);
  if (ch.aspectRatio) parts.push(`画幅 ${ch.aspectRatio}`);
  return parts.join('、');
}

// 智能体指定的参考使用策略：undefined=全部使用；'none'=不用参考（纯文本）；数组=按参考名精确匹配子集。
// 名字匹配不上（模型偶发不列名/错名）时回退为 undefined（全部使用），避免生成为零参考而失败。
function parseRefSelection(v) {
  if (v === 'none') return 'none';
  if (Array.isArray(v)) {
    const names = new Set(state.refs.map(r => r.name));
    const arr = v.map(x => String(x || '').trim()).filter(n => names.has(n));
    return arr.length ? arr : undefined;
  }
  return undefined;   // 'all' / 省略 → 全部
}
// 结果卡片/过程展示：把智能体对参考的处置数成一行摘要
function refStrategySummary(res) {
  if (!res) return '';
  const parts = [];
  if (res.useGenerated) parts.push('使用上一步生成的成片作为参考');
  if (res.refSelection === 'none') parts.push('不使用任何参考（纯文本创作）');
  else if (Array.isArray(res.refSelection)) parts.push('仅使用部分参考：' + res.refSelection.join('、'));
  return parts.join('；');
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
        notes: String(o.notes || ''),
        configChanges: parseConfigChanges(o),   // 智能体按用户要求直接改生成参数
        depth: o.depth_video === true,           // 用户要求把参考视频加工成深度视频作引导参考
        refSelection: parseRefSelection(o.ref_selection),   // 智能体判断本轮用哪些已上传参考
        useGenerated: o.use_generated === true              // 智能体判断是否把上一步生成视频作为参考（链式创作）
      };
      const cur = state.agentTurns[state.agentTurns.length - 1];
      if (cur && cur.role === 'assistant') cur.result = res;
      // 生成参数调整立即可用（即使还有澄清问题也先改好，下一轮生成直接生效）
      if (Object.keys(res.configChanges).length) applyAgentConfig(res);
      phase.value = questions.length ? 'asking' : 'done';
      const refBrief = refStrategySummary(res);
      pushProc('解析', `推荐模式 ${MODES[o.mode].label}${res.depth ? '，含深度视频计划' : ''}${refBrief ? '，' + refBrief : ''}，问题 ${questions.length} 个`);
      // 智能体随方案一起给出的标题总结 → 更新当前对话标题（尊重用户手动命名）
      const t = String(o.title || '').trim();
      if (t) actions.applyAgentTitle(t);
      if (!questions.length) {
        if (res.depth) {
          // 智能体建议先生成参考视频的深度版本作为引导参考：等用户确认（用户同意）再调度
          pushProc('深度视频', '智能体建议生成深度视频作为引导参考（等待用户确认）');
          return true;
        }
        // 没有问题 → 直接用智能体的优化提示词与推荐模式生成（不再需要「应用并生成」按钮）
        autoGenerate(res);
      }
      return true;
    }
  } catch (e) {}
  return false;
}

async function startTurn(content) {
  if (running.value) return;
  content = String(content || '').trim();
  // 已记入对话（用户气泡快照）的参考 id：用于区分「本轮新附加的参考」与「历史参考」，避免气泡里重复叠堆
  const committedIds = () => {
    const s = new Set();
    for (const t of state.agentTurns) for (const r of (t.refs || [])) if (r.id) s.add(r.id);
    return s;
  };
  // 仅上传/附加了参考、没输入文字：把「新加入」的参考登记成一条无文字用户气泡（不发起智能体请求）；
  // 首轮或对话中途都可再附加参考，登记后出现在对话里，可供后续继续聊
  if (!content) {
    if (state.refs.length) {
      await actions.uploadRefs();
      const committed = committedIds();
      const turnRefs = state.refs
        .filter(r => !committed.has(r.id))
        .map(r => ({ id: r.id || '', name: r.name, kind: r.kind, url: r.url || '' }));
      if (turnRefs.length) {
        actions.ensureSession();
        state.agentTurns.push({ role: 'user', content: '', refs: turnRefs });
        actions.persistConversation();
        scroll();
        actions.toast('已记录参考，补充想法后即可继续创作');
      } else {
        actions.toast('参考已在对话中，请输入想法');
      }
    }
    return;
  }
  // 是否首轮：首轮不重复携带历史；其后的每一轮都把「完整对话」作为上下文传回智能体
  const isFirstTurn = state.agentTurns.length === 0;
  actions.ensureSession();               // 当前对话 + sessionId
  // 参考先上传到后端缓存拿稳定 id（幂等）；本轮只快照「新加入」的参考（已入对话的参考不重复出现在气泡里）
  await actions.uploadRefs();
  const committed = committedIds();
  const turnRefs = state.refs
    .filter(r => !committed.has(r.id))
    .map(r => ({ id: r.id || '', name: r.name, kind: r.kind, url: r.url || '' }));
  state.agentTurns.push({ role: 'user', content, refs: turnRefs });
  actions.persistConversation();         // 用户消息先落盘
  running.value = true;
  state.agentRunning = true;
  phase.value = 'thinking';
  errMsg.value = '';
  pushProc('start', '开始分析');
  scroll();

  // 完整对话上下文：全部轮次（不再截断），每轮附带该轮用户消息的参考（名称/类型，不含文件本体）；
  // 生成结果（视频 = 输出）不在这里出现——它不是下一步对话的输入
  const priorConversation = state.agentTurns
    .filter(t => t.content && String(t.content).trim())
    .map(t => ({
      role: t.role,
      content: t.content,
      refs: t.role === 'user' ? (t.refs || []).map(r => ({ name: r.name, kind: r.kind })) : []
    }));
  const body = {
    sessionId: state.agentSessionId,
    content,
    // 本对话启用的技能名（预设于 server/agent/skills）：服务端据此把技能规则注入系统提示词并挂载 pi skill
    skills: state.enabledSkills.slice(),
    // 把配置栏信息同步给智能体（时长 / 分辨率 / 画幅 / 质量 / 步数），它不得再问这些
    config: `时长 ${state.duration} 秒；分辨率 ${state.resolution}（${state.width}×${state.height}）；画幅比例 ${state.aspectRatio}；生成质量 ${state.quality}（${state.steps} 步）`,
    // 每轮都带上当前全部参考（名称/类型，不含文件），便于中途纠正模式意图（如「不是首图，是角色参考」）
    refs: state.refs.map(r => ({ name: r.name, kind: r.kind })),
    // 告知智能体「上一步生成的成片（可复用参考）」：链式创作（如先白模、后渲染）由智能体判断是否使用
    lastGenerated: state.lastGenRefId ? { hasRef: true, prompt: state.lastGenPrompt || '' } : null,
    // 首轮不重复带历史；续聊带上完整上下文（含每轮参考、不含生成输出视频）
    ...(isFirstTurn ? {} : { conversation: priorConversation })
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
          state.agentTurns.push({ role: 'assistant', content: '', thinking: '' });
          pushProc('思考', '智能体开始输出…');
        } else if (e.type === 'message_update') {
          renderParts(e.assistantMessageEvent && e.assistantMessageEvent.message && e.assistantMessageEvent.message.content);
        } else if (e.type === 'message_end' && e.message && e.message.role === 'assistant') {
          renderParts(e.message.content);
          if (!gotResult) gotResult = tryParse(state.agentTurns[state.agentTurns.length - 1].content);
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
  state.agentRunning = false;
  if (phase.value === 'thinking') phase.value = 'done';
  actions.persistConversation();         // 整轮结束统一落盘（含对话结果）
  scroll();
}

function retry() {
  const last = state.agentTurns[state.agentTurns.length - 1];
  const q = last && last.role === 'user' ? last.content : (state.prompt || '');
  state.agentTurns.pop();
  startTurn(q);
}

function autoGenerate(res) {
  if (!res) return;
  state.mode = res.mode || state.mode;
  pushProc('生成', `按智能体方案直接生成（${MODES[res.mode] ? MODES[res.mode].label : ''}）`);
  if (res.prompt) {
    // 锚定当前这条智能体回复：生成结果作为该条消息的一部分显示在对话里
    const anchor = state.agentTurns[state.agentTurns.length - 1];
    actions.generate(res.prompt, anchor, false, {
      refSelection: res.refSelection,
      useGenerated: res.useGenerated
    });
  } else actions.toast('智能体未给出可用的优化提示词，可直接在下方继续对话');
}
// ---- 深度视频（DA3 工具）：智能体建议生成 → 用户确认后调度；完成后可加入参考引导后续生成 ----
function doDepth() {
  if (state.depthGenerating) return;
  actions.depthGenerate();   // 简单契约：DA3 深度处理，输出原始视频（帧率与原始一致）
}
function skipDepth() {
  const cur = currentResult();
  if (cur) cur.depth = false;   // 用户选择跳过，卡片收起
}
function useDepthRef() {
  actions.clearDepth();         // 收起卡片
}
function attachDepthRef(andGen) {
  const ok = actions.addDepthRef();
  if (!ok) return;
  if (andGen) {
    // 深度视频已加入参考（kind=video）→ 直接按智能体已给出的方案引导生成
    const cur = currentResult();
    if (cur && cur.prompt) autoGenerate(cur);
  }
  state.depthReady = null;      // 卡片收起
}
function depthPct() {
  const p = state.depthTask && state.depthTask.progress;
  return Number.isFinite(Number(p)) ? Math.round(Number(p) * 100) : 0;
}
function currentResult() {
  const arr = state.agentTurns;
  for (let i = arr.length - 1; i >= 0; i--) {
    const t = arr[i];
    if (t.role === 'assistant' && t.result) return t.result;
  }
  return null;
}
// 底部状态条只在「确有可提示内容」时渲染，避免空闲/完成时白占一行高度：
// 有澄清问题待答 / 出错可重试 / 智能体分析中 / 视频生成中
const footVisible = computed(() => {
  if (!state.agentActive) return false;
  if (phase.value === 'asking' && currentResult()) return true;
  if (phase.value === 'error') return true;
  if (running.value || state.generating) return true;
  return false;
});
// 点击预览 → 放大查看（播放器）；同时同步选中状态
function openVideo(v) {
  if (!v || !v.url) return;
  viewVideo.value = v.url;
  actions.showResult(v.url, v.meta);
}
function onKey(e) {
  if (e.key === 'Escape') {
    if (viewRef.value) viewRef.value = null;
    else if (viewVideo.value) viewVideo.value = '';
  }
}
// 供父组件（Composer 输入框发送）继续对话
function sendTurn(content) {
  startTurn(content);
}

onMounted(() => {
  actions.ensureSession();
  window.addEventListener('keydown', onKey);
  if (!state.agentTurns.length) {
    // 智能体对话面板挂载时（首次进入 Agent）：自动消费底部常驻输入开始首轮；
    // 只附加了参考、没打字 → 仅登记参考气泡（不发起智能体请求）
    if (state.agentActive) {
      if (state.prompt.trim()) {
        const v = state.prompt.trim();
        state.prompt = '';               // 交棒给上方对话线程，不留在底部输入框
        startTurn(v);
      } else if (state.refs.length) {
        startTurn('');
      }
    }
  } else {
    pushProc('restore', `已复原该对话（${state.agentTurns.length} 条消息）`);
    if (currentResult()) phase.value = 'done';   // 复原到已出方案的对话
  }
  scroll();                                      // 加载/还原后直接定位到对话最底部
  setTimeout(scroll, 150);                       // 视频等元素加载后再次落到最底
});
onBeforeUnmount(() => { window.removeEventListener('keydown', onKey); });

defineExpose({ running, sendTurn });
</script>

<template>
  <div class="agent-panel">
    <!-- 头部：标题 + 状态 + 关闭 -->
    <div class="agent-head">
      <n-icon :size="16" color="var(--accent)"><SparklesOutline /></n-icon>
      <b>{{ state.agentActive ? '棱镜 Agent' : '生成记录' }}</b>
      <span class="agent-sub">· {{ state.refs.length ? '已带参考' : '无参考' }}{{ state.agentActive ? '' : ' · Manual' }}</span>
      <n-button quaternary circle size="small" class="agent-close" @click="actions.newChat()" title="新对话">
        <n-icon :size="16" color="var(--accent)"><AddOutline /></n-icon>
      </n-button>
    </div>

    <!-- 已启用的技能（前端选中智能体可调用哪些 skill） -->
    <div v-if="state.enabledSkills.length" class="agent-skills">
      <span class="ags-label">技能</span>
      <span v-for="(s, si) in state.enabledSkills" :key="s" class="ags-chip">{{ s }}</span>
    </div>

    <!-- 对话区（ChatGPT 式，实时流式显示） -->
    <div ref="bodyEl" class="agent-body">
      <div v-for="(t, i) in state.agentTurns" :key="i" class="msg">
        <!-- 用户消息：右对齐（ChatGPT 风格）；空内容不渲染，避免空白气泡。
             有参考时把参考快照附进气泡（ChatGPT 式）；多个参考用资产页同源的堆叠卡 -->
        <!-- 用户消息：右对齐；参考与文字分离为两个气泡，参考气泡在上方，文字气泡在下方 -->
        <div v-if="t.role === 'user' && (t.content.trim() || userRefs(t).length)" class="msg-user">
          <!-- 参考气泡（在上方）：一排缩略图，横向排列、超出换行，点击放大 -->
          <div v-if="userRefs(t).length" class="bubble user refs-bubble">
            <div
              v-for="(r, ri) in userRefs(t)"
              :key="(r.id || r.name || r.kind) + '-' + ri"
              class="uref"
              :title="'点击查看：' + (r.name || kindLabel(r.kind))"
              @click="openRef(r)"
            >
              <img v-if="r.kind === 'image' && refUrl(r)" :src="refUrl(r)" alt="" />
              <VideoThumb v-else-if="r.kind === 'video' && refUrl(r)" :url="refUrl(r)" />
              <div v-else-if="r.kind === 'audio'" class="uref-icon">🎵</div>
              <div v-else class="uref-icon">{{ kindLabel(r.kind) }}</div>
              <span class="uref-badge">{{ kindLabel(r.kind) }}</span>
            </div>
            <div v-if="refsMore(t)" class="uref-more" :title="'还有 ' + refsMore(t) + ' 个参考'">+{{ refsMore(t) }}</div>
          </div>
          <!-- 文字气泡（在下方）；空文本不渲染，避免空白气泡 -->
          <div v-if="t.content.trim()" class="bubble user">{{ t.content }}</div>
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

            <!-- 结果卡片 -->
            <div v-if="t.result" class="result-card">
              <div class="rc-row">
                <span class="rc-label">生成</span>
                <div class="rc-prompt">{{ t.result.prompt }}</div>
              </div>
              <div v-if="t.result.questions && t.result.questions.length" class="rc-row">
                <span class="rc-label">需澄清</span>
                <ul class="rc-questions">
                  <li v-for="(q, qi) in t.result.questions" :key="qi">{{ q }}</li>
                </ul>
              </div>
              <div v-if="t.result.notes" class="rc-notes">{{ t.result.notes }}</div>
              <!-- 智能体按用户要求自动调整的生成参数：一眼可见改动内容，无需手动去配置栏找 -->
              <div v-if="configSummary(t.result.configChanges)" class="rc-row rc-config">
                <span class="rc-label">⚙ 参数已调整</span>
                <div class="rc-prompt rc-config-val">{{ configSummary(t.result.configChanges) }}</div>
              </div>
              <!-- 智能体判断的参考策略：用哪些上传参考 / 是否串联上一步生成视频（链式创作） -->
              <div v-if="refStrategySummary(t.result)" class="rc-row rc-config">
                <span class="rc-label">↳ 参考策略</span>
                <div class="rc-prompt rc-config-val">{{ refStrategySummary(t.result) }}</div>
              </div>
            </div>

            <!-- 深度视频（DA3 工具）：智能体建议生成引导参考 → 用户确认后调度 → 轮询进度 → 完成后可加入参考 -->
            <div v-if="t.result && t.result.depth && !state.depthGenerating && !state.depthReady" class="depth-card">
              <div class="depth-title">🎞️ 智能体建议：先对参考视频做 DA3 深度处理（<b>输出原始视频，帧率与原始一致</b>），作为后续引导生成的参考</div>
              <div class="depth-btns">
                <n-button size="small" type="primary" :disabled="state.depthGenerating" @click="doDepth">同意 · 开始深度处理</n-button>
                <n-button size="small" quaternary @click="skipDepth">跳过</n-button>
              </div>
              <div class="depth-tip">生成后经你确认加入参考，即作为视频/混合模式的引导参考参与后续生成。上游服务异步处理，任务可在后台继续进行。</div>
            </div>
            <div v-if="state.depthGenerating" class="depth-card depth-running">
              <div class="depth-title">
                🎞️ DA3 深度处理中…
                <span class="depth-st" :class="'st-' + (state.depthTask && state.depthTask.status)">{{ state.depthTask && state.depthTask.status }}</span>
              </div>
              <div class="depth-bar">
                <div class="depth-bar-fill" :style="{ width: depthPct() + '%' }"></div>
              </div>
              <div class="depth-msg">{{ (state.depthTask && state.depthTask.message) || '已等待…' }}（{{ depthPct() }}%）</div>
              <div v-if="state.depthReady" class="depth-tip">✅ 处理完成，可在生成完成后立即作为参考。</div>
            </div>
            <div v-if="state.depthReady && !state.depthGenerating" class="depth-card depth-done">
              <div class="depth-title">✅ 深度处理完成 · 输出原始视频（<b>{{ state.depthReady.ref_name }}</b>，帧率与原始一致）</div>
              <div v-if="state.depthReady.outputUrl" class="depth-preview" title="深度视频预览" @click="openVideo({ url: state.depthReady.outputUrl })">
                <VideoThumb :url="state.depthReady.outputUrl" class="depth-video" />
                <span class="depth-play">▶</span>
              </div>
              <div class="depth-btns">
                <n-button size="small" type="primary" @click="attachDepthRef(true)">加入参考 · 按方案引导生成</n-button>
                <n-button size="small" secondary @click="attachDepthRef(false)">仅加入参考</n-button>
                <n-button size="small" quaternary @click="useDepthRef">忽略</n-button>
              </div>
              <div class="depth-tip">「按方案引导生成」：把深度视频加入参考后，立即用智能体本轮优化好的提示词生成（mode 自动判定为 video / mixed，深度视频即为引导参考）。若想补充说明，点「仅加入参考」，稍后在输入框继续对话。</div>
            </div>

              <!-- 生成失败（参考缺失 / 请求错误等）：可见化的可行动提示，不再只是被忽略的 toast -->
              <div v-if="t.error" class="gen-error">⚠️ {{ t.error }}</div>

              <!-- 生成结果视频：100px 高的小预览，点击放大查看/播放 -->
              <div
              v-if="t.video"
              class="gen-item"
              :class="{ active: state.resultVideoUrl === t.video.url }"
              :title="'点击放大查看 ▶ ' + t.video.meta"
              @click="openVideo(t.video)"
            >
              <VideoThumb :url="t.video.url" :poster="t.video.poster" class="gen-video" />
              <span class="gen-play">▶</span>
              <div class="gen-meta">{{ t.video.meta }}</div>
            </div>
          </div>
        </div>
      </div>

      <!-- 智能体方向的加载气泡：用户发送后、回答产出前显示，回答开始/完成后消失 -->
      <div v-if="showLoading" class="msg msg-ai">
        <div class="ai-box">
          <div class="bubble ai bubble-ai-loading">
            <span class="ldot"></span><span class="ldot"></span><span class="ldot"></span>
            <span class="loading-text">导演思考中…</span>
          </div>
        </div>
      </div>

      <div v-if="errMsg" class="agent-err">⚠️ {{ errMsg }}</div>

      <!-- 生成进度：SSE 实时状态（不占结果堆） -->
      <div v-if="state.generating" class="gen-running">
        <span>正在生成视频{{ state.progressText ? ' · ' + state.progressText : '…' }}</span>
      </div>

      <!-- 高质量生成的确认：写在聊天里（前端显示，不落库） -->
      <div v-if="state.pendingConfirm" class="confirm-card">
        <div class="confirm-body">
          质量档位「{{ state.quality }}」为 {{ state.steps }} 步（高于默认 5 步），生成会更慢、更耗资源。确认生成吗？
        </div>
        <div class="confirm-btns">
          <n-button size="small" type="primary" @click="actions.confirmGenerate(true)">确认生成</n-button>
          <n-button size="small" quaternary @click="actions.confirmGenerate(false)">取消</n-button>
        </div>
      </div>
    </div>

    <!-- 底部状态条（不含输入框：Agent / Manual 统一用底部常驻输入条）。仅在确有状态提示时显示，空闲不占位 -->
    <div v-if="footVisible" class="agent-foot">
      <div class="foot-actions">
        <template v-if="phase === 'asking' && currentResult()">
          <span class="ask-hint">✋ 有 {{ (currentResult().questions || []).length }} 个澄清问题待回答，在下方输入框回复即可继续</span>
        </template>
        <template v-else-if="phase === 'error'">
          <n-button size="small" type="primary" @click="retry">重试</n-button>
        </template>
        <span v-else-if="running" class="foot-hint">分析中…</span>
        <span v-else-if="state.generating" class="foot-hint">正在生成视频…</span>
      </div>
    </div>

    <!-- 视频放大查看（100px 预览点击后全屏播放） -->
    <div v-if="viewVideo" class="video-modal" @click.self="viewVideo = ''">
      <div class="video-modal-box">
        <XgVideo :url="viewVideo" autoplay class="video-modal-video" />
        <button class="video-modal-close" title="关闭 (Esc)" @click="viewVideo = ''">✕</button>
      </div>
    </div>

    <!-- 参考放大查看（气泡内参考卡点击后弹出）：图像 / 视频 / 音频 -->
    <div v-if="viewRef" class="video-modal" @click.self="viewRef = null">
      <div class="video-modal-box">
        <img v-if="viewRef.kind === 'image'" :src="viewRef.url" class="video-modal-video ref-modal-img" />
        <XgVideo v-else-if="viewRef.kind === 'video'" :url="viewRef.url" autoplay class="video-modal-video" />
        <div v-else class="ref-modal-audio">
          <div class="ref-modal-name">🎵 {{ viewRef.name }}</div>
          <audio :src="viewRef.url" controls autoplay></audio>
        </div>
        <button class="video-modal-close" title="关闭 (Esc)" @click="viewRef = null">✕</button>
      </div>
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
  padding: 4px 24px 10px; border-bottom: 1px solid var(--border); flex: 0 0 auto;
}
.agent-head b { font-size: 13px; color: var(--text1); font-weight: 700; line-height: 1; }
.agent-sub { font-size: 11px; color: var(--text5); align-self: center; line-height: 1; }
.agent-close { margin-left: auto; align-self: center; }

/* 已启用技能标签行 */
.agent-skills {
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  padding: 6px 24px 8px; border-bottom: 1px solid var(--border); flex: 0 0 auto;
}
.ags-label { font-size: 11px; color: var(--text5); }
.ags-chip {
  font-size: 11px; line-height: 18px; padding: 0 9px; border-radius: 99px;
  color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent);
  border: 1px solid var(--accent-border);
}

.agent-body {
  flex: 1 1 auto; overflow-y: auto; padding: 18px 24px;
  display: flex; flex-direction: column; gap: 12px;
  scrollbar-width: thin; scrollbar-color: var(--scrollbar) transparent;
}
.agent-body::-webkit-scrollbar { width: 6px; }
.agent-body::-webkit-scrollbar-thumb { background: var(--scrollbar); border-radius: 3px; }

.msg { display: flex; flex-direction: column; gap: 6px; }
.msg-user { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }   /* 参考气泡在上、文字气泡在下，均右对齐 */
.msg-ai { display: flex; align-items: flex-start; gap: 8px; }
.bubble {
  padding: 8px 12px; border-radius: 12px; font-size: 13px; line-height: 1.6;
  color: var(--text2); word-break: break-word; white-space: pre-wrap; max-width: 760px;
}
.bubble.user { background: var(--chat-user-bg); border: 1px solid var(--chat-user-border); border-top-right-radius: 3px; }
.bubble.ai { background: var(--surface-hover); border: 1px solid var(--border-soft); border-top-left-radius: 3px; }

/* 用户参考气泡（在上方）：一排缩略图，横向排列、超出换行；参考与文字分离 */
.refs-bubble { display: flex; flex-wrap: wrap; gap: 6px; padding: 8px; max-width: 420px; }
.uref {
  position: relative; flex: 0 0 56px;
  width: 56px; height: 56px; border-radius: 9px; overflow: hidden;
  background: var(--black); border: 1px solid var(--border);
  cursor: zoom-in;
}
.uref img, .uref video { width: 100%; height: 100%; object-fit: cover; display: block; }
.uref:hover { border-color: var(--accent); }
.uref-icon {
  width: 100%; height: 100%; display: flex; align-items: center; justify-content: center;
  font-size: 22px; color: var(--text4);
  background: linear-gradient(135deg, var(--surface2), var(--surface3));
}
.uref-more {
  flex: 0 0 56px; width: 56px; height: 56px; border-radius: 9px;
  display: flex; align-items: center; justify-content: center;
  font-size: 14px; font-weight: 700; color: var(--text3);
  background: var(--surface-hover); border: 1px dashed var(--border);
}
.uref-badge {
  position: absolute; left: 2px; bottom: 2px;
  background: color-mix(in srgb, var(--black) 62%, transparent); color: var(--white);
  font-size: 9px; line-height: 14px; padding: 0 5px; border-radius: 4px; pointer-events: none;
}
/* 参考放大弹窗：图像 / 音频 */
.ref-modal-img { object-fit: contain; background: var(--black); }
.ref-modal-audio {
  display: flex; flex-direction: column; align-items: center; gap: 14px;
  background: var(--surface3); border: 1px solid var(--border); border-radius: 12px;
  padding: 28px 20px;
}
.ref-modal-name { font-size: 13px; color: var(--text2); word-break: break-all; max-width: 70vw; text-align: center; }
.ref-modal-audio audio { width: 100%; }
.bubble-ai-loading {
  display: inline-flex; align-items: center; gap: 8px;
  font-size: 12px; color: var(--text4); min-height: 34px;
}
.loading-text { font-size: 12px; color: var(--text4); }
.ldot {
  width: 6px; height: 6px; border-radius: 50%; background: var(--accent); opacity: .45;
  animation: ldot 1.2s ease-in-out infinite;
}
.ldot:nth-child(2) { animation-delay: .15s; }
.ldot:nth-child(3) { animation-delay: .3s; }
@keyframes ldot {
  0%, 80%, 100% { transform: translateY(0); opacity: .4; }
  40% { transform: translateY(-5px); opacity: 1; }
}
.ai-box { display: flex; flex-direction: column; align-items: flex-start; max-width: 760px; }

.think { margin-bottom: 6px; width: 100%; }
.think summary { font-size: 11px; color: var(--text4); cursor: pointer; }
.think pre {
  font-size: 11px; line-height: 1.5; color: var(--text4); background: var(--bg-deep);
  border: 1px solid var(--border-soft); border-radius: 8px; padding: 8px; margin: 6px 0 0;
  max-height: 140px; overflow: auto; white-space: pre-wrap; word-break: break-word;
}

.result-card {
  margin-top: 14px; background: var(--surface3); border: 1px solid var(--border-soft); border-radius: 10px;
  padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; width: 100%;
}
.rc-row { display: flex; flex-direction: column; gap: 4px; }
.rc-label { font-size: 11px; color: var(--text5); }
.rc-prompt { font-size: 13px; color: var(--text2); line-height: 1.6; }
.rc-questions { margin: 0; padding-left: 18px; color: var(--text3); font-size: 13px; }
.rc-notes { font-size: 12px; color: var(--text4); border-top: 1px solid var(--border-inner); padding-top: 6px; }
.rc-config { border-top: 1px solid var(--border-inner); padding-top: 6px; }
.rc-config .rc-config-val { color: var(--accent); font-size: 12px; }

/* 深度视频（DA3）卡片：智能体建议 → 用户确认 → 轮询进度 → 加入参考 */
.depth-card {
  margin-top: 14px; background: var(--surface3); border: 1px solid var(--border-soft); border-radius: 10px;
  padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; width: 100%;
}
.depth-card.depth-running { border-color: var(--accent-border); }
.depth-card.depth-done { border-color: color-mix(in srgb, var(--success) 40%, var(--border-soft)); }
.depth-title { font-size: 13px; color: var(--text2); line-height: 1.6; }
.depth-st { font-size: 11px; padding: 1px 7px; border-radius: 99px; color: var(--text4); background: var(--surface-hover); }
.depth-st.st-done { color: var(--success); }
.depth-st.st-error { color: var(--danger); }
.depth-btns { display: flex; gap: 10px; }
.depth-tip { font-size: 11px; color: var(--text5); line-height: 1.6; }
.depth-bar { height: 6px; border-radius: 3px; background: var(--surface2); overflow: hidden; }
.depth-bar-fill {
  height: 100%; border-radius: 3px; transition: width .4s ease;
  background: linear-gradient(90deg, color-mix(in srgb, var(--accent) 60%, transparent), var(--accent));
}
.depth-msg { font-size: 12px; color: var(--text4); }
.depth-preview { position: relative; cursor: pointer; border-radius: 8px; overflow: hidden; }
.depth-preview :deep(.vthumb) { max-height: 90px; border-radius: 6px; object-fit: contain; }
.depth-play {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  font-size: 20px; color: color-mix(in srgb, var(--white) 90%, transparent);
  text-shadow: 0 1px 5px color-mix(in srgb, var(--black) 70%, transparent); pointer-events: none;
}

.proc { display: flex; flex-direction: column; gap: 6px; }
.proc-title { font-size: 11px; color: var(--text6); }
.proc-spin { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--accent); }
.proc-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.chip {
  font-size: 10px; color: var(--text4); background: var(--surface-hover); border: 1px solid var(--border-soft);
  padding: 2px 7px; border-radius: 99px;
}
.agent-err { color: var(--danger); font-size: 13px; }

.agent-foot {
  flex: 0 0 auto; padding: 10px 24px; border-top: 1px solid var(--border);
  display: flex; flex-direction: column; align-items: stretch; gap: 8px; min-height: 48px;
}
.foot-actions {
  width: 100%; display: flex; align-items: center; justify-content: center; min-height: 20px;
}
.ask-hint { font-size: 12px; color: var(--accent); }
.gen-running { font-size: 12px; color: var(--accent); }
.confirm-card {
  background: var(--surface3); border: 1px solid var(--border-soft); border-radius: 10px;
  padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;
}
.confirm-body { font-size: 13px; color: var(--text2); line-height: 1.6; }
.confirm-btns { display: flex; gap: 10px; }
.gen-results { display: flex; flex-direction: column; gap: 10px; }
.gen-title { font-size: 11px; color: var(--text6); }
.gen-item {
  position: relative;
  margin-top: 14px;
  background: var(--surface3); border: 1px solid var(--border-soft); border-radius: 10px; padding: 8px; cursor: pointer;
}
.gen-item.active { border-color: var(--accent); }
.gen-video {
  width: 100%; max-height: 100px;                 /* 小预览：最大高度 100px，避免占用画面过大 */
  border-radius: 6px; background: var(--black); display: block;
  object-fit: contain; cursor: zoom-in;
}
.gen-item :deep(.vthumb) { max-height: 100px; border-radius: 6px; object-fit: contain; cursor: zoom-in; }
.gen-play {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  font-size: 24px; color: color-mix(in srgb, var(--white) 90%, transparent); text-shadow: 0 1px 5px color-mix(in srgb, var(--black) 70%, transparent);
  pointer-events: none;
}
.gen-meta { font-size: 11px; color: var(--text4); margin-top: 6px; word-break: break-all; }
/* 生成失败提示（参考缺失 / 请求错误等）：与结果卡片同级的可见化错误 */
.gen-error {
  margin-top: 10px; padding: 8px 12px; border-radius: 8px; width: 100%;
  font-size: 12px; line-height: 1.6; color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, var(--surface3));
  border: 1px solid color-mix(in srgb, var(--danger) 35%, var(--border-soft));
}
.video-modal {
  position: fixed; inset: 0; z-index: 1000;
  background: color-mix(in srgb, var(--black) 82%, transparent); display: flex; align-items: center; justify-content: center;
}
.video-modal-box { position: relative; width: min(900px, 94vw); }
.video-modal-video { width: 100%; max-height: 86vh; border-radius: 10px; background: var(--black); display: block; }
.video-modal-close {
  position: absolute; top: -40px; right: 0; width: 32px; height: 32px;
  border: none; border-radius: 8px; background: color-mix(in srgb, var(--white) 14%, transparent); color: var(--white);
  font-size: 14px; cursor: pointer;
}
.video-modal-close:hover { background: color-mix(in srgb, var(--white) 28%, transparent); }
.done-btns { display: flex; gap: 10px; }
.foot-hint { font-size: 13px; color: var(--text4); }
</style>
