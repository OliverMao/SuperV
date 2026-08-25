<script setup>
// =====================================================================
// 画布工作流（#/canvas）
// 拖拽式组件模型进行工作流编排：
//   · 左侧「组件库」拖入/点击添加节点（提示词 / 图像 / 视频 / 音频 / 视频生成 / 输出）
//   · 中央画布：拖动节点、圆点拖线连线、拖空白平移、滚轮缩放、单击选中
//   · 右侧「属性」面板编辑选中节点
//   · 顶部「运行工作流」：沿连线收集提示词与参考 → 真实生成接口 → 成片落到输出节点
//   · 工作流自动保存到 localStorage，参考文件缓存 id 可跨会话复原
// 视觉与全站保持一致：扁平 surface 卡片 + 细边框，accent 仅作小面积点缀。
// 颜色一律走 theme.js 令牌（var(--token) / color-mix），无硬编码色值。
// =====================================================================
import { ref, reactive, computed, onMounted, onBeforeUnmount, nextTick, watch } from 'vue';
import { NIcon } from 'naive-ui';
import {
  TrashOutline, CloseOutline, ExpandOutline, FlashOutline, GitBranchOutline, MoveOutline
} from '@vicons/ionicons5';
import { message } from '../naive.js';
import { actions } from '../store.js';
import {
  METAS as NODE_TYPES, PORTS as TYPE_PORTS, LINKS as ALLOW_LINK,
  NODE_VIEWS, INSPECTORS, SERIES, defaultData
} from '../components/canvas/index.js';
import { RESOLUTIONS, QUALITIES, ASPECTS, computeSize, MODES, REF_LIMITS } from '../config.js';

// ============ 节点类型元信息（由 components/canvas 注册表自动收集） ============
const NODE_KIND_LABEL = { image: '图像', video: '视频', audio: '音频' };

// ============ 状态 ============
const nodes = ref([]);
const links = ref([]);
const selectedId = ref(null);
const draggingId = ref(null);                    // 正在拖动的节点 id（阴影抬升）
const hoverPort = ref(null);                     // 连线拖拽中悬停的目标端口 id
const view = reactive({ x: 0, y: 0, z: 1 });     // 画布平移 / 缩放
const routes = ref([]);                          // 已连线的路径（内容坐标系）
const tempLink = ref(null);                      // 拖线中的临时路径 { from, x, y }
const portCache = {};                            // 端口中心点缓存（内容坐标系）
const running = ref(false);
const progress = ref('');
const status = ref('');
const dragType = ref('');                        // 从组件库拖拽中的类型
const stageDrop = ref(false);                    // 画布 hover 高亮（拖入中）
const spawnN = ref(0);
let dropClient = null;
let dragDepth = 0;
let tickTimer = null;
let saveTimer = null;
let wakeRaf = 0;
let connDrag = null;
let nodeDrag = null;
let resizeDrag = null;
let pan = null;
let uid = 0;

const SAVE_KEY = 'h3-canvas-workflow-v1';
const stageEl = ref(null);

const nodeById = id => nodes.value.find(n => n.id === id) || null;
function newId(p) { return `${p}_${(++uid).toString(36)}_${Date.now().toString(36)}`; }

const selected = computed(() => (selectedId.value ? nodeById(selectedId.value) : null));

// 网格背景：随缩放调整点阵尺寸、随平移调整起始位置（无限滚动网格感）
const gridStyle = computed(() => ({
  backgroundSize: `${Math.max(14, 24 * view.z)}px ${Math.max(14, 24 * view.z)}px`,
  backgroundPosition: `${view.x}px ${view.y}px`
}));

// ============ 选项（属性面板参数已随节点 Inspector 迁移到 components/canvas，此处不再维护） ============

// ============ 节点 / 连线基础操作 ============
function spawnPos() {
  const i = spawnN.value++;
  const a = i * 1.618;
  const r = 56 + Math.floor(i / 8) * 40;
  return { x: Math.round(Math.cos(a) * r), y: Math.round(Math.sin(a) * r) - 40 };
}
function addNode(type, x, y) {
  if (!NODE_TYPES[type]) return null;
  // 每个节点类型带默认尺寸参数（w/h），新建时采用；之后可用右下角把手调整
  const n = { id: newId('node'), type, x, y: y == null ? 0 : y,
              w: NODE_TYPES[type].w || null, h: NODE_TYPES[type].h || null,
              data: defaultData(type) };
  nodes.value.push(n);
  selectedId.value = n.id;
  nextTick(() => refreshRoutes());
  scheduleSave();
  return n;
}
function spawnNode(type) {
  const p = spawnPos();
  const sr = stageEl.value ? stageEl.value.getBoundingClientRect() : { width: 800, height: 500 };
  const c = toContent(sr.left + sr.width / 2, sr.top + sr.height / 2);
  addNode(type, c.x + p.x, c.y + p.y);
}
function removeNode(n) {
  if (!n) return;
  nodes.value = nodes.value.filter(x => x.id !== n.id);
  links.value = links.value.filter(l => l.from !== n.id && l.to !== n.id);
  if (n.type !== 'generate' && Array.isArray(n.data.files)) {
    n.data.files.forEach(f => { if (f.url && f.url.startsWith('blob:')) URL.revokeObjectURL(f.url); });
  }
  selectedId.value = null;
  nextTick(() => refreshRoutes());
  scheduleSave();
}
function clearCanvas() {
  if (!nodes.value.length) return;
  if (!window.confirm('清空画布？将移除全部节点与连线（已保存的工作流也会被覆盖）。')) return;
  nodes.value.forEach(n => {
    if (n.data && Array.isArray(n.data.files)) n.data.files.forEach(f => { if (f.url && f.url.startsWith('blob:')) URL.revokeObjectURL(f.url); });
  });
  nodes.value = [];
  links.value = [];
  selectedId.value = null;
  status.value = '';
  nextTick(() => refreshRoutes());
  scheduleSave();
}

// ---- 端口中心点测量 / 连线路径（stage 像素坐标系：连线 SVG 覆盖整个画布） ----
function measurePorts() {
  const map = {};
  if (!stageEl.value) return map;
  const sr = stageEl.value.getBoundingClientRect();
  stageEl.value.querySelectorAll('[data-port]').forEach((el) => {
    const r = el.getBoundingClientRect();
    map[el.dataset.port] = {
      x: r.left + r.width / 2 - sr.left,
      y: r.top + r.height / 2 - sr.top
    };
  });
  return map;
}
function refreshRoutes() {
  Object.assign(portCache, measurePorts());
  routes.value = links.value.map(l => {
    const from = portCache[`out:${l.from}:${l.fromPort}`];
    const to = portCache[`in:${l.to}:${l.toPort}`];
    if (!from || !to) return null;
    return { id: l.id, from, to };
  }).filter(Boolean);
}
function scheduleRefresh() {
  if (wakeRaf) cancelAnimationFrame(wakeRaf);
  wakeRaf = requestAnimationFrame(() => { wakeRaf = 0; refreshRoutes(); });
}
function edgePath(from, to) {
  const dx = Math.max(44, Math.abs(to.x - from.x) * 0.5);
  const dir = to.x >= from.x ? 1 : -1;
  return `M ${from.x} ${from.y} C ${from.x + dx * dir} ${from.y}, ${to.x - dx * dir} ${to.y}, ${to.x} ${to.y}`;
}
function toContent(clientX, clientY) {
  const sr = stageEl.value.getBoundingClientRect();
  return { x: (clientX - sr.left - view.x) / view.z, y: (clientY - sr.top - view.y) / view.z };
}
// stage 内像素坐标（覆盖 SVG 使用；节点内容定位仍用 toContent）
function toStage(clientX, clientY) {
  const sr = stageEl.value.getBoundingClientRect();
  return { x: clientX - sr.left, y: clientY - sr.top };
}

