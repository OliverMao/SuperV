import { reactive } from 'vue';
import { MODES, MODE_ORDER, RESOLUTIONS, QUALITIES, ASPECTS, computeSize, REF_LIMITS } from './config.js';
import { message } from './naive.js';

// ===== 历史对话：后端（server/）为唯一数据源 =====
const HISTORY_API = '/api/conversations';
const LEGACY_CONV_KEY = 'h3-web.conversations.v1';   // 旧版 localStorage key，仅用于一次性迁移
const ACTIVE_CONV_KEY = 'h3-web.active-conv.v1';     // 最近活跃对话 id（刷新/重登后自动复原现场）

// ===== 用户系统：token/用户信息存 localStorage，启动时向后端校验恢复 =====
const AUTH_TOKEN_KEY = 'h3-web.auth.token';
const AUTH_USER_KEY = 'h3-web.auth.user';

async function apiAuth(path, body) {
  const resp = await fetch('/api/auth/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {})
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error((data && data.error) || 'HTTP ' + resp.status);
  return data;
}
async function apiMe(token) {
  const resp = await fetch('/api/auth/me', {
    method: 'GET',
    headers: { authorization: 'Bearer ' + token }
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error((data && data.error) || 'HTTP ' + resp.status);
  return data;
}

async function apiList() {
  const resp = await fetch(HISTORY_API, {
    method: 'GET',
    headers: { authorization: 'Bearer ' + state.token }
  });
  if (resp.status === 401) throw new Error('AUTH_REQUIRED');   // 未登录/过期：调用方清空登录态
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  return resp.json();
}
// 拉取单条完整对话（列表接口只回摘要，点击时才取明细并渲染）
async function apiGet(id) {
  const resp = await fetch(HISTORY_API + '/' + encodeURIComponent(id), {
    method: 'GET',
    headers: { authorization: 'Bearer ' + state.token }
  });
  if (resp.status === 401) throw new Error('AUTH_REQUIRED');
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  return resp.json();
}
async function apiUpsert(conv) {
  const resp = await fetch(HISTORY_API + '/' + encodeURIComponent(conv.id), {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token },
    body: JSON.stringify(conv)
  });
  if (resp.status === 401) throw new Error('AUTH_REQUIRED');
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
}
async function apiDelete(id) {
  const resp = await fetch(HISTORY_API + '/' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { authorization: 'Bearer ' + state.token }
  });
  if (resp.status === 401) throw new Error('AUTH_REQUIRED');
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
}
async function apiClear() {
  const resp = await fetch(HISTORY_API, {
    method: 'DELETE',
    headers: { authorization: 'Bearer ' + state.token }
  });
  if (resp.status === 401) throw new Error('AUTH_REQUIRED');
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
}

// 保存动作：本地即时生效 + 防抖同步到后端（避免智能体流式期间高频请求）
let syncTimer = null;
let syncTargetId = null;
function queueServerSync(id) {
  syncTargetId = id;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(async () => {
    const c = state.conversations.find(x => x.id === syncTargetId);
    if (c) { try { await apiUpsert(c); } catch (_) {} }
  }, 300);
}
const submitDelete = (id) => { apiDelete(id).catch(() => {}); };
const submitClear = () => { apiClear().catch(() => {}); };

// 冲刷未落盘保存：清掉防抖计时器、立即把最近一次待同步的对话 PUT 到后端。
// 在「页面刷新/关闭/切后台」瞬间调用，避免卡在 300ms 防抖窗口内导致最新生成结果丢失。
function flushServerSync() {
  if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
  const c = syncTargetId ? state.conversations.find(x => x.id === syncTargetId) : null;
  if (c) { apiUpsert(c).catch(() => {}); }
}
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushServerSync);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushServerSync();
  });
}

// 一次性迁移：旧版 localStorage 数据上传到后端后清掉
async function migrateLegacy() {
  let legacy = [];
  try {
    const raw = localStorage.getItem(LEGACY_CONV_KEY);
    legacy = raw ? JSON.parse(raw) : [];
  } catch (_) { return; }
  if (!Array.isArray(legacy) || !legacy.length) return;
  const add = legacy.filter(l => l && l.id && !state.conversations.some(c => c.id === l.id));
  for (const c of add) {
    try { await apiUpsert(c); } catch (_) {}
    state.conversations.push(c);
  }
  state.conversations.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  try { localStorage.removeItem(LEGACY_CONV_KEY); } catch (_) {}
}

