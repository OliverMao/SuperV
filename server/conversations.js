import { models } from './db/index.js';
import { log } from './logger.js';
import { sendJson, readJsonBody } from './util.js';
import { authUser } from './users.js';
import { mediaUrlToStable, mediaUrlToDirect, posterUrlToDirect, isOssEnabled, keyDirectOrPresigned } from './oss.js';
import { refExists, readRefMeta } from './refs.js';

// ===== 历史对话：数据库为唯一数据源（conversations 表）=====
// REST API（对话按用户绑定 ownerId，全部需要登录，仅操作本人数据）：
//   GET    /api/conversations           → 当前登录用户的全部对话（按 updatedAt 倒序）
//   PUT    /api/conversations/:id       → 新建 / 覆盖保存本人对话
//   DELETE /api/conversations/:id       → 删除本人对话
//   DELETE /api/conversations           → 清空当前登录用户全部对话
// 嵌套结构（params/refs/turns/results）以 JSON 字符串存 TEXT 列（两层方言通用）。

const MODE_WHITELIST = ['t2va', 'first_frame', 'first_last', 'image', 'image_audio', 'video', 'mixed'];
const KIND_WHITELIST = ['image', 'video', 'audio'];
const MAX_PER_USER = 300;                     // 每人最多保留 300 条（与旧 JSON 版一致）

const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
// v 为 null/undefined/空串 时返回默认值 d，否则返回截断后的 v（注意：必须使用默认值，否则空字段会变成空串）
const str = (v, d, max) => {
  const s = (v == null || v === '') ? (d == null ? '' : String(d)) : String(v);
  return s.slice(0, max);
};

// 入库前消毒：字段白名单 + 长度/数量上限，防止脏数据/超大请求撑爆库
export function sanitizeConv(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').replace(/[^\w-]/g, '').slice(0, 64);
  if (!id) return null;
  const now = Date.now();
  const p = (raw.params && typeof raw.params === 'object') ? raw.params : {};
  const conv = {
    id,
    ownerId: str(raw.ownerId, '', 80),   // 归属用户；'' = 无主（历史遗留数据，不向任何登录用户展示）
    title: str(raw.title, '未命名对话', 60),
    createdAt: num(raw.createdAt, now, 0, 1e15),
    updatedAt: num(raw.updatedAt, now, 0, 1e15),
    prompt: str(raw.prompt, '', 5000),
    mode: MODE_WHITELIST.includes(raw.mode) ? raw.mode : 't2va',
    videoTaskId: str(raw.videoTaskId, '', 80),       // 生成中刷新：后台任务的恢复凭证（完成后清空）
    videoAnchorIndex: Number.isInteger(Number(raw.videoAnchorIndex)) ? Math.max(-1, Number(raw.videoAnchorIndex)) : -1,   // 任务对应智能体消息下标
    params: {
      resolution: str(p.resolution, '720p', 20),
      aspectRatio: str(p.aspectRatio, '16:9', 20),
      quality: str(p.quality, '快速', 20),
      duration: num(p.duration, 5, 1, 120),
      width: num(p.width, 1280, 64, 5760),
      height: num(p.height, 720, 64, 5760),
      seed: Number.isInteger(Number(p.seed)) ? Number(p.seed) : -1,
      steps: num(p.steps, 5, 1, 200),
      flowShift: num(p.flowShift, 12, 0, 200),
      audioFlowShift: num(p.audioFlowShift, 3, 0, 200),
      // 本对话启用的智能体技能名（只留 [a-z0-9-] 合法名，服务端再按仓库白名单过滤）
      skills: Array.isArray(p.skills)
        ? p.skills.slice(0, 8).map(v => /^[a-z0-9-]+$/.test(String(v)) ? String(v) : '').filter(Boolean)
        : []
    },
    refs: Array.isArray(raw.refs)
      ? raw.refs.slice(0, 15).map(r => ({
          // 必须保留 id：输入阶段（尚未发送）的参考也靠它刷新后按 /api/refs/<id> 复原展示，丢了就只剩占位图
          id: str(r && r.id, '', 200),
          name: str(r && r.name, '', 200),
          kind: KIND_WHITELIST.includes(r && r.kind) ? r.kind : 'image'
        }))
      : [],
    turns: Array.isArray(raw.turns)
      ? raw.turns.slice(0, 80).map(t => ({
          role: (t && t.role === 'user') ? 'user' : 'assistant',
          content: str(t && t.content, '', 8000),
          thinking: str(t && t.thinking, '', 30000),
          result: (t && t.result && typeof t.result === 'object') ? {
            mode: MODE_WHITELIST.includes(t.result.mode) ? t.result.mode : null,
            prompt: str(t.result.prompt, '', 5000),
            questions: Array.isArray(t.result.questions) ? t.result.questions.slice(0, 5).map(q => str(q, '', 500)) : [],
            notes: str(t.result.notes, '', 5000),
            applied: !!(t.result.applied)
          } : null,
          video: (t && t.video && typeof t.video === 'object') ? {
            // 入库归一：OSS 直链回写还原为稳定路径
            url: mediaUrlToStable(str(t.video.url, '', 400)),
            meta: str(t.video.meta, '', 400)
          } : null,
          // 用户消息随气泡附带的参考快照（刷新/重开后仍能展示在气泡里）
          refs: Array.isArray(t && t.refs)
            ? t.refs.slice(0, 15).map(r => ({
                id: str(r && r.id, '', 200),
                name: str(r && r.name, '', 200),
                kind: KIND_WHITELIST.includes(r && r.kind) ? r.kind : 'image'
              }))
            : []
        }))
      : [],
    results: Array.isArray(raw.results)
      ? raw.results.slice(0, 30).map(r => ({
          // 入库归一：OSS 直链回写还原为稳定路径
          url: mediaUrlToStable(str(r && r.url, '', 400)),
          label: str(r && r.label, '', 80),
          meta: str(r && r.meta, '', 400)
        }))
      : []
  };
  return conv;
}

