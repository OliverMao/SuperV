import { reactive } from 'vue';
import { MODES, MODE_ORDER, RESOLUTIONS, QUALITIES, ASPECTS, computeSize } from './config.js';
import { message } from './naive.js';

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
  progressText: '',          // 生成中（SSE heartbeat）实时进度文案
  resultVideoUrl: '',
  currentMeta: '',
  history: [],             // { url, label, meta }
  view: 'create'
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
  qualityOptions: () => Object.keys(QUALITIES).map(k => ({ value: k, label: `${k}·${QUALITIES[k]}步` })),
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

  // ---- 侧栏 ----
  newChat() {
    state.prompt = '';
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.agentActive = false;
    state.view = 'create';
    message.info('已开启新对话');
  },
  goHistory() {
    if (!state.history.length) { message.info('还没有作品，先生成一个吧'); return; }
    const el = document.querySelector('.content');
    if (el) el.scrollTo({ top: 0, behavior: 'smooth' });
    state.view = 'create';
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
    // 自动识别模式：不再按当前模式过滤，三种参考类型都收，随后 syncMode() 自动切模式
    let dropped = 0;
    for (const f of Array.from(fileList || [])) {
      const kind = actions.kindOf(f);
      if (kind === 'other') { dropped++; continue; }
      state.refs.push({ file: f, name: f.name, url: URL.createObjectURL(f), kind });
    }
    if (dropped) message.warning(`已忽略 ${dropped} 个不支持的文件`);
    actions.syncMode();
  },
  removeRef(i) {
    const r = state.refs[i];
    if (r) { URL.revokeObjectURL(r.url); state.refs.splice(i, 1); }
    actions.syncMode();
  },
  clearRefs() {
    state.refs.forEach(r => URL.revokeObjectURL(r.url));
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

  // ---- 结果 / 历史 ----
  showResult(url, meta) {
    state.resultVideoUrl = url;
    state.currentMeta = meta || '';
  },
  addToHistory(url, meta) {
    state.history.unshift({ url, label: getters.modeLabel(), meta });
    if (state.history.length > 30) {
      const old = state.history.pop();
      URL.revokeObjectURL(old.url);
    }
  },
  selectHistory(item) { actions.showResult(item.url, item.meta); },
  removeHistory(i) {
    const item = state.history[i];
    if (!item) return;
    URL.revokeObjectURL(item.url);
    state.history.splice(i, 1);
    if (state.resultVideoUrl === item.url) { state.resultVideoUrl = ''; state.currentMeta = ''; }
  },
  clearHistory() {
    state.history.forEach(h => URL.revokeObjectURL(h.url));
    state.history = [];
  },

  // ---- 生成 ----
  async generate() {
    if (state.generating) return;
    const prompt = state.prompt.trim();
    if (!prompt) { message.error('请输入 Prompt'); return; }
    const refErr = actions.validateRefs();
    if (refErr) { message.error(refErr); return; }

    const fd = new FormData();
    fd.append('prompt', prompt);
    fd.append('aspect_ratio', state.aspectRatio);
    fd.append('width', String(state.width));
    fd.append('height', String(state.height));
    fd.append('fps', '24');
    fd.append('num_inference_steps', String(state.steps));
    fd.append('flow_shift', String(state.flowShift));
    if (state.seed >= 0) fd.append('seed', String(state.seed));

    // extra_params JSON（后端文档格式，勿改动）
    // task 按模式映射：t2va（FL2VA 纯文本）/ fl2va（FL2VA 首尾帧）/ ref2va（Ref2VA 全模态参考）
    const extraParams = {
      task: getters.modeConfig().task,
      duration: state.duration,
      audio_flow_shift: state.audioFlowShift
    };
    fd.append('extra_params', JSON.stringify(extraParams));

    // 参考文件按选择顺序上传（Ref2VA = 有序多模态参考 DiT）
    state.refs.forEach(r => fd.append('input_references', r.file));

    state.generating = true;
    state.resultVideoUrl = '';
    state.currentMeta = '';
    state.progressText = '';
    const load = message.loading(`正在生成视频（${getters.modeLabel()}）…`, { duration: 0 });
    const startTime = Date.now();

    try {
      // 生成调用：通过 SSE 接收结果（server.js 桥接到上游同步接口 /v1/videos/sync，
      // 不在前端做异步 submit + task_id 轮询）
      const resp = await fetch('/api/video/generate', { method: 'POST', body: fd });
      const contentType = resp.headers.get('content-type') || '';
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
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
            state.progressText = `已等待 ${ev.elapsed}s…`;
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
      actions.addToHistory(url, meta);
      load.destroy();
      message.success(`✅ 生成成功！耗时 ${elapsed}s`);
    } catch (err) {
      load.destroy();
      message.error(`❌ 请求失败: ${err.message}`);
    } finally {
      state.generating = false;
      state.progressText = '';
    }
  }
};
