import fs from 'fs';
import path from 'path';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson, readJsonBody } from './util.js';
import { authUser } from './users.js';

// ===== 资产库：GET/POST /api/assets、DELETE /api/assets/:id =====
// 资产按用户绑定（ownerId）：只查询/新增/删除本人资产，未登录一律 401。
// 与对话彻底解耦：
//   · 资产独立持久化在 server/data/assets.json（不走 conversations.json）
//   · 删除对话（DELETE /api/conversations/:id）不会触碰资产
//   · 删除资产只移除资产记录，不删除 /api/video/result/*.mp4 磁盘文件，
//     因此对话内对该视频的播放不受任何影响
// 首次启动（assets.json 尚不存在）时，从历史对话一次性导入既有成片作为种子数据；
// 此后资产完全独立，新成片由前端生成成功后 POST /api/assets 登记。

const ASSET_FILE = path.join(CONFIG.dataDir, 'assets.json');
const MODE_WHITELIST = ['t2va', 'first_frame', 'first_last', 'image', 'image_audio', 'video', 'mixed'];

// 模式展示名（与前端 src/config.js 保持一致）
const MODE_META = {
  t2va:        { dit: 'FL2VA',  label: '单文本' },
  first_frame: { dit: 'FL2VA',  label: '首图' },
  first_last:  { dit: 'FL2VA',  label: '首尾图' },
  image:       { dit: 'Ref2VA', label: '图像' },
  image_audio: { dit: 'Ref2VA', label: '图像+音频' },
  video:       { dit: 'Ref2VA', label: '视频' },
  mixed:       { dit: 'Ref2VA', label: '混合' }
};
const LABEL_TO_MODE = {};
for (const [m, meta] of Object.entries(MODE_META)) LABEL_TO_MODE[meta.label] = m;
const modeLabel = (m) => {
  const meta = MODE_META[m];
  return meta ? `${meta.dit} ${meta.label}` : (m || '单文本');
};

// ---- 基础工具 ----
function normUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  try { return new URL(s, 'http://localhost').pathname; } catch (_) { return s; }
}
const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
// v 为 null/undefined/空串 时返回默认值 d，否则返回截断后的 v
const str = (v, d, max) => {
  const s = (v == null || v === '') ? (d == null ? '' : String(d)) : String(v);
  return s.slice(0, max);
};

function readConversations() {
  try {
    const raw = fs.readFileSync(CONFIG.convFile, 'utf8');
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (_) { return []; }
}

// 入库消毒（白名单 + 长度/数量上限）
function sanitizeConfig(p) {
  p = (p && typeof p === 'object') ? p : {};
  return {
    resolution: str(p.resolution, '', 20),
    aspectRatio: str(p.aspectRatio, '', 20),
    quality: str(p.quality, '', 20),
    duration: num(p.duration, 5, 1, 120),
    width: num(p.width, 1280, 64, 5760),
    height: num(p.height, 720, 64, 5760),
    seed: Number.isInteger(Number(p.seed)) ? Number(p.seed) : -1,
    steps: num(p.steps, 5, 1, 200),
    flowShift: num(p.flowShift, 12, 0, 200),
    audioFlowShift: num(p.audioFlowShift, 3, 0, 200)
  };
}
function sanitizeAsset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const url = String(raw.url || '').trim();
  if (!url) return null;
  const now = Date.now();
  const filename = normUrl(url).split('/').pop().replace(/\.mp4$/i, '');
  const mode = MODE_WHITELIST.includes(raw.mode) ? raw.mode : 't2va';
  return {
    id: str(raw.id, 'asset_' + (filename || now.toString(36)), 80),
    ownerId: str(raw.ownerId, '', 80),        // 归属用户；'' = 无主（历史遗留/种子数据，不向任何登录用户展示）
    type: (raw.type === 'image' || raw.type === 'audio') ? raw.type : 'video',
    url,
    name: str(raw.name, filename || url, 120),
    mode,
    modeLabel: modeLabel(mode),
    prompt: str(raw.prompt, '', 10000),
    meta: str(raw.meta, '', 400),
    config: sanitizeConfig(raw.config),
    refs: Array.isArray(raw.refs)
      ? raw.refs.slice(0, 15).map(r => ({
          name: str(r && r.name, '', 200),
          kind: (r && (r.kind === 'video' || r.kind === 'audio')) ? r.kind : 'image'
        }))
      : [],
    conversationId: str(raw.conversationId, '', 80),          // 仅作「打开对话」的便捷链接，非数据依附
    conversationTitle: str(raw.conversationTitle, '', 60),
    createdAt: num(raw.createdAt, now, 0, 1e15)
  };
}