// ---- 端口状态 / 节点状态（用于样式反馈） ----
function portOn(n, side, key) {
  return links.value.some(l => side === 'out'
    ? (l.from === n.id && l.fromPort === key)
    : (l.to === n.id && l.toPort === key));
}
function nodeIssue(n) {
  if (n.type === 'prompt') {
    const conn = links.value.some(l => l.from === n.id);
    return (conn && !String(n.data.text || '').trim()) ? '未填写' : '';
  }
  if (['image', 'video', 'audio'].includes(n.type)) {
    const conn = links.value.some(l => l.from === n.id);
    if (conn && (!n.data.files || !n.data.files.length)) return '未添加文件';
    return conn ? '' : '未连线';
  }
  // 处理类（尺寸调整 / 色彩调整）：只提示是否接好线，数据流是否合理交给「运行工作流」按真实收集结果判定
  if (n.type === 'resize' || n.type === 'color') {
    return links.value.some(l => l.from === n.id) ? '' : '未连线';
  }
  if (n.type === 'generate') {
    const pc = links.value.find(l => l.to === n.id && l.toPort === 'prompt');
    const src = pc ? nodeById(pc.from) : null;
    if (!pc || !src) return '缺文本';
    if (!String((src.data && src.data.text) || '').trim()) return '文本为空';
    return '';
  }
  return '';
}

