import { models } from './db/index.js';
import { log } from './logger.js';
import { sendJson, readJsonBody } from './util.js';
import { authUser } from './users.js';
import { mediaUrlToStable, mediaUrlToDirect, posterUrlToDirect } from './oss.js';

// ===== 资产库：GET/POST /api/assets、DELETE /api/assets/:id（assets 表持久化）=====
// 资产按用户绑定（ownerId）：只查询/新增/删除本人资产，未登录一律 401。
// 与对话彻底解耦：
//   · 资产独立持久化在 assets 表（不走对话）
//   · 删除对话不会触碰资产
//   · 删除资产只移除资产记录，不删除 /api/video/result/*.mp4 磁盘文件，
//     因此对话内对该视频的播放不受任何影响
// 首次启动（资产表为空时），从历史对话一次性导入既有成片作为种子数据；
// 此后资产完全独立，新成片由前端生成成功后 POST /api/assets 登记。
// 顶层字段为列（含 ownerId 索引 / (ownerId,url) 幂等），嵌套 config/refs 以 JSON 存 TEXT 列。

const MODE_WHITELIST = ['t2va', 'first_frame', 'first_last', 'image', 'image_audio', 'video', 'mixed'];
const MAX_TOTAL = 2000;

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
export function sanitizeAsset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawUrl = String(raw.url || '').trim();
  if (!rawUrl) return null;
  // 入库 URL 一律归一为稳定路径（前端回传的 OSS 直链会被还原），避免库中落满会过期的预签名链接
  const url = mediaUrlToStable(rawUrl);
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

// 数据库行 → 前端对象
function rowToAsset(row) {
  if (!row) return null;
  const d = row.get({ plain: true });
  const parse = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch (_) { return fb; } };
  return sanitizeAsset({
    ...d,
    config: parse(d.config, {}),
    refs: parse(d.refs, [])
  });
}
function assetToRow(a) {
  return {
    ...a,
    config: JSON.stringify(a.config || {}),
    refs: JSON.stringify(a.refs || [])
  };
}
// 供数据库迁移复用（旧 assets.json → 资产表行）
export function assetRowsForImport(arr) {
  return (Array.isArray(arr) ? arr : [])
    .map(sanitizeAsset)
    .filter(Boolean)
    .map(assetToRow);
}

// ---- 首次启动种子：资产表为空时，从历史对话（DB conversations 表）导入既有成片（按 URL 去重）----
async function readConversationsFromDb() {
  const rows = await models.Conversation.findAll({ order: [['updatedAt', 'DESC']] });
  return rows.map((r) => {
    const d = r.get({ plain: true });
    const parse = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch (_) { return fb; } };
    return {
      ...d,
      params: parse(d.params, {}),
      refs: parse(d.refs, []),
      turns: parse(d.turns, []),
      results: parse(d.results, [])
    };
  });
}

export async function seedAssetsIfEmpty() {
  const total = await models.Asset.count();
  if (total > 0) return;                 // 已初始化（导入过或登记过），不再触发种子
  const convs = await readConversationsFromDb();
  const seen = new Set();
  const items = [];
  for (const c of convs) {
    const config = c.params;
    const refs = (c.refs || []).map(r => ({ name: (r && r.name) || '', kind: (r && r.kind) || 'image' }));
    const turns = c.turns || [];
    const convMode = MODE_WHITELIST.includes(c.mode) ? c.mode : 't2va';
    const convPrompt = String(c.prompt || '');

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

    const collect = (u, meta, mode, prompt) => {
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

    for (const r of (c.results || [])) {
      if (!r || !r.url) continue;
      const tm = turnMap.get(normUrl(r.url));
      collect(r.url, r.meta, resolveMode(tm, r.label), promptOf(tm));
    }
    for (const t of turns) {
      const v = t && t.video;
      if (!v || !v.url) continue;
      const key = normUrl(v.url);
      if (seen.has(key)) continue;
      const tm = turnMap.get(key);
      collect(v.url, v.meta, resolveMode(tm, ''), promptOf(tm));
    }
  }
  if (items.length) {
    await models.Asset.bulkCreate(items.map(assetToRow));
    log(`[assets] 首次启动：从历史对话导入种子资产 ${items.length} 条`);
  } else {
    log('[assets] 首次启动：资产表为空且无历史对话成片');
  }
}

// 容量上限：保留最近 MAX_TOTAL 条（全局，与旧 JSON 版一致）
async function trimAssets() {
  const total = await models.Asset.count();
  if (total <= MAX_TOTAL) return;
  const overflow = await models.Asset.findAll({
    order: [['createdAt', 'ASC']],
    limit: total - MAX_TOTAL
  });
  if (overflow.length) await models.Asset.destroy({ where: { id: overflow.map(a => a.id) } });
}

// ---- REST handlers（全部需要登录，且仅操作本人资产）----
export async function listAssets(req, res) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const rows = await models.Asset.findAll({
    where: { ownerId: user.id },
    order: [['createdAt', 'DESC']]
  });
  // 交付给前端：url 换成 OSS 预签名直链（播放直连 OSS），并附 OSS 预览图直链
  const items = await Promise.all(rows.map(async (row) => {
    const a = rowToAsset(row);
    if (!a) return null;
    const [url, poster] = await Promise.all([mediaUrlToDirect(a.url), posterUrlToDirect(a.url)]);
    return { ...a, url, poster };
  })).then(list => list.filter(Boolean));
  log(`[assets] ${user.username} list -> ${items.length} 条`);
  sendJson(res, 200, { total: items.length, items });
}

// 生成成功后前端登记一条资产（同一视频 URL 幂等：已存在则刷新元数据）
export async function createAsset(req, res) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  let body = {};
  try { body = await readJsonBody(req); }
  catch (e) { return sendJson(res, 400, { error: e.message }); }
  const asset = sanitizeAsset({ ...body, ownerId: user.id });
  if (!asset) return sendJson(res, 400, { error: '缺少有效 url' });

  const values = assetToRow(asset);
  const [row, created] = await models.Asset.findOrCreate({
    where: { ownerId: user.id, url: asset.url },
    defaults: values
  });
  if (!created) await row.update(values);
  await trimAssets();
  log(`[assets] ${user.username} save ${asset.id}（${created ? '新增' : '幂等更新'}）`);
  return sendJson(res, 200, { ok: true, id: asset.id, conversationId: asset.conversationId });
}

// 删除资产（仅本人）：仅移除资产记录（保留 mp4 文件，对话内播放不受影响）
export async function deleteAsset(req, res, id) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const n = await models.Asset.destroy({ where: { id, ownerId: user.id } });
  if (!n) return sendJson(res, 404, { error: '未找到' });
  log(`[assets] ${user.username} delete ${id}`);
  return sendJson(res, 200, { ok: true });
}
