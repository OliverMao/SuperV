// ===== 用户系统（DB 持久化：users / sessions 两张表）=====
// 用户账户表 + 登录会话（token）都落盘到数据库（server/data/app.db，Sequelize 管理），
// 服务器重启后：
//   · 已注册用户账号仍然存在，可正常登录；
//   · 已发放的 token 仍然有效（7 天 TTL），前端刷新不会因重启被强制登出；
//   · 历史对话 / 资产按 ownerId 的绑定关系稳定。
// 内置管理员 admin/admin123 始终兜底可用（每次启动重建，不入库）。
import crypto from 'crypto';
import { models, db } from './db/index.js';
import { sendJson, readJsonBody } from './util.js';
import { log } from './logger.js';

// 密码仅存 SHA-256 摘要，不存明文。
function hashPwd(pwd) {
  return crypto.createHash('sha256').update(String(pwd)).digest('hex');
}

const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;   // token 7 天有效
export { TOKEN_TTL_MS };

const builtinAdmin = () => ({
  id: 'u_admin',
  username: 'admin',
  nickname: '管理员',
  passwordHash: hashPwd('admin123'),
  createdAt: Date.now()
});

// 入库消毒（与旧的 JSON 文件格式兼容：迁移期复用同一套校验）
export function sanitizeUser(raw) {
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

// 启动初始化：清理过期会话；返回已注册用户数（不含内置 admin）
export async function initUserStore() {
  const now = Date.now();
  const expired = await models.Session.count({ where: { createdAt: { [db.Sequelize.Op.lt]: now - TOKEN_TTL_MS } } });
  if (expired) {
    await models.Session.destroy({ where: { createdAt: { [db.Sequelize.Op.lt]: now - TOKEN_TTL_MS } } });
    log(`[db] 清理超时会话 ${expired} 个`);
  }
  const users = await models.User.count();
  log(`[users] 启动：${users + 1} 个账户（含内置 admin）`);
  return users;
}

// 公开信息（绝不暴露 passwordHash）
function publicUser(u) {
  return { id: u.id, username: u.username, nickname: u.nickname, createdAt: Number(u.createdAt) };
}
async function findUserByName(username) {
  const name = String(username || '').trim().toLowerCase();
  if (name === 'admin') return builtinAdmin();
  const u = await models.User.findOne({ where: { username: name } });
  return u || null;
}
async function findUserById(id) {
  if (id === 'u_admin') return builtinAdmin();
  const u = await models.User.findByPk(id);
  return u || null;
}
function newToken() {
  return crypto.randomBytes(24).toString('hex');
}

// 校验 Authorization: Bearer <token> 是否有效，返回用户对象（无效返回 null）
export async function authUser(req) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return null;
  const s = await models.Session.findByPk(token);
  if (!s) return null;
  if (Date.now() - Number(s.createdAt) > TOKEN_TTL_MS) {
    await models.Session.destroy({ where: { token } }).catch(() => {});
    return null;
  }
  return findUserById(String(s.userId));
}

// 登录成功/注册成功：发 token 会话，返回 token+user（token 为 48 位随机 hex，基本无碰撞）
async function grantSession(res, user) {
  const token = newToken();
  await models.Session.create({ token, userId: user.id, createdAt: Date.now() });
  return sendJson(res, 200, { token, user: publicUser(user) });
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
  if (await findUserByName(username)) {
    return sendJson(res, 409, { error: '该用户名已被注册' });
  }

  const user = sanitizeUser({
    id: 'u_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    username,
    nickname,
    passwordHash: hashPwd(password),
    createdAt: Date.now()
  });
  try {
    await models.User.create(user);
  } catch (e) {
    // 并发同名注册：另一请求先落库 → 按其已存在处理
    if (/unique/i.test(String(e && e.name))) return sendJson(res, 409, { error: '该用户名已被注册' });
    log(`[users] register error: ${e && e.message || e}`);
    return sendJson(res, 500, { error: '注册失败，请稍后重试' });
  }
  log(`新用户注册: ${username}（落库）`);
  // 注册成功直接发放 token，用户无需再登录
  return grantSession(res, user);
}

// POST /api/auth/login  { username, password }
export async function login(req, res) {
  const body = await readJsonBody(req);
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');

  const user = await findUserByName(username);
  if (!user || user.passwordHash !== hashPwd(password)) {
    return sendJson(res, 401, { error: '用户名或密码错误' });
  }
  return grantSession(res, user);
}

// POST /api/auth/logout  （Bearer token 失效）
export async function logout(req, res) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (token) await models.Session.destroy({ where: { token } }).catch(() => {});
  return sendJson(res, 200, { ok: true });
}

// GET /api/auth/me  → 校验 token 并返回当前用户，供启动恢复登录态
export async function me(req, res) {
  const user = await authUser(req);
  if (!user) return sendJson(res, 401, { error: '未登录或登录已过期' });
  return sendJson(res, 200, { user: publicUser(user) });
}