function convUid() {
  return 'conv_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
// 记录最近活跃对话 id（localStorage）：刷新/重登后自动复原，避免落地空白页
function rememberActiveConv(id) {
  try { localStorage.setItem(ACTIVE_CONV_KEY, id || ''); } catch (_) {}
}
function titleFromPrompt(p) {
  // 手动模式标题：清洗后取输入前 10 个字符为标题
  const s = String(p || '').replace(/\s+/g, ' ').trim();
  if (!s) return '未命名对话';
  const cut = 10;
  return s.length > cut ? s.slice(0, cut) + '…' : s;
}
// 元信息里的「质量档」：步数与预设档对应时显示档名（快速/中等质量/最高质量），
// 非预设步数（如 agent 直接改步数）则回退显示当前选择的档位
function qualityLabel() {
  const hit = Object.entries(QUALITIES).find(([, s]) => s === state.steps);
  return (hit && hit[0]) || state.quality;
}
function snapshotParams() {
  return {
    resolution: state.resolution, aspectRatio: state.aspectRatio, quality: state.quality,
    duration: state.duration, width: state.width, height: state.height,
    seed: state.seed, steps: state.steps, flowShift: state.flowShift, audioFlowShift: state.audioFlowShift,
    modeAuto: state.modeAuto,   // 生成模式手动/自动状态，随会话一起复原
    skills: state.enabledSkills.slice()   // 本对话启用的智能体技能（随会话一起复原）
  };
}
function snapshotRefs() {
  return state.refs.map(r => ({ name: r.name, kind: r.kind, id: r.id || '' }));
}

// 把尚未上传到后端缓存的参考文件传上去（拿 id，供生成复用 & 对话复原），失败则置空 id
async function uploadRefFiles(refs) {
  const pending = refs.filter(r => !r.id && r.file);
  await Promise.all(pending.map(async (r) => {
    try {
      const resp = await fetch('/api/refs', {
        method: 'POST',
        headers: {
          'content-type': r.file.type || 'application/octet-stream',
          'x-file-name': encodeURIComponent(r.name || 'ref'),
          'x-file-kind': r.kind || 'image',
          'x-session': state.convId || ''          // 会话：OSS 对象键按 kagent/session-<sid>/ref 分目录
        },
        body: r.file
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      r.id = (data && data.id) || '';
    } catch (_) { r.id = ''; }
  }));
  return refs.every(r => !r.file || Boolean(r.id));
}

function revokeRefUrl(r) {   // 仅撤销本地 blob URL；后端缓存地址 /api/refs/... 不回收
  if (r && r.url && r.url.startsWith('blob:')) {
    try { URL.revokeObjectURL(r.url); } catch (_) {}
  }
}

// Agent 工作集兜底补全：把「对话历史里已附带的参考（带后端缓存 id）」合并回 state.refs（按 id 去重），
// 让智能体从过往语境选定的参考（典型如“照刚才那张图继续生成 / 生成视频呀”）真正能参与本轮生成。
// 只补带 id 的（后端缓存可复用）；无 id 的占位参考不补。
// opts.refSelection（数组）时只补被点名的参考名，保持参考使用策略的语义；默认（all/无）补全部历史参考。
// 返回是否发生了补全。
function augmentRefsFromHistory(opts = {}) {
  if (!(state.agentActive || opts.anchor)) return false;
  const requested = Array.isArray(opts.refSelection)
    ? new Set(opts.refSelection.map(s => String(s || '').trim()).filter(Boolean))
    : null;
  const have = new Set(state.refs.map(r => r.id).filter(Boolean));
  let changed = false;
  for (const t of state.agentTurns) {
    if (!t || t.role !== 'user') continue;
    for (const r of (t.refs || [])) {
      if (!r || !r.id || have.has(r.id)) continue;
      if (requested && !requested.has(String(r.name))) continue;
      state.refs.push({
        file: null,
        name: r.name || '参考',
        // 优先用后端交付的 OSS 直链（明细接口已把参考 id 解析成直链）；无直链（本地兑底/未启用 OSS）回退后端 302
        url: r.url || '/api/refs/' + r.id,
        kind: (r.kind === 'audio' || r.kind === 'video') ? r.kind : 'image',
        id: r.id,
        restored: true
      });
      have.add(r.id);
      changed = true;
    }
  }
  return changed;
}

// 生成失败的可见化：把失败原因写到对应智能体轮次上（AgentPanel 在线程里展示），
// 让“智能体出了方案但没出视频”不再只是被忽略的一条 toast，而是可回看的可行动提示。
// 不落库（cloneTurn 不带走 error，属临时 UI 反馈），刷新后自然消失。
function markTurnError(anchor, text) {
  if (anchor && anchor.role === 'assistant' && text) anchor.error = String(text);
}
function cloneTurn(t) {
  return {
    role: t.role,
    content: t.content || '',
    thinking: t.thinking || '',
    result: t.result ? { mode: t.result.mode, prompt: t.result.prompt, questions: (t.result.questions || []).slice(), notes: t.result.notes || '', configChanges: Object.assign({}, (t.result.configChanges || {})), applied: !!t.result.applied, depth: !!t.result.depth } : null,
    video: t.video ? { url: t.video.url || '', meta: t.video.meta || '', refId: t.video.refId || '', poster: t.video.poster || '' } : null,   // 生成结果挂在对应智能体消息上（poster = OSS 预览图直链，缩略图直连 OSS）
    refs: (t.refs || []).map(r => ({ id: r.id || '', name: r.name || '', kind: r.kind || '', url: r.url || '' }))   // 用户消息附带的参考快照
  };
}
function currentConv() {
  return state.conversations.find(c => c.id === state.convId) || null;
}

// ===== 全局响应式状态 =====
export const state = reactive({
  prompt: '',
  mode: 't2va',
  modeAuto: true,                // 生成模式是否自动判定（Manual 里手动选「首图」等则 false，不随参考自动覆盖）
  agentMode: 'agent',            // 'manual' | 'agent'（智能体分析）默认 Agent
  agentActive: false,           // agent 对话面板是否展开（展开时隐藏欢迎区）
  sessionOpen: false,            // Manual 会话视图是否展开（生成后弹起统一对话面板）
  refs: [],               // { file, name, url, kind }  kind: image|video|audio
  dragOver: false,
  resolution: '720p',
  aspectRatio: '16:9',
  quality: '快速',               // 与 steps 默认 5 对应（QUALITIES.快速 = 5）
  duration: 5,
  width: 1280,
  height: 720,
  seed: -1,   // -1 = 随机种子（>0 时前端才会把 seed 传给后端，见生成 payload）
  steps: 5,
  flowShift: 12,
  audioFlowShift: 3.0,
  generating: false,
  agentRunning: false,             // 智能体正在分析中（用于底部常驻输入条禁用发送，与 generate 分开）
  pendingConfirm: null,      // 高质量生成的聊天内确认 { prompt, anchor }（前端显示，不落库）
  progressText: '',          // 生成中（SSE heartbeat）实时进度文案
  videoTaskId: '',           // 当前对话正在进行的生成任务 id（服务端登记；生成中刷新后可恢复/查询）
  videoAnchorIndex: -1,      // 任务对应的智能体消息下标（恢复完成后把视频挂回那条消息）
  // 链式创作：最近一支生成成片已登记为可复用参考（服务端缓存 id），供智能体决定「使用生成视频作为参考」时复用
  lastGenRefId: '',
  lastGenPrompt: '',
  // ---- 深度视频（DA3 工具接口：参考视频 → DA3 深度处理，输出原始视频（帧率保持一致），可作引导参考）----
  depthTask: null,           // { taskId, jobId, status: queued|running|done|error, progress, message, error, results }
  depthGenerating: false,    // 深度视频任务是否进行中
  depthReady: null,          // 完成后的结果摘要 { ref_id, ref_url, ref_name, outputUrl, taskId }，供「加入参考」
  resultVideoUrl: '',
  currentMeta: '',
  history: [],               // 当前对话的作品结果 { url, label, meta }
  view: 'create',

  // ---- 历史对话（后端 /api/conversations 存储，左侧列表可复原）----
  conversations: [],          // 后端获取（GET /api/conversations），见 actions.initHistory()
  convId: null,              // 当前活动对话 id
  agentSessionId: '',        // 当前对话对应的 pi 会话 id
  agentTurns: [],            // 当前对话的智能体对话轮次 [{role, content, thinking, result?}]
  agentTitleApplied: false,   // 本对话是否已由智能体总结过标题（有则不再本地兜底覆盖）

  // ---- 智能体技能（预设于 server/agent/skills；前端「选中智能体可调用哪些 skill」）----
  availableSkills: [],       // 技能目录 GET /api/agent/skills：{ name, folder, title, description, license, version, homepage }
  enabledSkills: [],         // 本对话已启用的技能名（随对话 params.skills 持久化，刷新/复原后仍生效）

  // ---- 用户系统（后端 /api/auth/*；登录后才能进入创作/资产页）----
  user: null,                // { id, username, nickname, createdAt }；null = 未登录
  token: '',                 // 登录令牌（Bearer）
  authLoaded: false,         // 启动时是否已完成 token 校验（避免登录页/主界面闪现）
  points: 1000               // 账户点数（暂无后端接口，占位默认值；接入后由接口刷新）
});

// ===== 派生取值 =====
export const getters = {
  modeConfig: () => MODES[state.mode] || MODES.t2va,
  allowsRefs: () => getters.modeConfig().kinds.length > 0,
  hasRefs: () => state.refs.length > 0,
  // 尚未发送的参考：已随消息发进对话线程/气泡（含 id 快照）的参考不再体现在输入区，
  // 但要继续保留在工作集中供智能体使用（Agent 自行按 id 调取）；气泡里可回看。
  unsentRefs: () => {
    const sent = new Set();
    for (const t of state.agentTurns) {
      if (t.role !== 'user') continue;
      for (const r of (t.refs || [])) if (r.id) sent.add(r.id);
    }
    return state.refs.filter(r => !sent.has(r.id));
  },
  modeLabel: () => `${getters.modeConfig().dit} ${getters.modeConfig().label}`,
  modeOptions: () => MODE_ORDER.map(k => ({ value: k, ...MODES[k] })),
  resolutionOptions: () => Object.keys(RESOLUTIONS).map(k => ({ value: k, label: k })),
  aspectOptions: () => Object.keys(ASPECTS).map(k => ({ value: k, short: ASPECTS[k].short, label: ASPECTS[k].label })),
  qualityOptions: () => Object.keys(QUALITIES).map(k => ({ value: k, label: `${k}` })),
  durationOptions: () => [4, 5, 10, 15]
};

// ===== 通知 =====
function notify(msg, type = 'info') {
  if (type === 'error') message.error(msg);
  else if (type === 'success') message.success(msg);
  else message.info(msg);
}

// ===== 动作 =====
export const actions = {
  toast(msg) { message.info(msg); },

  // ---- 用户系统（登录/注册/注销/恢复登录态）----
  setAuth(token, user) {
    state.token = token || '';
    state.user = user || null;
    state.authLoaded = true;
    try {
      if (state.token) localStorage.setItem(AUTH_TOKEN_KEY, state.token);
      else localStorage.removeItem(AUTH_TOKEN_KEY);
      localStorage.setItem(AUTH_USER_KEY, JSON.stringify(state.user));
    } catch (_) {}
  },
  async login(username, password) {
    const data = await apiAuth('login', { username, password });
    actions.setAuth(data.token, data.user);
    return data.user;
  },
  async register(username, nickname, password) {
    const data = await apiAuth('register', { username, nickname, password });
    actions.setAuth(data.token, data.user);
    return data.user;
  },
  // 注销：通知后端 token 失效并清空本地登录态与当前对话数据
  async logout() {
    const token = state.token;
    try {
      await fetch('/api/auth/logout', { method: 'POST', headers: { authorization: 'Bearer ' + token } });
    } catch (_) {}
    actions.setAuth('', null);
    // 清空上个用户的对话与创作现场，避免切账号串数据
    state.conversations = [];
    state.convId = null;
    rememberActiveConv('');
    state.agentTurns = [];
    state.sessionOpen = false;
    state.agentSessionId = '';
    state.agentTitleApplied = false;
    state.history = [];
    state.prompt = '';
    state.pendingConfirm = null;
    state.agentRunning = false;
    state.lastGenRefId = '';
    state.lastGenPrompt = '';
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.view = 'create';
    state.refs.forEach(revokeRefUrl);
    state.refs = [];
    state.enabledSkills = [];
    message.success('已退出登录');
  },
  // 启动时（main.js await 调用）：读取本地 token 向后端校验；失效/过期则清除登录态
  async initAuth() {
    let token = '';
    try { token = localStorage.getItem(AUTH_TOKEN_KEY) || ''; } catch (_) {}
    if (!token) { actions.setAuth('', null); return; }
    try {
      const data = await apiMe(token);
      actions.setAuth(token, data.user);   // token 仍然有效：恢复登录
    } catch (_) {
      try { localStorage.removeItem(AUTH_TOKEN_KEY); } catch (_) {}
      actions.setAuth('', null);           // 失效（过期 / 服务重启）：清掉登录态
    }
  },

  // ---- 侧栏 ----
  newChat() {
    if (state.convId) actions.persistConversation();   // 先落盘当前对话收尾
    state.convId = null;
    rememberActiveConv('');   // 显式开新对话：刷新后不再自动翻开旧现场
    state.prompt = '';
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.agentActive = false;
    state.sessionOpen = false;
    state.pendingConfirm = null;
    state.agentRunning = false;
    state.lastGenRefId = '';
    state.lastGenPrompt = '';
    state.refs.forEach(revokeRefUrl);
    state.refs = [];
    state.modeAuto = true;               // 新对话回到「自动判定」，下轮参考变化重新自动匹配
    state.agentTurns = [];
    state.agentSessionId = '';
    state.agentTitleApplied = false;
    state.history = [];
    state.view = 'create';
    state.enabledSkills = [];
    message.info('已开启新对话');
  },
  goHistory() {
    if (!state.history.length) { message.info('还没有作品，先生成一个吧'); return; }
    const el = document.querySelector('.content');
    if (el) el.scrollTo({ top: 0, behavior: 'smooth' });
    state.view = 'create';
  },

  // ---- 历史对话（后端 /api/conversations，左侧列表复原）----
  ensureConversation() {
    let c = currentConv();
    if (!c) {
      c = {
        id: convUid(), title: '新对话', titleAuto: true,
        createdAt: Date.now(), updatedAt: Date.now(),
        prompt: '', mode: 't2va', params: snapshotParams(), refs: [],
        turns: [], results: [],
        videoTaskId: '', videoAnchorIndex: -1
      };
      state.conversations.unshift(c);
      state.convId = c.id;
      queueServerSync(c.id);
      rememberActiveConv(c.id);
    }
    return c;
  },
  // 把当前 UI 状态（prompt/参数/参考/对话/结果）写入活动对话并同步到后端
  persistConversation() {
    const c = actions.ensureConversation();
    // agent 对话中底部输入框会被清空，记录里的 prompt 以线程中最近一次用户消息为准
    let lastUserMsg = '';
    for (let i = state.agentTurns.length - 1; i >= 0; i--) {
      if (state.agentTurns[i].role === 'user') { lastUserMsg = state.agentTurns[i].content; break; }
    }
    c.prompt = state.prompt.trim() || lastUserMsg;
    c.mode = MODES[state.mode] ? state.mode : 't2va';
    c.params = snapshotParams();
    c.refs = snapshotRefs();
    c.turns = state.agentTurns.map(cloneTurn);
    c.results = state.history.map(h => ({ url: h.url, label: h.label, meta: h.meta, poster: h.poster || '', refId: h.refId || '', prompt: h.prompt || '' }));
    c.lastGenRefId = state.lastGenRefId || '';
    c.lastGenPrompt = state.lastGenPrompt || '';
    c.videoTaskId = state.videoTaskId || '';
    c.videoAnchorIndex = Number.isInteger(state.videoAnchorIndex) ? state.videoAnchorIndex : -1;
    c.updatedAt = Date.now();
    // 标题规则：agent 对话的标题一律由智能体总结（applyAgentTitle）在每轮完成后更新，
    // 用户发消息那一刻不改标题；仅 Manual 模式（agent 面板未展开）用输入前 10 字符本地取名。
    // 注意不能用 !agentTurns.length 判断：Manual 模式同样把轮次推进 agentTurns（统一对话线程），
    // 判断依据必须是 agentActive（agent 面板是否展开）。
    if (c.titleAuto !== false && !state.agentActive) {
      c.title = titleFromPrompt(state.prompt.trim() || '新对话');
      c.titleAuto = true;
    }
    queueServerSync(c.id);
    return c;
  },
  // 用智能体随方案输出的 title 更新当前对话标题（每轮对话完成后调用；尊重用户手动命名）
  applyAgentTitle(title) {
    const c = currentConv();
    if (!c || c.titleAuto === false) return;
    const t = String(title || '').trim().replace(/\s+/g, ' ').slice(0, 24).replace(/[“”"']/g, '');
    if (!t || t === c.title) return;
    c.title = t;
    c.titleAuto = true;
    state.agentTitleApplied = true;
    c.updatedAt = Date.now();
    queueServerSync(c.id);
  },
  // 启动时拉取可用技能目录（预设于 server/agent/skills），供「选中智能体可调用哪些 skill」的 UI 展示
  async initSkills() {
    try {
      const resp = await fetch('/api/agent/skills');
      const data = await resp.json().catch(() => ({}));
      state.availableSkills = Array.isArray(data && data.skills) ? data.skills : [];
    } catch (_) { state.availableSkills = []; }
  },
  // 切换某个技能的启用状态（多选可叠加；随对话持久化）
  toggleSkill(name) {
    const set = new Set(state.enabledSkills);
    if (set.has(name)) set.delete(name);
    else set.add(name);
    state.enabledSkills = Array.from(set);
    if (state.convId) actions.persistConversation();
  },
  // 启动时从后端拉取当前登录用户的历史对话（含旧版 localStorage 一次性迁移）
  async initHistory() {
    try {
      const list = await apiList();
      if (Array.isArray(list)) {
        state.conversations = list;
        try { localStorage.removeItem(LEGACY_CONV_KEY); } catch (_) {}
        // 刷新/重登后自动复原最近打开的对话（含刚生成的视频结果），避免落地空白页看着像是结果丢失
        let last = '';
        try { last = localStorage.getItem(ACTIVE_CONV_KEY) || ''; } catch (_) {}
        if (last && list.some(c => c.id === last)) actions.openConversation(last);
        return list.length;
      }
    } catch (e) {
      if (e && e.message === 'AUTH_REQUIRED') {
        // 登录已失效：清空本地登录态，由下一页守卫引导回登录页
        try { localStorage.removeItem(AUTH_TOKEN_KEY); } catch (_) {}
        actions.setAuth('', null);
      }
      return 0;   // 后端暂不可用：保持空列表，后续保存仍会尝试同步
    }
    await migrateLegacy();
    return state.conversations.length;
  },
  async openConversation(id) {
    // 列表接口只返回摘要，点击时才按需拉取完整明细并渲染；拉取失败回退到内存摘要/本地对象
    let c = state.conversations.find(x => x.id === id) || null;
    try {
      const d = await apiGet(id);
      if (d) c = d;                    // 明细为准：含 turns/results/params/refs 等
    } catch (_) { /* 后端暂不可用或本地未同步：继续用内存内容 */ }
    if (!c || !c.id) return;
    // 明细里标题/更新时间有变更 → 回填侧栏摘要项，保持列表展示与实际一致
    const sum = state.conversations.find(x => x.id === c.id);
    if (sum) {
      if (c.title && sum.title !== c.title) sum.title = c.title;
      if (c.updatedAt && sum.updatedAt !== c.updatedAt) sum.updatedAt = c.updatedAt;
    }
    state.refs.forEach(revokeRefUrl);
    // 参考文件已缓存到后端：成功会话用 /api/refs/<id> 直接展示/预览，并可再次生成无需重传；
    // 老数据没有 id（或缓存已过期）→ url 为空、restored 标记为占位，重新生成时提示重传
    state.refs = (c.refs || []).map(r => ({
      file: null, name: r.name, url: r.url || (r.id ? '/api/refs/' + r.id : null),   // 优先 OSS 直链（明细接口已解析），无直链回退后端 302
      kind: r.kind, id: r.id || '', restored: true
    }));
    // 参考工作集兜底：对话轮次里附带过的参考（带缓存 id）一并恢复，
    // 修复“刷新/重开后 c.refs 为空，智能体从历史记住参考但前端无参考可用 → 续聊总是不出视频”的问题
    augmentRefsFromHistory({ anchor: true });
    state.prompt = c.prompt || '';
    // 恢复对话：若上次生成任务尚未完成，取其恢复凭证（生成中刷新后可继续等待/取回结果）
    state.videoTaskId = c.videoTaskId || '';
    state.videoAnchorIndex = Number.isInteger(c.videoAnchorIndex) ? c.videoAnchorIndex : -1;
    state.agentTurns = (c.turns || []).map(cloneTurn);
    state.agentTitleApplied = false;   // 新会话：等智能体重新总结标题
    state.pendingConfirm = null;
    // 恢复后直接展开智能体对话线程，能立刻看到之前的对话（含生成结果）；无对话则留在普通结果视图
    state.agentActive = state.agentTurns.length > 0;
    state.sessionOpen = state.agentTurns.length > 0;
    state.agentSessionId = (c.id || '') + '_a';
    state.convId = c.id;
    rememberActiveConv(c.id);
    state.history = (c.results || []).map(h => ({ url: h.url, label: h.label, meta: h.meta, poster: h.poster || '', refId: h.refId || '', prompt: h.prompt || '' }));
    // 链式创作现场：最近一支生成成片的可复用参考（与结果同源，刷新后可继续被智能体用作参考）
    const lastGenItem = state.history.find(h => h.refId) || state.history[0] || null;
    state.lastGenRefId = (lastGenItem && lastGenItem.refId) || '';
    state.lastGenPrompt = (lastGenItem && lastGenItem.prompt) || (c.lastGenPrompt || '');
    const p = c.params || {};
    // 本对话启用的技能随会话复原（名称为后端校验白名单，服务端会忽略无效名）
    state.enabledSkills = Array.isArray(p.skills) ? p.skills.map(s => String(s).trim()).filter(Boolean).slice(0, 8) : [];
    if (p.resolution) state.resolution = p.resolution;
    if (p.aspectRatio) state.aspectRatio = p.aspectRatio;
    if (p.quality) state.quality = p.quality;
    if (p.duration) state.duration = p.duration;
    if (p.width) state.width = p.width;
    if (p.height) state.height = p.height;
    if (typeof p.seed === 'number') state.seed = p.seed;
    if (p.steps) state.steps = p.steps;
    if (typeof p.flowShift === 'number') state.flowShift = p.flowShift;
    if (typeof p.audioFlowShift === 'number') state.audioFlowShift = p.audioFlowShift;
    if (c.mode && MODES[c.mode]) state.mode = c.mode;
    state.modeAuto = typeof p.modeAuto === 'boolean' ? p.modeAuto : true;   // 复原生成模式手动/自动状态（手动指定则不随参考覆盖）
    state.view = 'create';
    if (state.history.length) actions.showResult(state.history[0].url, state.history[0].meta);
    // 上次生成尚未完成 → 轮询任务直到拿到结果/失败（进度秒数由后端开始时间戳无缝衔接，用户无感）
    if (state.videoTaskId) actions.resumeTask(state.videoTaskId);
  },
  renameConversation(id, title) {
    const c = state.conversations.find(x => x.id === id);
    if (!c) return;
    const t = String(title || '').trim();
    c.title = t || titleFromPrompt(c.prompt);
    c.titleAuto = false;          // 用户手动命名：后续自动总结不再覆盖
    c.updatedAt = Date.now();
    queueServerSync(c.id);
  },
  deleteConversation(id) {
    const i = state.conversations.findIndex(x => x.id === id);
    if (i < 0) return;
    state.conversations.splice(i, 1);
    if (state.convId === id) {
      state.convId = null;
      rememberActiveConv('');
      state.refs.forEach(revokeRefUrl);
      state.refs = [];
      state.agentTurns = [];
      state.sessionOpen = false;
      state.agentSessionId = '';
      state.agentTitleApplied = false;
      state.history = [];
      state.prompt = '';
      state.pendingConfirm = null;
      state.agentRunning = false;
      state.lastGenRefId = '';
      state.lastGenPrompt = '';
      state.resultVideoUrl = '';
      state.currentMeta = '';
      state.enabledSkills = [];
    }
    submitDelete(id);
    message.success('已删除对话');
  },
  clearConversations() {
    state.conversations = [];
    state.convId = null;
    rememberActiveConv('');
    state.agentTurns = [];
    state.sessionOpen = false;
    state.agentSessionId = '';
    state.history = [];
    state.prompt = '';
    state.pendingConfirm = null;
    state.agentRunning = false;
    state.lastGenRefId = '';
    state.lastGenPrompt = '';
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.enabledSkills = [];
    submitClear();
    message.success('已清空全部历史');
  },
  ensureSession() {
    if (!state.convId) actions.ensureConversation();
    if (!state.agentSessionId) state.agentSessionId = 'con' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    return state.agentSessionId;
  },

  // ---- 模式 / 模板 ----
  setAgentMode(v) { state.agentMode = v; },
  // 根据已上传参考自动判定模式（两个 DiT：FL2VA → t2va/fl2va，Ref2VA → ref2va）
  autoMode: (refs) => {
    let imgs = 0, vids = 0, auds = 0;
    refs.forEach(r => { if (r.kind === 'image') imgs++; else if (r.kind === 'video') vids++; else if (r.kind === 'audio') auds++; });
    if (!refs.length) return 't2va';        // 无参考 → FL2VA t2va
    if (vids) return (imgs || auds) ? 'mixed' : 'video';   // 含视频：纯视频=视频，混合=混合（Ref2VA）
    if (auds) return 'image_audio';         // 含音频（无视频）→ 图像+音频（Ref2VA）
    if (imgs === 1) return 'first_frame';   // 仅 1 图 → FL2VA 首帧
    if (imgs === 2) return 'first_last';    // 仅 2 图 → FL2VA 首尾帧
    return 'image';                         // ≥3 图 → Ref2VA 图像
  },
  // 依据当前 refs 同步 mode（上传 / 删除 / 清空后调用）；Manual 手动指定了生成模式时保持不动
  syncMode() {
    if (!state.modeAuto) return;   // 用户已手动指定生成模式（如「首图」），不随参考变化自动覆盖
    state.mode = actions.autoMode(state.refs);
  },
  setMode(v) {
    // 'auto' = 自动判定（与画布「视频生成」节点同一套语义）：随参考变化自动重新匹配
    if (v === 'auto') { state.modeAuto = true; actions.syncMode(); return; }
    state.modeAuto = false;        // 手动指定生成模式（如「首图」），此后不随参考变化覆盖
    state.mode = MODES[v] ? v : state.mode;
    const allowed = getters.modeConfig().kinds;
    if (!allowed.length) {
      if (state.refs.length) { actions.clearRefs(); message.info('已切换到「单文本」模式，参考已清空'); }
      return;
    }
    const before = state.refs.length;
    state.refs = state.refs.filter(r => allowed.includes(r.kind));
    const removed = before - state.refs.length;
    if (removed) message.info(`已切换到「${getters.modeConfig().label}」模式，移除 ${removed} 个不符合的参考`);
  },
  applyTemplate(t) {
    actions.setMode(t.mode);
    state.prompt = t.prompt;
    state.resultVideoUrl = '';
    state.currentMeta = '';
    message.success(`已选择「${t.title}」模板，可直接生成或修改描述`);
  },

  // ---- 尺寸 / 质量 ----
  applySize() {
    const s = computeSize(state.resolution, state.aspectRatio);
    state.width = s.width;
    state.height = s.height;
  },
  setAspect(v) { state.aspectRatio = v; actions.applySize(); },
  setResolution(v) { state.resolution = v; actions.applySize(); },
  setQuality(v) { state.quality = v; state.steps = QUALITIES[v] || state.steps; },

  // ---- 参考文件 ----
  kindOf(file) {
    if (file.type.startsWith('image/')) return 'image';
    if (file.type.startsWith('video/')) return 'video';
    if (file.type.startsWith('audio/')) return 'audio';
    return 'other';
  },
  addFiles(fileList) {
    // 复原的参考：有缓存 id 的可直接复用、保留下来；仅清掉真正失效的占位参考（无 id、无文件），避免与真实参考混叠
    if (state.refs.some(r => r.restored && !r.id)) {
      state.refs.forEach(revokeRefUrl);
      state.refs = state.refs.filter(r => !(r.restored && !r.id));
    }
    // 自动识别模式：不再按当前模式过滤，三种参考类型都收，随后 syncMode() 自动切模式
    const LIMIT_LABEL = { image: '图像', video: '视频', audio: '音频' };
    let dropped = 0, overflow = 0, overflowKind = '';
    for (const f of Array.from(fileList || [])) {
      const kind = actions.kindOf(f);
      if (kind === 'other') { dropped++; continue; }
      const cur = state.refs.filter(r => r.kind === kind).length;
      if (cur >= (REF_LIMITS[kind] || 0)) { overflow++; overflowKind = kind; continue; }   // 超上限丢弃
      state.refs.push({ file: f, name: f.name, url: URL.createObjectURL(f), kind });
    }
    if (dropped) message.warning(`已忽略 ${dropped} 个不支持的文件`);
    if (overflow) message.warning(`${LIMIT_LABEL[overflowKind] || overflowKind}参考最多 ${REF_LIMITS[overflowKind]} 个，超出部分已忽略`);
    actions.syncMode();
    // 上传即持久化：素材一加入输入区就上传到后端缓存拿稳定 id 并落盘当前会话，
    // 输入阶段（尚未发送）刷新后也能按 id 复原展示图像，而不是只剩占位。
    if (state.refs.length) {
      actions.ensureConversation();        // 建会话并记为“最近活跃”，刷新可自动复原现场
      actions.uploadRefs()
        .then(() => actions.persistConversation())
        .catch(() => {});
    }
  },
  removeRef(i) {
    const r = state.refs[i];
    if (r) {
      revokeRefUrl(r);
      state.refs.splice(i, 1);
      actions.syncMode();
      actions.persistConversation();       // 移除也落盘，避免刷新后残留
    }
  },
  clearRefs() {
    state.refs.forEach(revokeRefUrl);
    state.refs = [];
    actions.syncMode();
    if (state.convId) actions.persistConversation();
  },
  // 把尚未上传后端缓存的参考文件传上去拿稳定 id（幂等：已有 id 跳过）。
  // 智能体发送消息前调用：id 随用户气泡快照落盘，刷新/重开后气泡里的参考仍能展示、追溯。
  async uploadRefs() {
    await uploadRefFiles(state.refs);
  },
  // 校验参考是否满足当前生成模式要求。overrideKinds 可选：智能体链式创作时传入「实际参与本轮的参考类型数组」
  // （含串联的上一步生成视频 kind=video），否则按当前所有已上传参考校验（Manual 行为）。
  validateRefs(overrideKinds) {
    const refsList = Array.isArray(overrideKinds)
      ? overrideKinds.map(k => ({ kind: k }))
      : state.refs;
    const imgs = refsList.filter(r => r.kind === 'image').length;
    const auds = refsList.filter(r => r.kind === 'audio').length;
    const vids = refsList.filter(r => r.kind === 'video').length;
    const total = refsList.length;
    switch (state.mode) {
      case 't2va':        return total ? '单文本模式不支持参考，请先清空' : null;
      case 'first_frame': return total !== 1 ? '首图模式需要恰好 1 张图' : null;
      case 'first_last':  return total !== 2 ? '首尾尾图模式需要恰好 2 张图（首帧 + 尾帧）' : null;
      case 'image':       return !imgs ? '图像模式需要至少 1 张图' : null;
      case 'image_audio': return (!imgs || !auds) ? '图像+音频模式需要至少 1 张图 和 1 段音频' : null;
      case 'video':       return !vids ? '视频模式需要至少 1 段参考视频' : null;
      case 'mixed':       return !total ? '混合模式需要至少 1 个参考' : null;
      default:            return null;
    }
  },

  // ---- 结果 / 历史（当前对话内）----
  showResult(url, meta) {
    state.resultVideoUrl = url;
    state.currentMeta = meta || '';
  },
  addToHistory(url, meta, anchor, poster, refId) {
    const rid = refId || state.lastGenRefId || '';
    state.history.unshift({ url, label: getters.modeLabel(), meta, poster: poster || '', refId: rid, prompt: state.lastGenPrompt || '' });
    if (state.history.length > 30) state.history.pop();
    // 生成结果作为智能体的这条回答的一部分挂在线程里（按时间顺序显示，不再堆在底部）
    if (anchor && anchor.role === 'assistant') {
      if (!anchor.video) anchor.video = { url, meta, refId: rid, poster: poster || '' };
      else state.agentTurns.push({ role: 'assistant', content: '', thinking: '', video: { url, meta, refId: rid, poster: poster || '' } });  // 同一结果重复生成 → 另起一条
      if (anchor.result) anchor.result.applied = true;
    } else {
      const lastTurn = state.agentTurns[state.agentTurns.length - 1];
      if (lastTurn && lastTurn.role === 'assistant' && lastTurn.result) lastTurn.result.applied = true;
    }
    actions.persistConversation();   // 同步到当前对话记录并落盘
  },
  selectHistory(item) { actions.showResult(item.url, item.meta); },
  // 资产登记：基于用户绑定的资产库（GET/POST/DELETE /api/assets）。
  // 生成成功后调用；同 URL 幂等（服务端刷新既有记录）。删除资产只删记录、保留 mp4，不影响对话内播放。
  async registerAsset(opts = {}) {
    const c = currentConv();
    try {
      await fetch('/api/assets', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + state.token },
        body: JSON.stringify({
          url: opts.url || state.resultVideoUrl || '',
          type: 'video',
          mode: state.mode,
          prompt: opts.prompt || state.prompt || '',
          meta: opts.meta || state.currentMeta || '',
          config: snapshotParams(),
          refs: opts.refs || snapshotRefs(),
          conversationId: (c && c.id) || '',
          conversationTitle: (c && c.title) || ''
        })
      });
    } catch (_) { /* 资产登记失败不影响生成主流程与对话 */ }
  },
  removeHistory(i) {
    const item = state.history[i];
    if (!item) return;
    URL.revokeObjectURL(item.url);
    state.history.splice(i, 1);
    if (state.resultVideoUrl === item.url) { state.resultVideoUrl = ''; state.currentMeta = ''; }
    actions.persistConversation();
  },
  clearHistory() {
    state.history.forEach(h => URL.revokeObjectURL(h.url));
    state.history = [];
    actions.persistConversation();
  },

  // 聊天内确认高质量生成：ok=true 才真正调用生成；false 取消并清掉（保留智能体给的参考选择参数）
  confirmGenerate(ok) {
    const p = state.pendingConfirm;
    state.pendingConfirm = null;
    if (ok && p) actions.generate(p.prompt, p.anchor, true, p.opts || {});
  },

  // ---- 深度视频（DA3 工具接口，与视频生成同构）----
  // 把当前已缓存参考视频提交给 DA3 服务（简单契约：原始视频进 → 原始视频出，帧率保持一致）；
  // 输出视频由后端自动登记为参考（ref_id，kind=video），完成后可经用户确认加入参考列表，
  // 作为后续「引导生成」的参考（此后智能体会把它视为 video 参考参与模式判定）。
  async depthGenerate() {
    if (state.depthGenerating) return;
    actions.ensureConversation();   // 会话存在，深度产物 OSS 才能按会话分目录
    const vids = state.refs.filter(r => r.kind === 'video' && r.id);
    if (!vids.length) { message.warning('请先上传参考视频，再生成深度视频'); return; }
    const refId = vids[0].id;
    state.depthGenerating = true;
    state.depthTask = { taskId: '', jobId: '', status: 'queued', progress: 0, message: '正在提交深度视频任务…', results: null };
    state.depthReady = null;
    let taskId = '';
    try {
      const body = { ref_id: refId, session: state.convId || '' };   // session：深度产物按会话分目录
      const resp = await fetch('/api/depth/generate', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error((data && data.error) || `HTTP ${resp.status}`);
      taskId = data.taskId || '';
      state.depthTask = Object.assign(state.depthTask, { taskId, jobId: data.jobId || '' });
    } catch (e) {
      state.depthGenerating = false;
      message.error('深度视频任务提交失败：' + String(e.message || e));
      return;
    }
    // 轮询任务直到完成/失败（后端负责下载产物与登记参考）
    const poll = async () => {
      if (!state.depthGenerating || !taskId) return;
      let ok = false, d = {};
      try {
        const r = await fetch('/api/depth/tasks/' + encodeURIComponent(taskId));
        d = await r.json().catch(() => ({}));
        ok = r.ok;
      } catch (_) {}
      if (!state.depthGenerating) return;
      state.depthTask = Object.assign(state.depthTask, {
        status: (d && d.status) || 'queued',
        progress: Number((d && d.progress) || 0),
        message: (d && d.message) || state.depthTask.message
      });
      if (ok && d.status === 'done') {
        state.depthGenerating = false;
        state.depthReady = {
          taskId, outputUrl: (d.results && d.results.output) || '',
          ref_id: (d.results && d.results.ref_id) || '',
          ref_url: (d.results && d.results.ref_url) || '',
          ref_name: (d.results && d.results.ref_name) || ('深度视频_' + taskId)
        };
        message.success('深度视频生成完成！确认后可作为参考引导后续生成');
      } else if (ok && d.status === 'error') {
        state.depthGenerating = false;
        message.error('深度视频生成失败：' + (d.error || '未知错误'));
      } else {
        setTimeout(poll, 2500);
      }
    };
    poll();
  },
  // 把已完成的深度视频加入参考列表（kind=video），作为后续引导生成的参考；成功返回 true
  addDepthRef() {
    const r = state.depthReady;
    if (!r || !r.ref_id) { message.warning('深度视频还未就绪'); return false; }
    // 深度视频已缓存在后端 → 用缓存 id 引用，不重复上传；对话复原也可直接使用
    if (state.refs.some(x => x.id === r.ref_id)) { message.info('该深度视频已在参考列表中'); return true; }
    const cur = state.refs.filter(x => x.kind === 'video').length;
    const REF_LIMITS_VIDEO = 3;
    if (cur >= REF_LIMITS_VIDEO) {
      message.warning('视频参考已达上限（3 个），请先移除一个再添加');
      return false;
    }
    state.refs.push({
      file: null, name: r.ref_name || '深度视频', url: r.ref_url || ('/api/refs/' + r.ref_id),
      id: r.ref_id, kind: 'video', depth: true
    });
    actions.syncMode();      // 模式随参考自动重判（含视频 → video / mixed）
    actions.persistConversation();
    message.success('已把深度视频加入参考，可用于引导后续生成');
    return true;
  },
  clearDepth() {
    state.depthGenerating = false;
    state.depthTask = null;
    state.depthReady = null;
  },

  // 恢复「生成中刷新」断掉的任务：与正常生成完全一致地继续显示进度（秒数从任务开始时间戳算起），
  // 完成后走正常上架流程并提示真实耗时。由 openConversation 复原对话时自动调用，无需用户感知。
  resumeTask(taskId) {
    if (!taskId) return;
    const anchorIndex = state.videoAnchorIndex;
    let baseMs = Date.now();          // 任务开始时间戳（精准值来自后端任务记录，先本地近似再对齐）
    let first = true;
    let ticker = null;
    const tick = () => {
      if (state.videoTaskId !== taskId) return;
      state.progressText = `已等待 ${Math.max(0, Math.floor((Date.now() - baseMs) / 1000))}s…`;
    };
    const ensureTick = () => {
      if (ticker) return;
      tick();
      ticker = setInterval(tick, 1000);
    };
    const stopTick = () => { if (ticker) { clearInterval(ticker); ticker = null; } };

    const poll = async () => {
      if (state.videoTaskId !== taskId) { stopTick(); return; }   // 已切换对话 / 已另起生成
      let data = null, ok = false;
      try {
        const resp = await fetch('/api/video/tasks/' + encodeURIComponent(taskId));
        data = await resp.json().catch(() => ({}));
        ok = resp.ok;
      } catch (_) {}
      if (state.videoTaskId !== taskId) { stopTick(); return; }
      if (first && ok && Number(data.createdAt)) {
        baseMs = Number(data.createdAt);   // 对齐真实开始时间，刷新后秒数无缝衔接
      }
      first = false;
      const st = data && data.status;
      if (ok && st === 'done' && data.url) {
        stopTick();
        state.generating = false;
        state.progressText = '';
        const endMs = Number(data.finishedAt || data.updatedAt) || baseMs;
        const secs = (Math.max(0, endMs - baseMs) / 1000).toFixed(1);
        const meta = `${state.width}×${state.height} · ${qualityLabel()} · ${state.duration}s · 生成耗时：${secs}秒`;
        let anchor = null;
        if (anchorIndex >= 0 && state.agentTurns[anchorIndex] && state.agentTurns[anchorIndex].role === 'assistant') anchor = state.agentTurns[anchorIndex];
        state.videoTaskId = '';
        state.videoAnchorIndex = -1;
        if (data.refId) {   // 成片可复用参考：刷新后仍接入链式创作
          state.lastGenRefId = data.refId;
        }
        actions.showResult(data.url, meta);
        actions.addToHistory(data.url, meta, anchor, data.poster || '', data.refId || '');   // 落盘同时清掉任务凭证
        actions.registerAsset({ url: data.url, meta, prompt: state.prompt });
        message.success(`生成成功！耗时 ${secs}s`);
      } else if (ok && st === 'error') {
        stopTick();
        state.generating = false;
        state.progressText = '';
        state.videoTaskId = '';
        state.videoAnchorIndex = -1;
        actions.persistConversation();
        message.error('视频生成失败：' + (data.error || '未知错误'));
      } else {
        // 仍运行中 / 任务暂不可查：保持「已等待 Xs…」进度并继续轮询
        ensureTick();
        setTimeout(poll, ok ? 4000 : 5000);
      }
    };

    state.generating = true;
    ensureTick();        // 立即显示「已等待 Xs…」（先用本地时间近似，拿到后端时间戳后自动对齐）
    poll();
  },

  // ---- 生成 ----
  // promptOverride 可选：agent 自动生成时直接携带优化后的提示词；anchor 为生成结果的挂载点（智能体消息）
  // skipConfirm：已从聊天里确认过，直接生成（避开二次确认）
  async generate(promptOverride, anchor, skipConfirm, opts = {}) {
    if (state.generating) {
      // 已有生成在途：本轮不再排队，把原因写进线程，避免“发了但没反应”的静默丢失
      markTurnError(anchor, '已有视频正在生成中，请等它结束后再发起下一轮生成');
      message.info('正在生成中，请稍候再发起新一轮');
      return;
    }
    const prompt = String(promptOverride != null ? promptOverride : state.prompt).trim();
    if (!prompt) { message.error('请输入 Prompt'); return; }

    // ---- 参考组装：默认用全部已上传参考；智能体可指定子集（refSelection）或串联上一步生成的成片（useGenerated）----
    // Agent 工作集兜底：智能体从对话历史语境选定的参考（如“照刚才那张图继续生成”），
    // 若当前输入区参考缺失（页面刷新/参考被清空等），自动从历史轮次的参考快照（带缓存 id）补回，
    // 修复“智能体按 image/mixed/video 出了方案，却因无参考而始终不出视频、只弹个提示”的问题。
    if (state.agentActive || anchor) augmentRefsFromHistory(opts);
    const selNames = Array.isArray(opts.refSelection)
      ? opts.refSelection.map(s => String(s || '').trim()).filter(Boolean)
      : null;
    const selectedRefs = (!opts.refSelection || opts.refSelection === 'all')
      ? state.refs.slice()
      : (opts.refSelection === 'none')
        ? []
        : state.refs.filter(r => selNames && selNames.includes(r.name));
    const useGeneratedRef = !!(opts.useGenerated && state.lastGenRefId);

    // 校验：用「实际参与生成本轮的参考」校验（含串联的上一步生成视频），覆盖智能体链式创作（如先白模后渲染）
    const validateKinds = [];
    for (const r of selectedRefs) validateKinds.push(r.kind || 'other');
    if (useGeneratedRef) validateKinds.push('video');
    const refErr = actions.validateRefs(validateKinds);
    if (refErr) {
      // 失败不能只靠一条会被忽略的 toast：在对话线程里给出可行动的提示，避免“只有对话、没有视频”
      markTurnError(anchor, `未能生成：${refErr}${state.agentActive ? '（把需要的参考重新上传到输入区，再发一次“生成”即可）' : ''}`);
      message.error(refErr);
      return;
    }

    // 高质量档（步数 > 5，如「验证」25 步、「发布」50 步）需确认后再生成：
    // 不用弹窗，把确认写进聊天线程（前端显示，不落库），点「确认生成」才真正调用
    if (!skipConfirm && state.steps > 5) {
      state.pendingConfirm = { prompt, anchor, opts };
      return;
    }

    // 只上传本轮会用到的参考到后端缓存拿稳定 id（幂等：已有 id 的跳过；被智能体排除的参考无需占用）。
    // 先确保会话存在，参考上传才能带上 session（OSS 按会话分目录）。
    actions.ensureConversation();
    await uploadRefFiles(selectedRefs);
    const expired = selectedRefs.filter(r => !r.id);   // 复原的老占位（无 id）或上传失败
    if (expired.length) {
      const msg = `有 ${expired.length} 个参考文件未可用，请重新上传后再生成（${expired.map(r => r.name).join('、')}）`;
      markTurnError(anchor, '未能生成：' + msg);
      message.warning(msg);
      return;
    }
    // 串联的上一步生成成片参考已缓存在服务端（内容哈希 id），无需上传；若已过期服务端会返回「参考文件缓存已失效」

    // ---- Manual 模式也进统一对话线程：把本次 prompt + 参考快照登记成一条用户消息，
    //      并预置一条 assistant 空消息作结果锚点；生成完成后结果视频挂回该锚点，
    //      让「上传的参考 + 生成过程 + 结果」都体现在对话里（与 Agent 模式一致）----
    if (!anchor && !state.agentActive) {
      const turnRefs = selectedRefs.map(r => ({ id: r.id || '', name: r.name, kind: r.kind, url: r.url || '' }));
      state.agentTurns.push({ role: 'user', content: prompt, refs: turnRefs });
      state.agentTurns.push({ role: 'assistant', content: '', thinking: '', video: null });   // 结果锚点
      state.sessionOpen = true;                      // 展开统一会话视图（Composer 弹起对话面板）
    }
    const genAnchor = (!anchor && !state.agentActive) ? state.agentTurns[state.agentTurns.length - 1] : (anchor || null);
    const anchorIndex = genAnchor ? state.agentTurns.indexOf(genAnchor) : -1;   // 任务完成/恢复时把视频挂回该条消息

    // 参考缓存 id 已就绪，进入当前对话并保存构成（跨刷新可复原、无需重传）
    actions.persistConversation();

    state.generating = true;
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.progressText = '';

    // extra_params JSON（后端文档格式，勿改动）
    // task 按模式映射：t2va（FL2VA 纯文本）/ fl2va（FL2VA 首尾帧）/ ref2va（Ref2VA 全模态参考）
    const payload = {
      prompt,
      session: state.convId || '',            // 会话：成片按 kagent/session-<sid>/result 分目录
      aspect_ratio: state.aspectRatio,
      width: state.width,
      height: state.height,
      fps: 24,
      num_inference_steps: state.steps,
      flow_shift: state.flowShift,
      extra_params: JSON.stringify({
        task: getters.modeConfig().task,
        duration: state.duration,
        audio_flow_shift: state.audioFlowShift
      }),
      // Ref2VA = 有序多模态参考 DiT：按「智能体选择/顺序」把参考 id 传给后端，后端取回文件重拼 multipart；
      // 智能体判定「使用生成视频作为参考」（链式创作，如先白模后渲染）→ 追加最近成片的 ref_id
      reference_ids: [
        ...selectedRefs.map(r => r.id).filter(Boolean),
        ...(useGeneratedRef ? [state.lastGenRefId] : [])
      ]
    };
    if (state.seed >= 0) payload.seed = state.seed;
    const body = JSON.stringify(payload);

    // 参考已随用户消息快照进入对话线程（Manual 统一会话视图）：从底部输入区清掉「已发送的参考」，
    // 消息气泡里仍可回看/追溯；此处 payload 已按本次模式构造完，清空后再按剩余参考重新自动判定模式（供下一轮）。
    let sentRefSnap = [];   // 清空前快照，供生成成功后的资产登记保留「本单用到的参考」元数据
    if (!anchor && !state.agentActive) {
      sentRefSnap = snapshotRefs();
      state.refs.forEach(revokeRefUrl);
      state.refs = [];
      actions.syncMode();
      actions.persistConversation();
    }

    const startTime = Date.now();
    // 前端本地秒表：每 1s 刷新「已等待 Xs…」，不依赖 SSE heartbeat 实时到达
    // （heartbeat 若被反代缓冲会延迟，秒数照常跳动；到达后再同步更精确的 upstream 耗时）
    let upstreamElapsed = -1;   // -1 = 尚未收到上游 heartbeat
    const ticker = setInterval(() => {
      if (!state.generating) return;   // finally 会 clearInterval，此处兜底
      const s = Math.max(upstreamElapsed, Math.floor((Date.now() - startTime) / 1000));
      state.progressText = `已等待 ${s}s…`;
    }, 1000);

    try {
      // 生成调用：JSON（参数 + 参考缓存 id）→ 后端拼接 multipart 转发上游，通过 SSE 接收结果
      const resp = await fetch('/api/video/generate', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body
      });
      const contentType = resp.headers.get('content-type') || '';
      if (!resp.ok) {
        let errText = await resp.text().catch(() => '');
        try { const j = JSON.parse(errText); if (j && j.error) errText = j.error; } catch (_) {}
        throw new Error(`HTTP ${resp.status}: ${errText || resp.statusText}`);
      }
      if (!contentType.includes('text/event-stream') || !resp.body) {
        throw new Error(`非 SSE 响应: ${(await resp.text().catch(() => '')).slice(0, 200)}`);
      }

      // 逐帧解析 SSE：heartbeat 更新进度，done 拿到成片 URL，error 抛出
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let url = '', poster = '';
      let lastError = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          const dataLine = frame.split('\n').find(l => l.startsWith('data:'));
          if (!dataLine) continue;
          let ev = {};
          try { ev = JSON.parse(dataLine.slice(5).trim()); } catch (_) { continue; }
          if (ev.type === 'start') {
            state.videoTaskId = ev.taskId || '';
            state.videoAnchorIndex = anchorIndex;
            actions.persistConversation();   // 任务 id 落库：此刻刷新，重开后也能恢复/查询状态
          } else if (ev.type === 'heartbeat') {
            upstreamElapsed = ev.elapsed;   // 仅同步更精确耗时，展示仍由本地秒表驱动
          } else if (ev.type === 'done') {
            url = ev.url || '';
            poster = ev.poster || '';
            if (ev.ref_id) {   // 成片已登记为可复用参考：记录为「上一步生成」，供后续链式创作复用
              state.lastGenRefId = ev.ref_id;
              state.lastGenPrompt = prompt;
            }
          } else if (ev.type === 'error') {
            lastError = ev.message || '生成失败';
          }
        }
      }
      if (lastError) throw new Error(lastError);
      if (!url) throw new Error('未收到生成结果');

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      const meta = `${state.width}×${state.height} · ${qualityLabel()} · ${state.duration}s · 生成耗时：${elapsed}秒`;
      state.videoTaskId = '';          // 任务已完成：清掉恢复凭证（addToHistory 落盘时同步清掉）
      state.videoAnchorIndex = -1;
      actions.showResult(url, meta);
      actions.addToHistory(url, meta, genAnchor, poster, state.lastGenRefId);
      actions.registerAsset({ url, meta, prompt, refs: sentRefSnap });   // 资产独立登记（与对话解耦：删对话不影响资产，删资产不影响对话内播放）
      message.success(`生成成功！耗时 ${elapsed}s`);
    } catch (err) {
      // 请求异常（4xx / 上游错误）：清掉恢复凭证，避免刷新后反复恢复一个失败/不存在的任务
      if (state.videoTaskId) {
        state.videoTaskId = '';
        state.videoAnchorIndex = -1;
        actions.persistConversation();
      }
      markTurnError(anchor, `视频生成失败：${err.message}`);
      message.error(`请求失败: ${err.message}`);
    } finally {
      clearInterval(ticker);
      state.generating = false;
      state.progressText = '';
    }
  }
};