const parseJson = (s, d) => {
  if (s == null || s === '') return d;
  try { const v = JSON.parse(s); return v == null ? d : v; } catch (_) { return d; }
};

// 参考 id → OSS 直链（public/none 拼公开链，private 预签）；本地兑底或取不到 → ''（前端回退 /api/refs/<id> 302）
async function directRefUrl(id) {
  if (!id || !isOssEnabled() || !refExists(id)) return '';
  const meta = readRefMeta(id);
  if (!meta.objectKey) return '';
  try { return (await keyDirectOrPresigned(meta.objectKey)) || ''; } catch (_) { return ''; }
}

// 交付前端：把成片 url/poster 换成 OSS 预签名直链；
// 参考（用户气泡/会话级）也按 id 换成 OSS 直链 —— img/video/audio 浏览器直连 OSS，不再走后端 302 中转
async function convToOss(conv) {
  if (!conv) return conv;
  const results = await Promise.all((conv.results || []).map(async (r) => {
    if (!r || !r.url) return r;
    const [url, poster] = await Promise.all([mediaUrlToDirect(r.url), posterUrlToDirect(r.url)]);
    return { ...r, url, poster };
  }));
  // 收集全部参考 id（会话级 + 各轮次气泡），去重后一次性解析直链
  const allRefIds = [];
  for (const r of conv.refs || []) if (r && r.id) allRefIds.push(r.id);
  for (const t of conv.turns || []) for (const r of (t && t.refs) || []) if (r && r.id) allRefIds.push(r.id);
  const refUrls = {};
  await Promise.all([...new Set(allRefIds)].map(async (id) => { refUrls[id] = await directRefUrl(id); }));
  const attachRefUrl = (r) => (r && r.id && refUrls[r.id]) ? { ...r, url: refUrls[r.id] } : r;
  const refs = (conv.refs || []).map(attachRefUrl);
  const turns = await Promise.all((conv.turns || []).map(async (t) => {
    if (!t) return t;
    let turn = t;
    if (t.refs && t.refs.some(r => r && r.id && refUrls[r.id])) turn = { ...turn, refs: turn.refs.map(attachRefUrl) };
    if (!turn.video || !turn.video.url) return turn;
    const [url, poster] = await Promise.all([mediaUrlToDirect(turn.video.url), posterUrlToDirect(turn.video.url)]);
    return { ...turn, video: { ...turn.video, url, poster } };
  }));
  return { ...conv, refs, turns, results };
}

// 列表所需摘要：只返回侧栏渲染字段（id/标题/时间/条数等），不携带 turns/results 明细及
// OSS 预签名直链签名，避免每次打开页面都拉全量内容并逐个签名；明细按需 GET 单条获取。
function rowToSummary(row) {
  if (!row) return null;
  const d = row.get({ plain: true });
  const turns = parseJson(d.turns, []);
  const results = parseJson(d.results, []);
  return {
    id: d.id,
    ownerId: d.ownerId,
    title: d.title,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    prompt: str(d.prompt, '', 300),          // 仅预览用，截断即可
    mode: MODE_WHITELIST.includes(d.mode) ? d.mode : 't2va',
    videoTaskId: d.videoTaskId || '',        // 生成中刷新：恢复凭证（列表展示「生成中」状态用）
    turnCount: Array.isArray(turns) ? turns.length : 0,
    resultCount: Array.isArray(results) ? results.length : 0
  };
}

