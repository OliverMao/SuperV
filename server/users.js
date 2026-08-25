// ===== 用户系统（账户表先写成变量，后续可平滑替换为数据库/Redis）=====
import crypto from 'crypto';
import { sendJson, readJsonBody } from './util.js';
import { log } from './logger.js';

// 预置内置管理员（方便首次登录；占位可删）。密码仅存 SHA-256 摘要，不存明文。
function hashPwd(pwd) {
  return crypto.createHash('sha256').update(String(pwd)).digest('hex');
}

// 用户账户表（内存变量）：[{ id, username, nickname, passwordHash, createdAt }]
export const USERS = [
  {
    id: 'u_admin',
    username: 'admin',
    nickname: '管理员',
    passwordHash: hashPwd('admin123'),
    createdAt: Date.now()
  }
];

// 会话表：token -> { userId, createdAt }（内存变量；服务重启后需重新登录）
const SESSIONS = new Map();
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;   // token 7 天有效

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
  if (Date.now() - s.createdAt > TOKEN_TTL_MS) { SESSIONS.delete(token); return null; }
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
  log(`新用户注册: ${username}`);

  // 注册成功直接发放 token，用户无需再登录
  const token = newToken();
  SESSIONS.set(token, { userId: user.id, createdAt: Date.now() });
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
  return sendJson(res, 200, { token, user: publicUser(user) });
}

// POST /api/auth/logout  （Bearer token 失效）
export async function logout(req, res) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (token) SESSIONS.delete(token);
  return sendJson(res, 200, { ok: true });
}

// GET /api/auth/me  → 校验 token 并返回当前用户，供启动恢复登录态
export function me(req, res) {
  const user = authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  return sendJson(res, 200, { user: publicUser(user) });
}
