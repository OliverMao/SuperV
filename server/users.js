// ===== 用户系统 =====
// 用户账户表 + 登录会话（token）都持久化到磁盘（server/data/users.json / sessions.json），
// 服务器重启后：
//   · 已注册用户账号仍然存在，可正常登录；
//   · 已发放的 token 仍然有效（7 天 TTL），前端刷新不会因重启被强制登出，
//   · 历史对话 / 资产按 ownerId 的绑定关系也才真正稳定（此前账号在内存里，重启即消失）。
// 内置管理员 admin/admin123 始终兜底可用（每次启动重建，不入盘）。
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { CONFIG } from './config.js';
import { sendJson, readJsonBody } from './util.js';
import { log } from './logger.js';

// 密码仅存 SHA-256 摘要，不存明文。
function hashPwd(pwd) {
  return crypto.createHash('sha256').update(String(pwd)).digest('hex');
}

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;   // token 7 天有效

const builtinAdmin = () => ({
  id: 'u_admin',
  username: 'admin',
  nickname: '管理员',
  passwordHash: hashPwd('admin123'),
  createdAt: Date.now()
});

// ---- 用户账户表（磁盘为唯一数据源；内置 admin 兜底）----
function sanitizeUser(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').replace(/[^\w-]/g, '').slice(0, 64);
  const username = String(raw.username || '').trim().toLowerCase();
  if (!id || !username) return null;
  const passwordHash = String(raw.passwordHash || '').slice(0, 128);
  if (!passwordHash) return null;   // 无密码摘要的记录视为损坏，剔除
  return {
    id,
    username,
    nickname: String(raw.nickname || '').trim().slice(0, 40) || username,
    passwordHash,
    createdAt: Number(raw.createdAt) || Date.now()
  };
}

let USERS = [];
function loadUsers() {
  const builtin = [builtinAdmin()];
  try {
    const raw = fs.readFileSync(CONFIG.userFile, 'utf8');
    const arr = raw ? JSON.parse(raw) : [];
    const loaded = (Array.isArray(arr) ? arr : [])
      .map(sanitizeUser)
      .filter(Boolean)
      .filter(u => u.id !== 'u_admin');   // 内置 admin 不落盘，避免文件里出现冲突副本
    USERS = [...builtin, ...loaded];
  } catch (_) { USERS = builtin; }        // 文件缺失/损坏：仅内置 admin
}
function persistUsers() {
  try {
    fs.mkdirSync(path.dirname(CONFIG.userFile), { recursive: true });
    const tmp = CONFIG.userFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(USERS.filter(u => u.id !== 'u_admin')), 'utf8');
    fs.renameSync(tmp, CONFIG.userFile);
  } catch (e) { log(`[users] persist error: ${e.message}`); }
}
loadUsers();
log(`[users] 启动：${USERS.length} 个账户（含内置 admin）`);

// ---- 会话表：token -> { userId, createdAt }（持久化，重启不登出）----
const SESSIONS = new Map();
function loadSessions() {
  try {
    const raw = fs.readFileSync(CONFIG.sessionFile, 'utf8');
    const arr = raw ? JSON.parse(raw) : [];
    if (Array.isArray(arr)) {
      const now = Date.now();
      for (const s of arr) {
        if (!s || typeof s !== 'object') continue;
        const token = String(s.token || '');
        const userId = String(s.userId || '');
        const createdAt = Number(s.createdAt) || 0;
        if (!token || !userId || now - createdAt > TOKEN_TTL_MS) continue;   // 过期直接丢弃
        SESSIONS.set(token, { userId, createdAt });
      }
    }
  } catch (_) {}
  if (SESSIONS.size) persistSessions();   // 清理过期后同步落盘
}
function persistSessions() {
  try {
    fs.mkdirSync(path.dirname(CONFIG.sessionFile), { recursive: true });
    const arr = [];
    for (const [token, s] of SESSIONS) arr.push({ token, userId: s.userId, createdAt: s.createdAt });
    const tmp = CONFIG.sessionFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(arr), 'utf8');
    fs.renameSync(tmp, CONFIG.sessionFile);
  } catch (e) { log(`[users] sessions persist error: ${e.message}`); }
}
loadSessions();
log(`[users] 启动：${SESSIONS.size} 个有效会话`);

// 公开信息（绝不暴露 passwordHash）
function publicUser(u) {
  return { id: u.id, username: u.username, nickname: u.nickname, createdAt: u.createdAt };
}
function findUserByName(username) {
  return USERS.find(u => u.username === String(username || '').trim().toLowerCase());
}
function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

// 校验 Authorization: Bearer <token> 是否有效，返回用户对象（无效返回 null）
export function authUser(req) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const s = SESSIONS.get(token);
  if (!s) return null;
  if (Date.now() - s.createdAt > TOKEN_TTL_MS) {
    SESSIONS.delete(token);
    return null;
  }
  return USERS.find(u => u.id === s.userId) || null;
}

// POST /api/auth/register  { username, nickname?, password }
export async function register(req, res) {
  const body = await readJsonBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const nickname = String(body.nickname || '').trim() || username;
  const password = String(body.password || '');

  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
    return sendJson(res, 400, { error: '用户名需为 3-20 位字母、数字或下划线' });
  }
  if (password.length < 6) {
    return sendJson(res, 400, { error: '密码至少 6 位' });
  }
  if (findUserByName(username)) {
    return sendJson(res, 409, { error: '该用户名已被注册' });
  }

  const user = {
    id: 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    username,
    nickname,
    passwordHash: hashPwd(password),
    createdAt: Date.now()
  };
  USERS.push(user);
  persistUsers();
  log(`新用户注册: ${username}（落盘）`);

  // 注册成功直接发放 token，用户无需再登录
  const token = newToken();
  SESSIONS.set(token, { userId: user.id, createdAt: Date.now() });
  persistSessions();
  return sendJson(res, 200, { token, user: publicUser(user) });
}

// POST /api/auth/login  { username, password }
export async function login(req, res) {
  const body = await readJsonBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');

  const user = findUserByName(username);
  if (!user || user.passwordHash !== hashPwd(password)) {
    return sendJson(res, 401, { error: '用户名或密码错误' });
  }

  const token = newToken();
  SESSIONS.set(token, { userId: user.id, createdAt: Date.now() });
  persistSessions();
  return sendJson(res, 200, { token, user: publicUser(user) });
}

// POST /api/auth/logout  （Bearer token 失效）
export async function logout(req, res) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (token && SESSIONS.delete(token)) persistSessions();
  return sendJson(res, 200, { ok: true });
}

// GET /api/auth/me  → 校验 token 并返回当前用户，供启动恢复登录态
export function me(req, res) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  return sendJson(res, 200, { user: publicUser(user) });
}