// ============ 画布平移 / 缩放 ============
function onWheel(e) {
  // 文本 / 输入控件内的滚轮只滚动控件自身，不触发画布平移或缩放（防止超长文本区滚动时带动整个画布）
  const t = e.target;
  if (t && t.closest && t.closest('textarea, input, select, [contenteditable]')) return;
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    const sr = stageEl.value.getBoundingClientRect();
    const px = e.clientX - sr.left, py = e.clientY - sr.top;
    const nx = (px - view.x) / view.z, ny = (py - view.y) / view.z;
    const nz = Math.max(0.25, Math.min(2.5, view.z * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
    view.x = px - nx * nz;
    view.y = py - ny * nz;
    view.z = nz;
    scheduleRefresh();
  } else {
    view.x -= e.deltaX;
    view.y -= e.deltaY;
  }
}
function zoomBy(factor) {
  const sr = stageEl.value.getBoundingClientRect();
  const cx = sr.width / 2, cy = sr.height / 2;
  const nx = (cx - view.x) / view.z, ny = (cy - view.y) / view.z;
  const nz = Math.max(0.25, Math.min(2.5, view.z * factor));
  view.x = cx - nx * nz;
  view.y = cy - ny * nz;
  view.z = nz;
  scheduleRefresh();
}
function stagePointerDown(e) {
  if (e.button !== 0) return;
  if (e.target.closest('.cv-node')) return;
  selectedId.value = null;
  pan = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
  stageEl.value.setPointerCapture(e.pointerId);
  stageEl.value.addEventListener('pointermove', onPanMove);
  stageEl.value.addEventListener('pointerup', onPanUp);
}
function onPanMove(e) {
  if (!pan) return;
  view.x = pan.vx + (e.clientX - pan.sx);
  view.y = pan.vy + (e.clientY - pan.sy);
}
function onPanUp(e) {
  if (!pan) return;
  pan = null;
  stageEl.value.removeEventListener('pointermove', onPanMove);
  stageEl.value.removeEventListener('pointerup', onPanUp);
}
function fitView() {
  if (!nodes.value.length) return;
  const xs = [], ys = [];
  nodes.value.forEach(n => { xs.push(n.x, n.x + 216); ys.push(n.y, n.y + 132); });
  const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
  const sr = stageEl.value.getBoundingClientRect();
  const pad = 80;
  const z = Math.min(
    (sr.width - pad * 2) / (maxx - minx || 1),
    (sr.height - pad * 2) / (maxy - miny || 1), 1.15
  );
  view.z = Math.max(0.25, Math.round(Math.min(z, 2.2) * 100) / 100);
  view.x = (sr.width - (maxx + minx) * view.z) / 2;
  view.y = (sr.height - (maxy + miny) * view.z) / 2;
  nextTick(() => refreshRoutes());
}

// ============ 节点拖拽 ============
function startNodeDrag(e, n) {
  if (e.button !== 0) return;
  selectedId.value = n.id;
  draggingId.value = n.id;
  nodeDrag = { id: n.id, sx: e.clientX, sy: e.clientY, ox: n.x, oy: n.y };
  const el = e.currentTarget;
  if (el.setPointerCapture) { try { el.setPointerCapture(e.pointerId); } catch (_) {} }
  el.addEventListener('pointermove', onNodeMove);
  el.addEventListener('pointerup', onNodeUp);
}
function onNodeMove(e) {
  if (!nodeDrag) return;
  const n = nodeById(nodeDrag.id);
  if (!n) return;
  n.x = nodeDrag.ox + (e.clientX - nodeDrag.sx) / view.z;
  n.y = nodeDrag.oy + (e.clientY - nodeDrag.sy) / view.z;
  scheduleRefresh();
}
function onNodeUp(e) {
  if (!nodeDrag) return;
  const el = e.currentTarget;
  el.removeEventListener('pointermove', onNodeMove);
  el.removeEventListener('pointerup', onNodeUp);
  nodeDrag = null;
  draggingId.value = null;
  refreshRoutes();
  scheduleSave();
}

// ============ 节点尺寸拖拽（三条线把手） ============
function startResize(e, n) {
  if (e.button !== 0) return;
  selectedId.value = n.id;
  const el = e.currentTarget.closest('.cv-node');
  if (!el) return;
  resizeDrag = { id: n.id, sx: e.clientX, sy: e.clientY, ow: el.offsetWidth, oh: el.offsetHeight };
  if (el.setPointerCapture) { try { el.setPointerCapture(e.pointerId); } catch (_) {} }
  el.addEventListener('pointermove', onResizeMove);
  el.addEventListener('pointerup', onResizeUp);
}
function onResizeMove(e) {
  if (!resizeDrag) return;
  const n = nodeById(resizeDrag.id);
  if (!n) return;
  // 拖拽增量需除以 view.z 换算成内容像素（节点在 world 内被缩放）
  n.w = Math.max(150, Math.round(resizeDrag.ow + (e.clientX - resizeDrag.sx) / view.z));
  const h = resizeDrag.oh + (e.clientY - resizeDrag.sy) / view.z;
  n.h = Math.max(0, Math.round(h));
  scheduleRefresh(); // 尺寸变化影响端口位置，连线需跟随
}
function onResizeUp(e) {
  if (!resizeDrag) return;
  const el = e.currentTarget;
  el.removeEventListener('pointermove', onResizeMove);
  el.removeEventListener('pointerup', onResizeUp);
  resizeDrag = null;
  refreshRoutes();
  scheduleSave();
}

// ============ 连线拖拽 ============
function startPort(e, n, portKey, side) {
  if (e.button !== 0) return;
  const pid = `${side}:${n.id}:${portKey}`;
  refreshRoutes();
  connDrag = { side, nodeId: n.id, portKey };
  tempLink.value = { side, nodeId: n.id, portKey, x: 0, y: 0, from: portCache[pid] };
  updateTemp(e);
  window.addEventListener('pointermove', onConnMove);
  window.addEventListener('pointerup', onConnUp);
}
function updateTemp(e) {
  if (!connDrag) return;
  const c = toStage(e.clientX, e.clientY);
  tempLink.value.x = c.x;
  tempLink.value.y = c.y;
}
function onConnMove(e) {
  updateTemp(e);
  const h = hitPort(e.clientX, e.clientY);
  const prev = hoverPort.value;
  if (prev !== (h && h.id)) {
    hoverPort.value = (h && connDrag && canConnect(connDrag, h)) ? h.id : null;
  }
}
function hitPort(clientX, clientY) {
  const c = toStage(clientX, clientY);
  let best = null, bestD = 30;
  for (const [id, p] of Object.entries(portCache)) {
    const d = Math.hypot(p.x - c.x, p.y - c.y);
    if (d < bestD) { bestD = d; best = id; }
  }
  if (!best) return null;
  const i1 = best.indexOf(':');
  const i2 = best.lastIndexOf(':');
  return { id: best, side: best.slice(0, i1), nodeId: best.slice(i1 + 1, i2), portKey: best.slice(i2 + 1) };
}
function canConnect(from, to) {
  if (from.nodeId === to.nodeId) return false;
  if (from.side === to.side) return false;
  const out = from.side === 'out' ? from : to;
  const inp = from.side === 'out' ? to : from;
  const ot = nodeById(out.nodeId), it = nodeById(inp.nodeId);
  if (!ot || !it) return false;
  const allowed = ALLOW_LINK[`${ot.type}.${out.portKey}`] || [];
  return allowed.includes(`${it.type}.${inp.portKey}`);
}
function onConnUp(e) {
  window.removeEventListener('pointermove', onConnMove);
  window.removeEventListener('pointerup', onConnUp);
  hoverPort.value = null;
  if (!connDrag) return;
  const d = connDrag;
  connDrag = null;
  const target = hitPort(e.clientX, e.clientY);
  tempLink.value = null;
  if (target && canConnect(d, target)) {
    const fromSkin = d.side === 'out'
      ? { node: d.nodeId, port: d.portKey }
      : { node: target.nodeId, port: target.portKey };
    const toSkin = d.side === 'out'
      ? { node: target.nodeId, port: target.portKey }
      : { node: d.nodeId, port: d.portKey };
    links.value = links.value.filter(l =>
      !(l.to === toSkin.node && l.toPort === toSkin.port) &&
      !(l.from === fromSkin.node && l.fromPort === fromSkin.port)
    );
    links.value.push({ id: newId('lnk'), from: fromSkin.node, fromPort: fromSkin.port, to: toSkin.node, toPort: toSkin.port });
  } else if (!target && d.side === 'out') {
    links.value = links.value.filter(l => !(l.from === d.nodeId && l.fromPort === d.portKey));
  }
  scheduleRefresh();
  scheduleSave();
}

// ============ 组件库拖拽（HTML5 DnD 拖入画布） ============
function onPaletteDragStart(e, type) {
  dragType.value = type;
  try {
    e.dataTransfer.setData('application/x-h3-node', type);
    e.dataTransfer.setData('text/plain', type);
    e.dataTransfer.effectAllowed = 'copy';
  } catch (_) {}
}
function onStageDragEnter() { dragDepth++; stageDrop.value = true; }
function onStageDragOver(e) {
  e.preventDefault();
  dragDepth = Math.max(1, dragDepth);
  stageDrop.value = true;
  dropClient = { x: e.clientX, y: e.clientY };
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
}
function onStageDragLeave() {
  dragDepth--;
  if (dragDepth <= 0) { dragDepth = 0; stageDrop.value = false; dropClient = null; }
}
function kindOf(f) {
  if (f.type && f.type.startsWith('image/')) return 'image';
  if (f.type && f.type.startsWith('video/')) return 'video';
  if (f.type && f.type.startsWith('audio/')) return 'audio';
  return 'other';
}
function onStageDrop(e) {
  e.preventDefault();
  dragDepth = 0;
  stageDrop.value = false;
  const pt = dropClient || { x: e.clientX, y: e.clientY };
  dropClient = null;
  const types = e.dataTransfer ? Array.from(e.dataTransfer.types || []) : [];
  if (types.includes('Files')) {
    addFilesNodes(Array.from(e.dataTransfer.files || []), pt);
    return;
  }
  let type = '';
  if (e.dataTransfer) type = e.dataTransfer.getData('application/x-h3-node') || e.dataTransfer.getData('text/plain') || '';
  type = type || dragType.value;
  dragType.value = '';
  if (!type || !NODE_TYPES[type]) return;
  const c = toContent(pt.x, pt.y);
  addNode(type, c.x - 108, c.y - 32);
}
// 上传缺失 id 的本地文件到后端缓存（返回后带 f.id，刷新后可用 /api/refs/{id} 恢复展示）
async function uploadRefs(files) {
  await Promise.all((files || []).filter(f => f.file && !f.id).map(async (f) => {
    try {
      const resp = await fetch('/api/refs', {
        method: 'POST',
        headers: {
          'content-type': f.file.type || 'application/octet-stream',
          'x-file-name': encodeURIComponent(f.name || 'ref'),
          'x-file-kind': f.kind || 'image'
        },
        body: f.file
      });
      const d = await resp.json();
      if (resp.ok && d && d.id) f.id = d.id;
    } catch (_) {}
  }));
}
function addFilesToNode(n, list) {
  if (!n) return;
  const kind = n.type;
  const LIMIT = REF_LIMITS[kind] || 0;
  let added = 0;
  for (const f of Array.from(list || [])) {
    if (kindOf(f) !== kind) continue;
    if (n.data.files.length >= LIMIT) break;
    n.data.files.push({ name: f.name, kind, file: f, id: '', url: URL.createObjectURL(f) });
    added++;
  }
  if (added) {
    refreshRoutes();
    scheduleSave();
    // 立即上传到后端缓存，保证刷新后参考图仍可展示
    uploadRefs(n.data.files);
  }
}
function addFilesNodes(files, client) {
  const groups = {};
  for (const f of files) {
    const k = kindOf(f);
    if (!['image', 'video', 'audio'].includes(k)) continue;
    (groups[k] = groups[k] || []).push(f);
  }
  let gi = 0;
  for (const [k, fl] of Object.entries(groups)) {
    const c = toContent(client.x + gi * 24, client.y + gi * 24);
    const n = addNode(k, c.x - 108, c.y - 32);
    gi++;
    addFilesToNode(n, fl);
  }
  if (!gi) message.warning('仅支持图像 / 视频 / 音频文件');
}

// ---- 节点内部：文件 ----
function removeNodeFile(n, i) {
  const f = n.data.files[i];
  if (f) {
    if (f.url && f.url.startsWith('blob:')) URL.revokeObjectURL(f.url);
    n.data.files.splice(i, 1);
  }
  scheduleSave();
}

// ============ 会话动作（键盘删除 / 通用） ============
function onKey(e) {
  const tag = (e.target && e.target.tagName) || '';
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
  if (e.target && e.target.closest && e.target.closest('.n-input, .n-select')) return;
  if ((e.key === 'Delete' || e.key === 'Backspace') && selected.value) {
    e.preventDefault();
    removeNode(selected.value);
  }
}

// ============ 持久化（localStorage 自动保存 / 复原） ============
function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWorkflow, 450);
}
function saveWorkflow() {
  const data = {
    v: 1,
    nodes: nodes.value.map(n => ({
      id: n.id, type: n.type, x: n.x, y: n.y,
      w: n.w || null, h: n.h || null,
      data: {
        ...n.data,
        files: (n.data.files || []).map(f => ({ name: f.name, kind: f.kind, id: f.id || '' }))
      }
    })),
    links: links.value.map(l => ({ id: l.id, from: l.from, fromPort: l.fromPort, to: l.to, toPort: l.toPort }))
  };
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(data)); } catch (_) {}
}
function loadWorkflow() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return false;
    const d = JSON.parse(raw);
    if (!d || !Array.isArray(d.nodes)) return false;
    d.nodes.forEach(n => {
      if (n.data && Array.isArray(n.data.files)) {
        n.data.files = n.data.files.map(f => ({
          name: f.name || '', kind: f.kind, id: f.id || '',
          url: f.id ? '/api/refs/' + f.id : null
        }));
      }
    });
    nodes.value = d.nodes;
    links.value = d.links || [];
    selectedId.value = null;
    return true;
  } catch (_) { return false; }
}
function seedExample() {
  const gid = newId('node'), oid = newId('node'), pid = newId('node');
  nodes.value = [
    {
      id: pid, type: 'prompt', x: -430, y: -24,
      w: NODE_TYPES.prompt.w, h: NODE_TYPES.prompt.h,
      data: { text: '一只橘猫在窗台上晒太阳，午后光线柔和，镜头缓缓推近，微风拂过窗帘' }
    },
    {
      id: gid, type: 'generate', x: -60, y: 0,
      w: NODE_TYPES.generate.w, h: NODE_TYPES.generate.h,
      data: defaultData('generate')
    },
    {
      id: oid, type: 'output', x: 330, y: 0,
      w: NODE_TYPES.output.w, h: NODE_TYPES.output.h,
      data: defaultData('output')
    }
  ];
  links.value = [
    { id: newId('lnk'), from: pid, fromPort: 'out', to: gid, toPort: 'prompt' },
    { id: newId('lnk'), from: gid, fromPort: 'result', to: oid, toPort: 'video' }
  ];
  selectedId.value = null;
  nextTick(() => { refreshRoutes(); fitView(); });
  scheduleSave();
}

