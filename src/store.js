import { reactive } from 'vue';
import { MODES, MODE_ORDER, RESOLUTIONS, QUALITIES, ASPECTS, computeSize, REF_LIMITS } from './config.js';
import { message } from './naive.js';

// ===== 历史对话：后端（server/）为唯一数据源 =====
const HISTORY_API = '/api/conversations';
const LEGACY_CONV_KEY = 'h3-web.conversations.v1';   // 旧版 localStorage key，仅用于一次性迁移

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
function titleFromPrompt(p) {
  // 本地标题提炼：清洗后截取 ≤18 字，优先在首个标点处断句，更接近总结而非硬切
  const s = String(p || '').replace(/\s+/g, ' ').trim();
  if (!s) return '未命名对话';
  const cut = 18;
  const brk = s.search(/[，。！？,!?;；：:]/);
  const end = (brk > 0 && brk <= cut) ? brk : cut;
  return s.length > end ? s.slice(0, end) + '…' : s;
}
function snapshotParams() {
  return {
    resolution: state.resolution, aspectRatio: state.aspectRatio, quality: state.quality,
    duration: state.duration, width: state.width, height: state.height,
    seed: state.seed, steps: state.steps, flowShift: state.flowShift, audioFlowShift: state.audioFlowShift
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
          'x-file-kind': r.kind || 'image'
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
function cloneTurn(t) {
  return {
    role: t.role,
    content: t.content || '',
    thinking: t.thinking || '',
    result: t.result ? { mode: t.result.mode, prompt: t.result.prompt, questions: (t.result.questions || []).slice(), notes: t.result.notes || '', applied: !!t.result.applied } : null,
    video: t.video ? { url: t.video.url || '', meta: t.video.meta || '' } : null   // 生成结果挂在对应智能体消息上
  };
}
function currentConv() {
  return state.conversations.find(c => c.id === state.convId) || null;
}

// ===== 全局响应式状态 =====
export const state = reactive({
  prompt: '',
  mode: 't2va',
  agentMode: 'agent',            // 'manual' | 'agent'（智能体分析）默认 Agent
  agentActive: false,           // agent 对话面板是否展开（展开时隐藏欢迎区）
  refs: [],               // { file, name, url, kind }  kind: image|video|audio
  dragOver: false,
  resolution: '720p',
  aspectRatio: '16:9',
  quality: '快速',               // 与 steps 默认 5 对应（QUALITIES.快速 = 5）
  duration: 5,
  width: 1280,
  height: 720,
  seed: 1101,
  steps: 5,
  flowShift: 12,
  audioFlowShift: 3.0,
  generating: false,
  pendingConfirm: null,      // 高质量生成的聊天内确认 { prompt, anchor }（前端显示，不落库）
  progressText: '',          // 生成中（SSE heartbeat）实时进度文案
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

  // ---- 用户系统（后端 /api/auth/*；登录后才能进入创作/资产页）----
  user: null,                // { id, username, nickname, createdAt }；null = 未登录
  token: '',                 // 登录令牌（Bearer）
  authLoaded: false          // 启动时是否已完成 token 校验（避免登录页/主界面闪现）
});

// ===== 派生取值 =====
export const getters = {
  modeConfig: () => MODES[state.mode] || MODES.t2va,
  allowsRefs: () => getters.modeConfig().kinds.length > 0,
  hasRefs: () => state.refs.length > 0,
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
    state.agentTurns = [];
    state.agentSessionId = '';
    state.agentTitleApplied = false;
    state.history = [];
    state.prompt = '';
    state.pendingConfirm = null;
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.view = 'create';
    state.refs.forEach(revokeRefUrl);
    state.refs = [];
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
    state.prompt = '';
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.agentActive = false;
    state.pendingConfirm = null;
    state.refs.forEach(revokeRefUrl);
    state.refs = [];
    state.agentTurns = [];
    state.agentSessionId = '';
    state.agentTitleApplied = false;
    state.history = [];
    state.view = 'create';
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
        turns: [], results: []
      };
      state.conversations.unshift(c);
      state.convId = c.id;
      queueServerSync(c.id);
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
    c.results = state.history.map(h => ({ url: h.url, label: h.label, meta: h.meta }));
    c.updatedAt = Date.now();
    // 标题规则：agent 对话的标题一律由智能体总结（applyAgentTitle）在每轮完成后更新，
    // 用户发消息那一刻不改标题；无智能体对话（手动模式）才用输入本地归纳兜底
    if (c.titleAuto !== false && !state.agentTurns.length) {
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
  // 启动时从后端拉取当前登录用户的历史对话（含旧版 localStorage 一次性迁移）
  async initHistory() {
    try {
      const list = await apiList();
      if (Array.isArray(list)) {
        state.conversations = list;
        try { localStorage.removeItem(LEGACY_CONV_KEY); } catch (_) {}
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
  openConversation(id) {
    const c = state.conversations.find(x => x.id === id);
    if (!c) return;
    state.refs.forEach(revokeRefUrl);
    // 参考文件已缓存到后端：成功会话用 /api/refs/<id> 直接展示/预览，并可再次生成无需重传；
    // 老数据没有 id（或缓存已过期）→ url 为空、restored 标记为占位，重新生成时提示重传
    state.refs = (c.refs || []).map(r => ({
      file: null, name: r.name, url: r.id ? '/api/refs/' + r.id : null,
      kind: r.kind, id: r.id || '', restored: true
    }));
    state.prompt = c.prompt || '';
    state.agentTurns = (c.turns || []).map(cloneTurn);
    state.agentTitleApplied = false;   // 新会话：等智能体重新总结标题
    state.pendingConfirm = null;
    // 恢复后直接展开智能体对话线程，能立刻看到之前的对话（含生成结果）；无对话则留在普通结果视图
    state.agentActive = state.agentTurns.length > 0;
    state.agentSessionId = (c.id || '') + '_a';
    state.convId = c.id;
    state.history = (c.results || []).map(h => ({ url: h.url, label: h.label, meta: h.meta }));
    const p = c.params || {};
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
    state.view = 'create';
    if (state.history.length) actions.showResult(state.history[0].url, state.history[0].meta);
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
      state.refs.forEach(revokeRefUrl);
      state.refs = [];
      state.agentTurns = [];
      state.agentSessionId = '';
      state.agentTitleApplied = false;
      state.history = [];
      state.prompt = '';
      state.pendingConfirm = null;
      state.resultVideoUrl = '';
      state.currentMeta = '';
    }
    submitDelete(id);
    message.success('已删除对话');
  },
  clearConversations() {
    state.conversations = [];
    state.convId = null;
    state.agentTurns = [];
    state.agentSessionId = '';
    state.history = [];
    state.prompt = '';
    state.pendingConfirm = null;
    state.resultVideoUrl = '';
    state.currentMeta = '';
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
  // 依据当前 refs 同步 mode（上传 / 删除 / 清空后调用）
  syncMode() {
    state.mode = actions.autoMode(state.refs);
  },
  setMode(v) {
    state.mode = v;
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
  },
  removeRef(i) {
    const r = state.refs[i];
    if (r) { revokeRefUrl(r); state.refs.splice(i, 1); }
    actions.syncMode();
  },
  clearRefs() {
    state.refs.forEach(revokeRefUrl);
    state.refs = [];
    actions.syncMode();
  },
  validateRefs() {
    const imgs = state.refs.filter(r => r.kind === 'image').length;
    const auds = state.refs.filter(r => r.kind === 'audio').length;
    const vids = state.refs.filter(r => r.kind === 'video').length;
    switch (state.mode) {
      case 't2va':        return state.refs.length ? '单文本模式不支持参考，请先清空' : null;
      case 'first_frame': return state.refs.length !== 1 ? '首图模式需要恰好 1 张图' : null;
      case 'first_last':  return state.refs.length !== 2 ? '首尾尾图模式需要恰好 2 张图（首帧 + 尾帧）' : null;
      case 'image':       return !imgs ? '图像模式需要至少 1 张图' : null;
      case 'image_audio': return (!imgs || !auds) ? '图像+音频模式需要至少 1 张图 和 1 段音频' : null;
      case 'video':       return !vids ? '视频模式需要至少 1 段参考视频' : null;
      case 'mixed':       return !state.refs.length ? '混合模式需要至少 1 个参考' : null;
      default:            return null;
    }
  },

  // ---- 结果 / 历史（当前对话内）----
  showResult(url, meta) {
    state.resultVideoUrl = url;
    state.currentMeta = meta || '';
  },
  addToHistory(url, meta, anchor) {
    state.history.unshift({ url, label: getters.modeLabel(), meta });
    if (state.history.length > 30) state.history.pop();
    // 生成结果作为智能体的这条回答的一部分挂在线程里（按时间顺序显示，不再堆在底部）
    if (anchor && anchor.role === 'assistant') {
      if (!anchor.video) anchor.video = { url, meta };
      else state.agentTurns.push({ role: 'assistant', content: '', thinking: '', video: { url, meta } });  // 同一结果重复生成 → 另起一条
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
          refs: snapshotRefs(),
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

  // 聊天内确认高质量生成：ok=true 才真正调用生成；false 取消并清掉
  confirmGenerate(ok) {
    const p = state.pendingConfirm;
    state.pendingConfirm = null;
    if (ok && p) actions.generate(p.prompt, p.anchor, true);
  },

  // ---- 生成 ----
  // promptOverride 可选：agent 自动生成时直接携带优化后的提示词；anchor 为生成结果的挂载点（智能体消息）
  // skipConfirm：已从聊天里确认过，直接生成（避开二次确认）
  async generate(promptOverride, anchor, skipConfirm) {
    if (state.generating) return;
    const prompt = String(promptOverride != null ? promptOverride : state.prompt).trim();
    if (!prompt) { message.error('请输入 Prompt'); return; }
    const refErr = actions.validateRefs();
    if (refErr) { message.error(refErr); return; }

    // 高质量档（步数 > 5，如「验证」25 步、「发布」50 步）需确认后再生成：
    // 不用弹窗，把确认写进聊天线程（前端显示，不落库），点「确认生成」才真正调用
    if (!skipConfirm && state.steps > 5) {
      state.pendingConfirm = { prompt, anchor };
      return;
    }

    // 先把参考文件上传到后端缓存拿稳定 id（幂等：已有 id 的跳过；t2va 无参考则跳过）
    await uploadRefFiles(state.refs);
    const expired = state.refs.filter(r => !r.id);   // 复原的老占位（无 id）或上传失败
    if (expired.length) {
      message.warning(`有 ${expired.length} 个参考文件未可用，请重新上传后再生成（${expired.map(r => r.name).join('、')}）`);
      return;
    }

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
      // Ref2VA = 有序多模态参考 DiT：按选择顺序把缓存 id 传给后端，后端取回文件重拼 multipart
      reference_ids: state.refs.map(r => r.id).filter(Boolean)
    };
    if (state.seed >= 0) payload.seed = state.seed;
    const body = JSON.stringify(payload);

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
      let url = '';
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
          if (ev.type === 'heartbeat') {
            upstreamElapsed = ev.elapsed;   // 仅同步更精确耗时，展示仍由本地秒表驱动
          } else if (ev.type === 'done') {
            url = ev.url || '';
          } else if (ev.type === 'error') {
            lastError = ev.message || '生成失败';
          }
        }
      }
      if (lastError) throw new Error(lastError);
      if (!url) throw new Error('未收到生成结果');

      const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
      const meta = `${getters.modeLabel()} · ${state.width}×${state.height} · ${state.steps}步 · ${state.duration}s · ${elapsed}s`;
      actions.showResult(url, meta);
      actions.addToHistory(url, meta, anchor);
      actions.registerAsset({ url, meta, prompt });   // 资产独立登记（与对话解耦：删对话不影响资产，删资产不影响对话内播放）
      message.success(`生成成功！耗时 ${elapsed}s`);
    } catch (err) {
      message.error(`请求失败: ${err.message}`);
    } finally {
      clearInterval(ticker);
      state.generating = false;
      state.progressText = '';
    }
  }
};