// 数据库行 → 前端对象（重新过一遍 sanitizeConv，保证形状一致并过滤遗留脏字段）
function rowToConv(row) {
  if (!row) return null;
  const d = row.get({ plain: true });
  return sanitizeConv({
    id: d.id,
    ownerId: d.ownerId,
    title: d.title,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    prompt: d.prompt,
    mode: d.mode,
    videoTaskId: d.videoTaskId,
    videoAnchorIndex: d.videoAnchorIndex,
    params: parseJson(d.params, {}),
    refs: parseJson(d.refs, []),
    turns: parseJson(d.turns, []),
    results: parseJson(d.results, [])
  });
}
function convToRow(conv) {
  return {
    ...conv,
    params: JSON.stringify(conv.params || {}),
    refs: JSON.stringify(conv.refs || []),
    turns: JSON.stringify(conv.turns || []),
    results: JSON.stringify(conv.results || [])
  };
}
// 供数据库迁移复用
export function convToRowsForImport(arr) {
  return arr.map(sanitizeConv).filter(Boolean).map(convToRow);
}

// ---- REST handlers（全部需要登录，且仅操作本人对话）----
// GET /api/conversations：仅返回侧栏列表所需摘要（明细由 GET /api/conversations/:id 按需获取）
export async function listConversations(req, res) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const rows = await models.Conversation.findAll({
    where: { ownerId: user.id },
    order: [['updatedAt', 'DESC']]
  });
  const list = rows.map(rowToSummary).filter(Boolean);
  log(`[conv] ${user.username} list -> ${list.length} 条（摘要）`);
  sendJson(res, 200, list);
}

// GET /api/conversations/:id：按需返回单条完整对话（含 turns/results 与 OSS 直链），打开时才查询
// 未找到返回 404（前端回退到已缓存的摘要展示）
export async function getConversation(req, res, id) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const row = await models.Conversation.findOne({ where: { id, ownerId: user.id } });
  if (!row) return sendJson(res, 404, { error: '对话不存在' });
  const conv = await convToOss(rowToConv(row));
  log(`[conv] ${user.username} get ${id}`);
  sendJson(res, 200, conv);
}

export async function upsertConversation(req, res, id) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  let body = {};
  try { body = await readJsonBody(req); }
  catch (e) { return sendJson(res, 400, { error: e.message }); }
  const conv = sanitizeConv({ ...body, id, ownerId: user.id });
  if (!conv) return sendJson(res, 400, { error: '缺少有效 id' });

  const where = { id: conv.id, ownerId: user.id };
  const values = convToRow(conv);
  const [row, created] = await models.Conversation.findOrCreate({ where, defaults: values });
  if (!created) await row.update({ updatedAt: conv.updatedAt, ...values });
  // 每人保留最近 MAX_PER_USER 条，多用户互不挤占
  const total = await models.Conversation.count({ where: { ownerId: user.id } });
  if (total > MAX_PER_USER) {
    const overflow = await models.Conversation.findAll({
      where: { ownerId: user.id },
      order: [['updatedAt', 'ASC']],
      limit: total - MAX_PER_USER
    });
    if (overflow.length) {
      await models.Conversation.destroy({ where: { id: overflow.map(r => r.id) } });
      log(`[conv] ${user.username} 容量清理 -> 移除 ${overflow.length} 条最旧对话`);
    }
  }
  log(`[conv] ${user.username} save ${conv.id}（当前 ${Math.min(total, MAX_PER_USER)} 条）`);
  return sendJson(res, 200, { ok: true, id: conv.id });
}

export async function deleteConversation(req, res, id) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const n = await models.Conversation.destroy({ where: { id, ownerId: user.id } });
  if (!n) return sendJson(res, 404, { error: '未找到' });
  log(`[conv] ${user.username} delete ${id}`);
  return sendJson(res, 200, { ok: true });
}

export async function clearConversations(req, res) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  // 仅清空当前用户自己的对话，保留其他用户数据
  await models.Conversation.destroy({ where: { ownerId: user.id } });
  log(`[conv] ${user.username} clear all（本人对话已清空）`);
  return sendJson(res, 200, { ok: true });
}