// ============ 运行工作流（真实视频生成） ============
function computeMode(img, vid, aud) {
  if (!img && !vid && !aud) return 't2va';
  if (vid) return (img || aud) ? 'mixed' : 'video';
  if (aud) return 'image_audio';
  if (img === 1) return 'first_frame';
  if (img === 2) return 'first_last';
  return 'image';
}
// 沿输入端口向上回溯，取某节点在本 kind 下的参考文件（支持图像处理链：resize / color → 追到源头图像参考）
function gatherKindFiles(node, kind, seen) {
  if (!node || seen.has(node.id)) return [];
  seen.add(node.id);
  const own = (node.data && Array.isArray(node.data.files) ? node.data.files : []).filter(f => f.kind === kind);
  if (own.length) return own;
  const out = [];
  for (const l of links.value) {
    if (l.to === node.id) out.push(...gatherKindFiles(nodeById(l.from), kind, seen));
  }
  return out;
}
function refError(mode, img, vid, aud) {
  switch (mode) {
    case 't2va': return null;
    case 'first_frame': return img !== 1 ? '首图模式需要恰好 1 张图像参考' : null;
    case 'first_last': return img !== 2 ? '首尾图模式需要恰好 2 张图像参考' : null;
    case 'image': return img < 1 ? '图像模式需要至少 1 张图像参考' : null;
    case 'image_audio': return (img < 1 || aud < 1) ? '图像+音频模式需要至少 1 张图和 1 段音频' : null;
    case 'video': return vid < 1 ? '视频模式需要至少 1 段参考视频' : null;
    case 'mixed': return (img + vid + aud) < 1 ? '混合模式需要至少 1 个参考' : null;
    default: return null;
  }
}
async function runWorkflow() {
  if (running.value) return;
  const gen = nodes.value.find(n => n.type === 'generate');
  if (!gen) { message.info('工作流里还没有「视频生成」节点，先从左侧组件库添加一个吧'); return; }

  // 1. 提示词：沿「视频生成」的 prompt 输入端口回溯来源节点
  const pc = links.value.find(l => l.to === gen.id && l.toPort === 'prompt');
  let prompt = '';
  if (pc) {
    const pn = nodeById(pc.from);
    if (pn) prompt = (pn.data && pn.data.text) || '';
  }
  if (!String(prompt || '').trim()) { message.error('请把「文本」节点连接到「视频生成」节点，并填写内容'); return; }
  prompt = String(prompt).trim();

  // 2. 参考：沿 image / video / audio 输入端口的连线收集（处理链 resize/color 自动回溯到源图）
  const refs = [];
  for (const port of ['image', 'video', 'audio']) {
    const c = links.value.find(l => l.to === gen.id && l.toPort === port);
    if (!c) continue;
    const src = nodeById(c.from);
    if (src) refs.push(...gatherKindFiles(src, port, new Set()));
  }
  const img = refs.filter(f => f.kind === 'image').length;
  const vid = refs.filter(f => f.kind === 'video').length;
  const aud = refs.filter(f => f.kind === 'audio').length;

  // —— 运行时数据流校验（基于真实收集结果，而非编辑时猜测）——
  // 端口已连线，但沿整条链路（含 resize/color 处理链）实际取到 0 个真实文件 → 数据流不合理，立即阻断并定位
  for (const port of ['image', 'video', 'audio']) {
    const wired = links.value.some(l => l.to === gen.id && l.toPort === port);
    if (!wired) continue;
    const got = port === 'image' ? img : port === 'video' ? vid : aud;
    if (!got) {
      message.error(`「${NODE_KIND_LABEL[port]}」端口已连线，但沿链路实际取到 0 个${NODE_KIND_LABEL[port]}参考。请检查来源节点：是否添加了文件、处理链（尺寸/色彩）的上游是否有图像参考。`);
      return;
    }
  }

  // 生成模式：手动指定优先，否则按连接参考自动判定（refError 会校验是否匹配）
  const manual = gen.data.mode && gen.data.mode !== 'auto' ? gen.data.mode : null;
  const mode = manual || computeMode(img, vid, aud);
  const err = refError(mode, img, vid, aud);
  if (err) { message.error(err); return; }

  // 3. 超出单类型上限的丢弃（与创作页一致）
  for (const k of ['image', 'video', 'audio']) {
    const lim = REF_LIMITS[k] || 0;
    const over = refs.filter(f => f.kind === k).length - lim;
    if (over > 0) {
      let seen = 0;
      const kept = [];
      for (const f of refs) {
        if (f.kind === k) { if (seen < lim) { kept.push(f); seen++; } } else kept.push(f);
      }
      refs.splice(0, refs.length, ...kept);
      message.warning(`「${NODE_KIND_LABEL[k]}」参考最多 ${lim} 个，超出部分已忽略`);
    }
  }

  // 4. 上传缺失 id 的本地文件到后端缓存（添加时已即时上传，这里作为兜底）
  await uploadRefs(refs);
  const missing = refs.filter(f => !f.id);
  if (missing.length) { message.error(`有 ${missing.length} 个参考文件不可用（缓存失效或上传失败），请重新添加`); return; }

  // 5. 组装生成参数（与创作页同一份职责：/api/video/generate）
  const px = gen.data || {};
  const resKey = RESOLUTIONS[px.resolution] ? px.resolution : '1080p';
  const asp = px.aspectRatio || '16:9';
  const size = computeSize(resKey, asp);
  const steps = QUALITIES[px.quality] || 5;
  const dur = typeof px.duration === 'number' ? px.duration : 5;
  const payload = {
    prompt,
    aspect_ratio: asp,
    width: size.width,
    height: size.height,
    fps: 24,
    num_inference_steps: steps,
    flow_shift: 12,
    extra_params: JSON.stringify({ task: MODES[mode].task, duration: dur, audio_flow_shift: 3.0 }),
    reference_ids: refs.map(f => f.id).filter(Boolean)
  };

  // 6. SSE 生成
  running.value = true;
  status.value = '正在提交…';
  progress.value = '';
  const t0 = Date.now();
  tickTimer = setInterval(() => {
    if (!running.value) return;
    progress.value = `已等待 ${Math.floor((Date.now() - t0) / 1000)}s…`;
  }, 1000);
  try {
    const resp = await fetch('/api/video/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const ct = resp.headers.get('content-type') || '';
    if (!resp.ok) {
      let t = await resp.text().catch(() => '');
      try { const j = JSON.parse(t); if (j && j.error) t = j.error; } catch (_) {}
      throw new Error(`HTTP ${resp.status}: ${t || resp.statusText}`);
    }
    if (!ct.includes('text/event-stream') || !resp.body) throw new Error('非 SSE 响应');
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = '', url = '', lastErr = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const fr = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const dl = fr.split('\n').find(l => l.startsWith('data:'));
        if (!dl) continue;
        let ev = {};
        try { ev = JSON.parse(dl.slice(5).trim()); } catch (_) { continue; }
        if (ev.type === 'done') url = ev.url || '';
        else if (ev.type === 'error') lastErr = ev.message || '生成失败';
      }
    }
    if (lastErr) throw new Error(lastErr);
    if (!url) throw new Error('未收到生成结果');

    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    const meta = `${MODES[mode].label} · ${size.width}×${size.height} · ${steps}步 · ${dur}s · ${elapsed}s`;
    const outNode = nodes.value.find(n =>
      n.type === 'output' && links.value.some(l => l.from === gen.id && l.fromPort === 'result' && l.to === n.id)
    );
    if (outNode) { outNode.data.resultUrl = url; outNode.data.meta = meta; selectedId.value = outNode.id; }
    status.value = `✔ 生成成功（${elapsed}s）`;
    message.success(`生成成功！耗时 ${elapsed}s`);
    actions.registerAsset({ url, meta, prompt });
    scheduleSave();
  } catch (err) {
    status.value = `✘ ${err.message}`;
    message.error(`生成失败: ${err.message}`);
  } finally {
    clearInterval(tickTimer);
    running.value = false;
    progress.value = '';
  }
}