// ---- 一次性种子：从历史对话导入既有成片（results[] 为主，turns[].video 兜底，按 URL 去重）----
function seedFromConversations() {
  const convs = readConversations();
  const seen = new Set();
  const items = [];
  for (const c of convs) {
    const config = c && c.params;
    const refs = (Array.isArray(c.refs) ? c.refs : []).map(r => ({ name: (r && r.name) || '', kind: (r && r.kind) || 'image' }));
    const turns = Array.isArray(c.turns) ? c.turns : [];
    const convMode = (c && MODE_WHITELIST.includes(c.mode)) ? c.mode : 't2va';
    const convPrompt = String((c && c.prompt) || '');

    // 建立 成片URL → 实际提示词/模式 精确映射，并记录最近一次优化提示词兜底
    const turnMap = new Map();
    let lastResultPrompt = '';
    for (const t of turns) {
      if (!t) continue;
      if (t.role === 'assistant' && t.result && t.result.prompt) lastResultPrompt = String(t.result.prompt);
      const v = t && t.video;
      if (!v || !v.url) continue;
      const key = normUrl(v.url);
      if (key && !turnMap.has(key)) {
        turnMap.set(key, {
          prompt: String((t.result && t.result.prompt) || ''),
          mode: (t.result && MODE_WHITELIST.includes(t.result.mode)) ? t.result.mode : ''
        });
      }
    }
    const resolveMode = (tm, label) => {
      if (tm && tm.mode) return tm.mode;
      if (label) { const lb = String(label); for (const m of MODE_WHITELIST) { if (lb.includes(MODE_META[m].label)) return m; } }
      return convMode;
    };
    const promptOf = (tm) => (tm && tm.prompt) || lastResultPrompt || convPrompt;

    const collect = (u, meta, mode, prompt, isResult) => {
      const key = normUrl(u);
      if (!key || seen.has(key)) return;
      seen.add(key);
      items.push(sanitizeAsset({
        url: u,
        type: 'video',
        mode,
        prompt,
        meta,
        config,
        refs,
        conversationId: c.id,
        conversationTitle: c.title,
        createdAt: c.updatedAt || c.createdAt
      }));
    };

    const results = Array.isArray(c.results) ? c.results : [];
    for (const r of results) {
      if (!r || !r.url) continue;
      const tm = turnMap.get(normUrl(r.url));
      collect(r.url, r.meta, resolveMode(tm, r.label), promptOf(tm), true);
    }
    for (const t of turns) {
      const v = t && t.video;
      if (!v || !v.url) continue;
      const key = normUrl(v.url);
      if (seen.has(key)) continue;
      const tm = turnMap.get(key);
      collect(v.url, v.meta, resolveMode(tm, ''), promptOf(tm), false);
    }
  }
  return items;
}

// ---- 内存缓存 + 原子写 ----
let cache = null;
function ready() {
  if (cache === null) {
    if (fs.existsSync(ASSET_FILE)) {
      try {
        const raw = fs.readFileSync(ASSET_FILE, 'utf8');
        const arr = raw ? JSON.parse(raw) : [];
        cache = Array.isArray(arr) ? arr.map(sanitizeAsset).filter(Boolean) : [];
      } catch (_) { cache = []; }
    } else {
      // 首次启动：导入历史既有资产做种子（此后资产完全独立，不再回读对话）
      cache = seedFromConversations();
      if (cache.length) persist();
      else persist();   // 也落一个空文件，标记「已初始化」，避免反复触发种子导入
    }
  }
  return cache;
}
function persist() {
  const list = (cache || []).slice();
  list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (list.length > 2000) list.length = 2000;
  try {
    fs.mkdirSync(path.dirname(ASSET_FILE), { recursive: true });
    const tmp = ASSET_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list), 'utf8');
    fs.renameSync(tmp, ASSET_FILE);
  } catch (e) { log(`[assets] persist error: ${e.message}`); }
}

// ---- REST handlers（全部需要登录，且仅操作本人资产）----
export function listAssets(req, res) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const list = ready()
    .filter(a => a.ownerId === user.id)
    .slice()
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  log(`[assets] ${user.username} list -> ${list.length} 条`);
  sendJson(res, 200, { total: list.length, items: list });
}

// 生成成功后前端登记一条资产（同一视频 URL 幂等：已存在则刷新元数据）
export async function createAsset(req, res) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  let body = {};
  try { body = await readJsonBody(req); }
  catch (e) { return sendJson(res, 400, { error: e.message }); }
  const asset = sanitizeAsset({ ...body, ownerId: user.id });
  if (!asset) return sendJson(res, 400, { error: '缺少有效 url' });

  const list = ready();
  const key = normUrl(asset.url);
  const i = list.findIndex(a => a.ownerId === user.id && normUrl(a.url) === key);
  if (i >= 0) list[i] = asset;
  else list.push(asset);
  persist();
  log(`[assets] ${user.username} save ${asset.id} (${list.length} 总)`);
  return sendJson(res, 200, { ok: true, id: asset.id, conversationId: asset.conversationId });
}

// 删除资产（仅本人）：仅移除资产记录（保留 mp4 文件，对话内播放不受影响）
export function deleteAsset(req, res, id) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const list = ready();
  const i = list.findIndex(a => a.id === id && a.ownerId === user.id);
  if (i < 0) return sendJson(res, 404, { error: '未找到' });
  list.splice(i, 1);
  try {
    persist();
    log(`[assets] ${user.username} delete ${id} (${list.length} 总)`);
    return sendJson(res, 200, { ok: true });
  } catch (e) { return sendJson(res, 500, { error: '删除失败: ' + e.message }); }
}

// 测试/调试辅助（非 REST）：返回当前资产是否已初始化
export function assetStoreReady() { return cache !== null; }
