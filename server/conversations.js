import fs from 'fs';
import path from 'path';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson, readJsonBody } from './util.js';
import { authUser } from './users.js';

// ===== 历史对话：后端为唯一数据源（server/data/conversations.json）=====
// REST API（对话按用户绑定 ownerId，全部需要登录，仅操作本人数据）：
//   GET    /api/conversations           → 当前登录用户的全部对话（按 updatedAt 倒序）
//   PUT    /api/conversations/:id       → 新建 / 覆盖保存本人对话
//   DELETE /api/conversations/:id       → 删除本人对话
//   DELETE /api/conversations           → 清空当前登录用户全部对话

const MODE_WHITELIST = ['t2va', 'first_frame', 'first_last', 'image', 'image_audio', 'video', 'mixed'];
const KIND_WHITELIST = ['image', 'video', 'audio'];

const num = (v, d, min, max) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
// v 为 null/undefined/空串 时返回默认值 d，否则返回截断后的 v（注意：必须使用默认值，否则空字段会变成空串）
const str = (v, d, max) => {
  const s = (v == null || v === '') ? (d == null ? '' : String(d)) : String(v);
  return s.slice(0, max);
};

// 入库前消毒：字段白名单 + 长度/数量上限，防止脏数据/超大请求撑爆磁盘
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
            url: str(t.video.url, '', 400),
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
          url: str(r && r.url, '', 400),
          label: str(r && r.label, '', 80),
          meta: str(r && r.meta, '', 400)
        }))
      : []
  };
  return conv;
}

let cache = null;

function ready() {
  if (cache === null) {
    try {
      const raw = fs.readFileSync(CONFIG.convFile, 'utf8');
      const arr = raw ? JSON.parse(raw) : [];
      cache = Array.isArray(arr) ? arr.filter(c => c && c.id).map(sanitizeConv).filter(Boolean) : [];
    } catch (_) { cache = []; }
  }
  return cache;
}

// 原子写：临时文件 + rename，避免写一半损坏
function persist() {
  const list = ready();
  list.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  // 容量上限：按用户各保留最近 300 条（多用户互不挤占）
  const perUser = {};
  const kept = [];
  for (const c of list) {
    const k = c.ownerId || '';
    if ((perUser[k] || 0) >= 300) continue;
    perUser[k] = (perUser[k] || 0) + 1;
    kept.push(c);
  }
  fs.mkdirSync(path.dirname(CONFIG.convFile), { recursive: true });
  const tmp = CONFIG.convFile + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(kept), 'utf8');
  fs.renameSync(tmp, CONFIG.convFile);
}

// ---- REST handlers（全部需要登录，且仅操作本人对话）----
export function listConversations(req, res) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const list = ready()
    .filter(c => c.ownerId === user.id)
    .map(sanitizeConv)
    .filter(Boolean);
  log(`[conv] ${user.username} list -> ${list.length} 条`);
  sendJson(res, 200, list);
}

export async function upsertConversation(req, res, id) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  let body = {};
  try { body = await readJsonBody(req); }
  catch (e) { return sendJson(res, 400, { error: e.message }); }
  const conv = sanitizeConv({ ...body, id, ownerId: user.id });
  if (!conv) return sendJson(res, 400, { error: '缺少有效 id' });
  const list = ready();
  // 仅覆盖本人对话（同 id 的他人对话不可见、不可写）
  const i = list.findIndex(c => c.id === conv.id && c.ownerId === user.id);
  if (i >= 0) list[i] = conv;
  else list.push(conv);
  try { persist(); log(`[conv] ${user.username} save ${conv.id} (${user.username} ${list.filter(c => c.ownerId === user.id).length} 条)`); return sendJson(res, 200, { ok: true, id: conv.id }); }
  catch (e) { return sendJson(res, 500, { error: '保存失败: ' + e.message }); }
}

export function deleteConversation(req, res, id) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const list = ready();
  const i = list.findIndex(c => c.id === id && c.ownerId === user.id);
  if (i < 0) return sendJson(res, 404, { error: '未找到' });
  list.splice(i, 1);
  try { persist(); log(`[conv] ${user.username} delete ${id}`); return sendJson(res, 200, { ok: true }); }
  catch (e) { return sendJson(res, 500, { error: '删除失败: ' + e.message }); }
}

export function clearConversations(req, res) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  const list = ready();
  // 仅清空当前用户自己的对话，保留其他用户数据
  const keep = list.filter(c => c.ownerId !== user.id);
  cache = keep;
  try { persist(); log(`[conv] ${user.username} clear all (${user.username} 对话已清空)`); return sendJson(res, 200, { ok: true }); }
  catch (e) { return sendJson(res, 500, { error: '清空失败: ' + e.message }); }
}