// ============ 生命周期 ============
watch([nodes, links], () => scheduleSave(), { deep: true });
// 平移 / 缩放会改变节点在画布中的像素位置，需重新测量端口以刷新连线路径（否则连线会与节点断开）
watch(() => [view.x, view.y, view.z], () => scheduleRefresh());

onMounted(() => {
  const ok = loadWorkflow();
  const hadNodes = nodes.value.length > 0;
  nextTick(() => {
    if (ok && hadNodes) { refreshRoutes(); fitView(); }
    else if (!hadNodes) { seedExample(); }
    else { refreshRoutes(); }
  });
  stageEl.value && stageEl.value.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', scheduleRefresh);
});
onBeforeUnmount(() => {
  if (saveTimer) clearTimeout(saveTimer);
  if (tickTimer) clearInterval(tickTimer);
  if (wakeRaf) cancelAnimationFrame(wakeRaf);
  window.removeEventListener('keydown', onKey);
  window.removeEventListener('resize', scheduleRefresh);
  if (stageEl.value) stageEl.value.removeEventListener('wheel', onWheel);
  nodes.value.forEach(n => {
    if (n.data && Array.isArray(n.data.files)) n.data.files.forEach(f => { if (f.url && f.url.startsWith('blob:')) URL.revokeObjectURL(f.url); });
  });
});
</script>

