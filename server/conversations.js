import { models } from './db/index.js';
import { log } from './logger.js';
import { sendJson, readJsonBody } from './util.js';
import { authUser } from './users.js';
import { mediaUrlToStable, mediaUrlToDirect, posterUrlToDirect } from './oss.js';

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
      audioFlowShift: num(p.audioFlowShift, 3, 0, 200)
    },
    refs: Array.isArray(raw.refs)
      ? raw.refs.slice(0, 15).map(r => ({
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

// 交付前端：把成片 url/poster 换成 OSS 预签名直链（播放/缩略图浏览器直连 OSS，不走后端）
async function convToOss(conv) {
  if (!conv) return conv;
  const results = await Promise.all((conv.results || []).map(async (r) => {
    if (!r || !r.url) return r;
    const [url, poster] = await Promise.all([mediaUrlToDirect(r.url), posterUrlToDirect(r.url)]);
    return { ...r, url, poster };
  }));
  const turns = await Promise.all((conv.turns || []).map(async (t) => {
    if (!t || !t.video || !t.video.url) return t;
    const [url, poster] = await Promise.all([mediaUrlToDirect(t.video.url), posterUrlToDirect(t.video.url)]);
    return { ...t, video: { ...t.video, url, poster } };
  }));
  return { ...conv, results, turns };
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
export async function listConversations(req, res) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const rows = await models.Conversation.findAll({
    where: { ownerId: user.id },
    order: [['updatedAt', 'DESC']]
  });
  const list = await Promise.all(rows.map(rowToConv).filter(Boolean).map(convToOss));
  log(`[conv] ${user.username} list -> ${list.length} 条`);
  sendJson(res, 200, list);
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
