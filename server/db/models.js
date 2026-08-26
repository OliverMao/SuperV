// ===== ORM 数据模型（Sequelize，方言无关）=====
// 所有表结构集中定义在这里；底层是 SQLite 还是 MySQL 由 config.db.dialect 决定，
// 切换方言时模型代码零改动。
// 约定：
//   · 主键/ID 用 String（应用侧生成），时间一律 BIGINT（毫秒时间戳），
//     这样 SQLite 与 MySQL 行为一致（BIGINT 在 SQLite 原生整数、在 MySQL 返回字符串，
//     读取时统一 Number() 归一化）。
//   · 嵌套结构（params/refs/turns/results/config）以 JSON 字符串存 TEXT 列，
//     两层方言通用，避免逐列映射的迁移负担。
import { DataTypes } from 'sequelize';

export function defineModels(db) {
  // SQLite 忽略 TEXT 长度选项（会打警告）且天然无长度上限；仅 MySQL 需要 medium/long 映射
  const isMysql = db.getDialect() === 'mysql';
  const TEXT = DataTypes.TEXT;
  const TEXT_MED = isMysql ? DataTypes.TEXT('medium') : DataTypes.TEXT;
  const TEXT_LONG = isMysql ? DataTypes.TEXT('long') : DataTypes.TEXT;
  // ---- 用户账户 ----
  const User = db.define('User', {
    id: { type: DataTypes.STRING(64), primaryKey: true },        // u_xxx
    username: { type: DataTypes.STRING(80), allowNull: false, unique: true },
    nickname: { type: DataTypes.STRING(60), allowNull: false },
    passwordHash: { type: DataTypes.STRING(128), allowNull: false },   // SHA-256 摘要
    createdAt: { type: DataTypes.BIGINT, allowNull: false }
  }, { tableName: 'users', timestamps: false });

  // ---- 登录会话（token）----
  const Session = db.define('Session', {
    token: { type: DataTypes.STRING(64), primaryKey: true },
    userId: { type: DataTypes.STRING(64), allowNull: false },
    createdAt: { type: DataTypes.BIGINT, allowNull: false }
  }, { tableName: 'sessions', timestamps: false });

  // ---- 历史对话 ----
  const Conversation = db.define('Conversation', {
    id: { type: DataTypes.STRING(64), primaryKey: true },
    ownerId: { type: DataTypes.STRING(80), allowNull: false, defaultValue: '' },
    title: { type: DataTypes.STRING(60), allowNull: false, defaultValue: '' },
    prompt: { type: DataTypes.TEXT, allowNull: false, defaultValue: '' },       // ≤5KB
    mode: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 't2va' },
    videoTaskId: { type: DataTypes.STRING(80), allowNull: false, defaultValue: '' },
    videoAnchorIndex: { type: DataTypes.INTEGER, allowNull: false, defaultValue: -1 },
    params: { type: TEXT_MED, allowNull: false, defaultValue: '{}' },   // JSON
    refs: { type: TEXT_MED, allowNull: false, defaultValue: '[]' },     // JSON
    turns: { type: TEXT_LONG, allowNull: false, defaultValue: '[]' },   // JSON
    results: { type: TEXT_LONG, allowNull: false, defaultValue: '[]' },    // JSON
    createdAt: { type: DataTypes.BIGINT, allowNull: false },
    updatedAt: { type: DataTypes.BIGINT, allowNull: false }
  }, { tableName: 'conversations', timestamps: false });

  // ---- 资产库 ----
  const Asset = db.define('Asset', {
    id: { type: DataTypes.STRING(80), primaryKey: true },
    ownerId: { type: DataTypes.STRING(80), allowNull: false, defaultValue: '' },
    type: { type: DataTypes.STRING(10), allowNull: false, defaultValue: 'video' },   // video|image|audio
    url: { type: DataTypes.STRING(512), allowNull: false },
    name: { type: DataTypes.STRING(120), allowNull: false, defaultValue: '' },
    mode: { type: DataTypes.STRING(20), allowNull: false, defaultValue: 't2va' },
    modeLabel: { type: DataTypes.STRING(40), allowNull: false, defaultValue: '' },
    prompt: { type: TEXT_MED, allowNull: false, defaultValue: '' },
    meta: { type: DataTypes.STRING(512), allowNull: false, defaultValue: '' },
    config: { type: TEXT_MED, allowNull: false, defaultValue: '{}' }, // JSON
    refs: { type: TEXT_MED, allowNull: false, defaultValue: '[]' },   // JSON
    conversationId: { type: DataTypes.STRING(80), allowNull: false, defaultValue: '' },
    conversationTitle: { type: DataTypes.STRING(60), allowNull: false, defaultValue: '' },
    createdAt: { type: DataTypes.BIGINT, allowNull: false }
  }, { tableName: 'assets', timestamps: false });

  return { User, Session, Conversation, Asset };
}

// 补充索引（表创建后调用）。MySQL 下 (ownerId, url) 用前缀索引规避 utf8mb4 键长上限；
// SQLite 直接用整列即可；建立前清旧（幂等，失败即已存在，忽略）。
export async function buildIndexes(db) {
  const q = db.getQueryInterface();
  const isMysql = db.getDialect() === 'mysql';

  await q.addIndex('sessions', ['userId'], { name: 'sessions_user_id' }).catch(() => {});

  // 对话：ownerId + updatedAt 是核心访问路径（登录用户按时间倒序拉取、按容量清理）
  await q.addIndex('conversations', ['ownerId', 'updatedAt'], { name: 'conv_owner_updated' }).catch(() => {});

  // 资产：ownerId 列表 + (ownerId, url) 幂等去重
  await q.addIndex('assets', ['ownerId'], { name: 'assets_owner_id' }).catch(() => {});
  const urlIdx = isMysql ? ['ownerId', db.literal('url(255)')] : ['ownerId', 'url'];
  await q.addIndex('assets', urlIdx, { name: 'assets_owner_url' }).catch(() => {});
}