<template>
  <div class="canvas-view">
    <!-- 工具栏已上移到全局顶栏（缩放 / 适应视图 / 清空 / 运行工作流） -->
    <div class="cv-main">
      <!-- 组件库 -->
      <aside class="cv-palette">
        <div class="pl-head">
          <span class="pl-title">组件库</span>
          <span class="pl-count">{{ SERIES.reduce((n, g) => n + g.items.length, 0) }}</span>
        </div>
        <div v-for="g in SERIES" :key="g.key" class="pl-group">
          <div class="pl-group-title">{{ g.title }}</div>
          <div
            v-for="t in g.items" :key="t"
            class="pl-item"
            draggable="true"
            @dragstart="onPaletteDragStart($event, t)"
            @click="spawnNode(t)"
            :title="'点击添加或拖入画布：' + NODE_TYPES[t].desc"
          >
            <span class="pl-ic"><component :is="NODE_TYPES[t].icon" /></span>
            <div class="pl-info">
              <span class="pl-name">{{ NODE_TYPES[t].label }}</span>
              <span class="pl-desc">{{ NODE_TYPES[t].desc }}</span>
            </div>
          </div>
        </div>
        <div class="pl-tip">
          <p><b>操作</b></p>
          <p>· 拖动或点击添加组件</p>
          <p>· 端口圆点拖线连接</p>
          <p>· 拖空白平移 · 滚轮缩放</p>
          <p>· 选中组件 Delete 删除</p>
          <p>· 图片 / 视频 / 音频文件可直接拖到画布</p>
        </div>
      </aside>

      <!-- 画布 -->
      <section
        ref="stageEl"
        class="cv-stage"
        :class="{ dropping: stageDrop }"
        :style="gridStyle"
        @pointerdown="stagePointerDown"
        @dragenter="onStageDragEnter"
        @dragover="onStageDragOver"
        @dragleave="onStageDragLeave"
        @drop="onStageDrop"
      >
        <span class="st-hint"><n-icon :size="10"><MoveOutline /></n-icon> 拖拽平移 · Ctrl+滚轮缩放</span>

        <div class="cv-world" :style="{ transform: 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.z + ')' }">
          <!-- 节点 -->
          <!-- 节点 -->
          <div
            v-for="n in nodes" :key="n.id"
            class="cv-node" :class="[
              'n-type-' + n.type,
              { selected: selectedId === n.id, dragging: draggingId === n.id }
            ]"
            :style="{ left: n.x + 'px', top: n.y + 'px', width: n.w ? n.w + 'px' : undefined, height: n.h ? n.h + 'px' : undefined }"
          >
            <header class="cv-node-head" @pointerdown="startNodeDrag($event, n)">
              <span class="nh-title">{{ NODE_TYPES[n.type].label }}</span>
              <span v-if="running && n.type === 'generate'" class="nh-live"><span class="l-dot"></span>生成中</span>
              <button class="nh-del" title="删除节点" @pointerdown.stop @click.stop="removeNode(n)">
                <n-icon :size="12"><CloseOutline /></n-icon>
              </button>
            </header>

            <div class="cv-node-body" @pointerdown.stop="selectedId = n.id">
              <!-- 端口 -->
              <div class="nn-ports">
                <div class="np-in-col">
                  <div v-for="p in TYPE_PORTS[n.type].inputs" :key="'i' + p.key" class="nn-port-row in">
                    <span
                      class="nn-port in"
                      :class="{ on: portOn(n, 'in', p.key), hot: hoverPort === 'in:' + n.id + ':' + p.key }"
                      :data-port="'in:' + n.id + ':' + p.key"
                      title="拖到输出端口建立连线"
                      @pointerdown.stop="startPort($event, n, p.key, 'in')"
                    ></span>
                    <span class="nn-port-label">{{ p.label }}</span>
                  </div>
                </div>
                <div class="np-out-col">
                  <div v-for="p in TYPE_PORTS[n.type].outputs" :key="'o' + p.key" class="nn-port-row out">
                    <span class="nn-port-label">{{ p.label }}</span>
                    <span
                      class="nn-port out"
                      :class="{ on: portOn(n, 'out', p.key), hot: hoverPort === 'out:' + n.id + ':' + p.key }"
                      :data-port="'out:' + n.id + ':' + p.key"
                      title="拖到输入端口建立连线；拖到空白断开"
                      @pointerdown.stop="startPort($event, n, p.key, 'out')"
                    ></span>
                  </div>
                </div>
              </div>

              <!-- 正文内容（按类型由配置 NODE_VIEWS 渲染对应组件） -->
              <div class="nn-content">
                <component
                  :is="NODE_VIEWS[n.type]"
                  :node="n"
                  @pick="list => addFilesToNode(n, list)"
                  @remove="i => removeNodeFile(n, i)"
                />
              </div>
            </div>

            <!-- 状态脚标 -->
            <footer v-if="nodeIssue(n)" class="nn-foot">
              <span class="st-chip warn"><span class="sc-dot"></span>{{ nodeIssue(n) }}</span>
            </footer>

            <!-- 尺寸拖拽把手（右下角同心 1/4 圆弧） -->
            <div class="nh-resize" title="拖拽调整尺寸" @pointerdown.stop="startResize($event, n)">
              <svg class="nh-re-ic" viewBox="0 0 18 18" fill="none" aria-hidden="true">
                <path d="M15 11.5 A 4 4 0 0 0 11.5 15" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                <path d="M17 6 A 11 11 0 0 0 6 17" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity=".45" />
              </svg>
            </div>
          </div>
        </div>

        <!-- 连线：覆盖整张画布的 SVG（stage 像素坐标），层级在节点（卡片）之上，实心细线（无箭头，无光晕） -->
        <svg class="cv-links-svg" :class="{ running }">
          <path
            v-for="r in routes" :key="'o' + r.id"
            class="cv-link over" :d="edgePath(r.from, r.to)"
          />
          <path v-if="tempLink && tempLink.from" class="cv-link temp" :d="edgePath(tempLink.from, { x: tempLink.x, y: tempLink.y })" />
        </svg>

        <!-- 空画布提示 -->
        <div v-if="!nodes.length" class="cv-empty-tip">
          <n-icon :size="22"><GitBranchOutline /></n-icon>
          <div class="et-title">从左侧拖入节点，搭一条工作流</div>
          <div class="et-sub">文本 / 参考 → 视频生成 → 输出，点「运行工作流」生成成片</div>
        </div>
      </section>

      <!-- 属性面板 -->
      <aside class="cv-inspector">
        <!-- 画布工具栏：缩放 / 适应视图 / 清空 / 运行工作流（放在属性面板区域） -->
        <div class="insp-toolbar">
          <span class="it-save">已自动保存</span>
          <div class="it-row">
            <div class="it-zoom" title="缩放：Ctrl + 滚轮">
              <button class="it-z" title="缩小" @click="zoomBy(1 / 1.2)">−</button>
              <span class="it-num">{{ Math.round(view.z * 100) }}%</span>
              <button class="it-z" title="放大" @click="zoomBy(1.2)">+</button>
            </div>
            <button class="it-ic" title="适应视图" @click="fitView">
              <n-icon :size="14"><ExpandOutline /></n-icon>
            </button>
            <button class="it-ic" title="清空画布" @click="clearCanvas">
              <n-icon :size="14"><TrashOutline /></n-icon>
            </button>
            <button class="it-run" :disabled="running" @click="runWorkflow">
              <span v-if="running" class="spinner"></span>
              <n-icon v-else :size="12"><FlashOutline /></n-icon>
              <span>{{ running ? '生成中…' : '运行工作流' }}</span>
            </button>
          </div>
        </div>

        <template v-if="selected">
          <div class="insp-head">
            <div class="ih-titles">
              <span class="ih-title">{{ NODE_TYPES[selected.type].label }}</span>
              <span class="ih-desc">{{ NODE_TYPES[selected.type].desc }}</span>
            </div>
            <span class="ih-del" title="删除节点" @click="removeNode(selected)"><n-icon :size="14"><TrashOutline /></n-icon></span>
          </div>

          <div class="insp-body">
            <!-- 属性面板按节点注册的 Inspector 组件自动渲染（src/components/canvas/nodes/*） -->
            <component
              :is="INSPECTORS[selected.type] || 'div'"
              :node="selected"
              :ports="TYPE_PORTS[selected.type]"
              :port-on="portOn"
              @pick="list => addFilesToNode(selected, list)"
              @remove="i => removeNodeFile(selected, i)"
            />
          </div>
        </template>

        <!-- 未选中：工作流说明 -->
        <div v-else class="insp-empty">
          <div class="ie-head">
            <div class="ie-title">属性面板</div>
            <div class="ie-sub">单击任意节点，在这里编辑它的参数</div>
          </div>
          <div class="ie-steps">
            <p><b>1</b> 从左侧组件库拖入节点</p>
            <p><b>2</b> 输出端口（右侧圆点）拖到输入端口（左侧圆点）连线</p>
            <p><b>3</b> 单击节点在右侧编辑：提示词、参考文件、生成参数</p>
            <p><b>4</b> 点击「运行工作流」生成成片，结果落到「输出」节点</p>
          </div>
          <div class="ie-tips">
            <p>· 拖空白画布平移 · 滚轮缩放</p>
            <p>· 选中节点 Delete 删除</p>
            <p>· 输出端口拖到空白断开连线</p>
            <p>· 图片 / 视频 / 音频可直接拖到画布</p>
            <p>· 工作流自动保存，参考可跨会话复原</p>
          </div>
        </div>
      </aside>
    </div>

    <!-- 底部运行状态 -->
    <div v-if="running || status" class="cv-status">
      <span v-if="running" class="spinner"></span>
      <span class="st-text">{{ running ? progress || '正在生成…' : status }}</span>
    </div>
  </div>
</template>

<style scoped>
.canvas-view {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 10px 16px 14px;
  gap: 10px;
}

/* ================= 主体布局（工具栏已上移到全局顶栏） ================= */
.cv-main { flex: 1; min-height: 0; display: flex; gap: 10px; }

/* ================= 组件库 ================= */
.cv-palette {
  width: 208px; flex: 0 0 208px;
  display: flex; flex-direction: column; gap: 6px;
  padding: 12px;
  overflow-y: auto;
  background: var(--surface3);
  border: 1px solid var(--border-soft);
  border-radius: 14px;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar) transparent;
}
.pl-head { display: flex; align-items: center; justify-content: space-between; padding: 0 2px 6px; }
.pl-title { font-size: 12.5px; font-weight: 700; color: var(--text2); }
.pl-count { font-size: 10.5px; color: var(--text5); }
.pl-group { display: flex; flex-direction: column; gap: 5px; }
.pl-group + .pl-group { margin-top: 10px; }
.pl-group-title {
  font-size: 10px; font-weight: 600; letter-spacing: .4px;
  color: var(--text5);
  padding: 0 2px;
}
.pl-item {
  display: flex; align-items: center; gap: 8px;
  padding: 7px 9px;
  border-radius: 9px;
  border: 1px solid var(--border-soft);
  background: var(--surface2);
  cursor: grab;
  user-select: none;
  transition: border-color .15s, background .15s;
}
.pl-item:hover { border-color: color-mix(in srgb, var(--accent) 38%, var(--border-soft)); background: var(--surface-hover); }
.pl-item:active { cursor: grabbing; }
.pl-ic { flex: none; display: flex; color: var(--text4); font-size: 14px; transition: color .15s; }
.pl-item:hover .pl-ic { color: var(--accent); }
.pl-info { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
.pl-name { font-size: 12px; font-weight: 600; color: var(--text2); }
.pl-desc { font-size: 9.5px; color: var(--text5); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pl-tip { margin-top: auto; padding: 10px 11px; font-size: 10.5px; line-height: 1.9; color: var(--text5); border: 1px dashed var(--border-soft); border-radius: 10px; }
.pl-tip b { color: var(--text3); font-size: 10.5px; }

/* ================= 画布 ================= */
.cv-stage {
  position: relative;
  flex: 1; min-width: 0;
  overflow: hidden;
  border: 1px solid var(--border-soft);
  border-radius: 14px;
  background-color: var(--bg-deep);
  background-image: radial-gradient(circle, color-mix(in srgb, var(--border-inner) 60%, transparent) 1px, transparent 1.5px);
  touch-action: none;
  transition: border-color .2s, box-shadow .2s;
}
.cv-stage.dropping {
  border-color: color-mix(in srgb, var(--accent) 60%, var(--border));
}
.st-hint {
  position: absolute; left: 14px; bottom: 10px; z-index: 2;
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 10px; color: var(--text6);
  pointer-events: none;
}
.cv-world {
  position: absolute;
  top: 0; left: 0;
  width: 0; height: 0;
  transform-origin: 0 0;
  overflow: visible;
  z-index: 1;
}

/* 连线：覆盖整张画布（stage 像素坐标）的 SVG，实心细线 + 小箭头，无柔光/光晕。
   连线层（.cv-links-svg z-index 2）层级高于节点层（.cv-world z-index 1），连线绘制在卡片之上。
   pointer-events: none，不会拦截对下方卡片的拖拽/点击交互。 */
.cv-links-svg {
  position: absolute;
  left: 0; top: 0;
  width: 100%; height: 100%;
  overflow: visible;
  pointer-events: none;
  z-index: 2;
}
.cv-node { z-index: 1; }
.cv-link { fill: none; }
.cv-link.over { stroke: color-mix(in srgb, var(--accent) 85%, transparent); stroke-width: 2; }
.cv-link.temp {
  stroke: var(--accent); stroke-width: 2;
  stroke-dasharray: 6 5;
}
.cv-links-svg.running .cv-link.over {
  stroke-dasharray: 5 9;
  animation: edgeFlow .7s linear infinite;
}
@keyframes edgeFlow { to { stroke-dashoffset: -14; } }

.cv-empty-tip {
  position: absolute; inset: 0; z-index: 2;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px;
  pointer-events: none;
  color: var(--text6);
}
.et-title { font-size: 14px; font-weight: 600; color: var(--text3); }
.et-sub { font-size: 12px; color: var(--text5); }

/* ================= 节点 ================= */
.cv-node {
  position: absolute;
  width: 216px;
  display: flex; flex-direction: column;
  border-radius: 12px;
  background: var(--surface2);
  border: 1px solid var(--border-soft);
  box-shadow: 0 4px 14px color-mix(in srgb, var(--black) 30%, transparent);
  user-select: none;
  transition: border-color .15s, box-shadow .15s, transform .15s;
}
.cv-node:hover { border-color: var(--border); }
.cv-node.selected {
  z-index: 3;
  border-color: color-mix(in srgb, var(--accent) 75%, var(--border));
  box-shadow: 0 6px 18px color-mix(in srgb, var(--black) 38%, transparent);
}
.cv-node.dragging {
  z-index: 20;
  transform: translateY(-2px);
  box-shadow: 0 14px 28px color-mix(in srgb, var(--black) 45%, transparent);
}
.cv-node-head {
  flex: none;
  display: flex; align-items: center; gap: 8px;
  padding: 9px 10px;
  cursor: grab;
  border-bottom: 1px solid var(--border-inner);
}
.cv-node-head:active { cursor: grabbing; }
.nh-title { font-size: 12.5px; font-weight: 600; color: var(--text1); flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.nh-live {
  flex: none;
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 10px; font-weight: 600; color: var(--accent);
}
.l-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--accent); animation: lBlink 1s ease-in-out infinite; }
@keyframes lBlink { 50% { opacity: .25; } }
.nh-del {
  flex: none; width: 20px; height: 20px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 6px;
  background: transparent; color: var(--text5);
  cursor: pointer;
  transition: background .15s, color .15s;
}
.nh-del:hover { background: var(--danger-bg); color: var(--danger); }

.cv-node-body { padding: 7px 10px 9px; cursor: default; flex: 1; min-height: 0; overflow: auto; }

/* 右下角尺寸拖拽把手：同心 1/4 圆弧 */
.nh-resize {
  position: absolute; right: 2px; bottom: 2px; z-index: 4;
  width: 18px; height: 18px;
  display: flex; align-items: flex-end; justify-content: flex-end;
  color: var(--text5); opacity: .55;
  border-radius: 4px;
  cursor: nwse-resize;
  transition: opacity .15s, color .15s, background .15s;
}
.nh-resize:hover {
  opacity: 1; color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}
.nh-re-ic { width: 15px; height: 15px; display: block; }

/* ---- 端口 ---- */
.nn-ports {
  display: grid;
  grid-template-columns: 1fr auto;   /* 左输入、右输出 */
  align-items: center;                /* 输出列与输入列表垂直居中同高 */
  gap: 2px;
  margin-bottom: 5px;
  min-height: 16px;
}
.np-in-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.np-out-col { display: flex; flex-direction: column; gap: 2px; }
.nn-port-row { display: flex; align-items: center; position: relative; min-height: 16px; }
.nn-port-row.in { justify-content: flex-start; }
.nn-port-row.out { justify-content: flex-end; }
.nn-port {
  width: 12px; height: 12px;
  border-radius: 50%;
  border: 1.5px solid var(--text5);
  background: transparent;
  cursor: crosshair;
  flex: none;
  transition: border-color .12s, background .12s, transform .12s, box-shadow .12s;
}
.nn-port:hover { border-color: var(--accent); transform: scale(1.25); }
.nn-port.on {
  border-color: var(--accent);
  background: var(--accent);
}
.nn-port.hot {
  border-color: var(--accent);
  background: var(--accent);
  transform: scale(1.5);
}
.nn-port-label { font-size: 11px; color: var(--text4); padding: 0 7px; }

/* ---- 正文容器（各节点正文组件独立于 components/canvas/，样式随组件） ---- */
.nn-content { display: flex; flex-direction: column; gap: 6px; }

/* 状态脚标 */
.nn-foot {
  flex: none;
  display: flex; justify-content: flex-start;
  padding: 4px 10px 8px;
}
.st-chip.warn {
  display: inline-flex; align-items: center; gap: 5px;
  font-size: 10px; color: var(--warning);
}
.sc-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--warning); }

/* ================= 属性面板 ================= */
.cv-inspector {
  width: 242px; flex: 0 0 242px;
  display: flex; flex-direction: column;
  background: var(--surface3);
  border: 1px solid var(--border-soft);
  border-radius: 14px;
  overflow: hidden;
}

/* 属性面板顶部的画布工具栏：第 1 行状态、第 2 行全部按钮（不换行） */
.insp-toolbar {
  display: flex; flex-direction: column; gap: 7px;
  padding: 9px 10px;
  border-bottom: 1px solid var(--border-inner);
}
.it-save {
  display: flex; align-items: center; gap: 6px;
  width: 100%;
  font-size: 10.5px; color: var(--text5);
}
.it-save::before {
  content: ''; width: 6px; height: 6px; border-radius: 50%;
  background: var(--success);
}
.it-row {
  display: flex; align-items: center; gap: 4px;
  min-width: 0;
}
.it-zoom {
  display: flex; align-items: center; gap: 1px;
  padding: 1px;
  border-radius: 7px;
  border: 1px solid var(--border-soft);
}
.it-z {
  width: 17px; height: 17px;
  display: flex; align-items: center; justify-content: center;
  border: none; border-radius: 4px;
  background: transparent; color: var(--text4);
  font-size: 12px; cursor: pointer;
  transition: background .15s, color .15s;
}
.it-z:hover { background: var(--surface-hover); color: var(--text1); }
.it-num { font-size: 10px; color: var(--text4); font-variant-numeric: tabular-nums; min-width: 26px; text-align: center; }
.it-ic {
  width: 22px; height: 22px;
  display: flex; align-items: center; justify-content: center;
  border: 1px solid transparent; border-radius: 6px;
  background: transparent; color: var(--text4);
  cursor: pointer;
  transition: background .15s, color .15s, border-color .15s;
}
.it-ic:hover { background: var(--surface-hover); color: var(--text1); border-color: var(--border-soft); }
/* 主操作按钮：与全站一致——深灰实底 + accent 点缀（同模板生成按钮的克制语言），默认不抢眼，hover 才亮起强调色 */
.it-run {
  margin-left: auto;
  display: flex; align-items: center; gap: 4px;
  height: 24px; padding: 0 10px;
  border: 1px solid color-mix(in srgb, var(--accent) 30%, transparent);
  border-radius: 7px;
  font-size: 11.5px; font-weight: 600;
  line-height: 1;                /* 消除文本行盒与 icon 基线错位 */
  color: var(--accent);
  background: var(--control);
  cursor: pointer;
  transition: color .15s, background .15s, border-color .15s, opacity .15s, transform .05s;
}
.it-run :deep(.n-icon) {
  display: inline-flex;          /* 让 icon 自身 svg 在 1em 框内真正居中 */
  align-items: center;
  justify-content: center;
  vertical-align: middle;
}
.it-run:hover:not(:disabled) { background: var(--accent); color: var(--white); border-color: var(--accent-border); }
.it-run:active:not(:disabled) { background: var(--accent-pressed); color: var(--white); border-color: var(--accent-pressed); transform: translateY(1px); }
.it-run:disabled { opacity: .6; cursor: default; }

.insp-head {
  display: flex; align-items: center; gap: 9px;
  padding: 12px;
  border-bottom: 1px solid var(--border-inner);
}
.ih-titles { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.35; }
.ih-title { font-size: 13.5px; font-weight: 700; color: var(--text1); }
.ih-desc { font-size: 10.5px; color: var(--text5); }
.ih-del {
  flex: none; width: 24px; height: 24px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 7px; color: var(--text5); cursor: pointer;
  transition: background .15s, color .15s;
}
.ih-del:hover { background: var(--danger-bg); color: var(--danger); }

.insp-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px; display: flex; flex-direction: column; gap: 16px; scrollbar-width: thin; }

/* 未选中：空态说明 */
.insp-empty { padding: 16px 14px; display: flex; flex-direction: column; gap: 14px; }
.ie-head { display: flex; flex-direction: column; gap: 4px; }
.ie-title { font-size: 13px; font-weight: 700; color: var(--text2); }
.ie-sub { font-size: 11px; color: var(--text5); }
.ie-steps { display: flex; flex-direction: column; gap: 9px; }
.ie-steps p { font-size: 12px; line-height: 1.7; color: var(--text2); }
.ie-steps b { font-weight: 700; color: var(--text4); margin-right: 6px; }
.ie-tips {
  padding-top: 12px;
  border-top: 1px dashed var(--border-inner);
  display: flex; flex-direction: column; gap: 7px;
}
.ie-tips p { font-size: 11px; line-height: 1.6; color: var(--text4); }

/* ================= 运行状态 ================= */
.cv-status {
  position: absolute;
  right: 20px; bottom: 16px; z-index: 30;
  display: flex; align-items: center; gap: 8px;
  padding: 8px 14px;
  border-radius: 999px;
  background: var(--toast-bg);
  border: 1px solid var(--overlay-glaze);
  color: var(--text2);
  font-size: 12px;
  box-shadow: 0 10px 26px var(--shadow-deep);
  max-width: 62vw;
}
.st-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

@media (max-width: 1080px) { .cv-inspector { display: none; } }
@media (max-width: 760px) {
  .cv-palette { display: none; }
  .canvas-view { padding: 8px 10px 12px; }
}
</style>
