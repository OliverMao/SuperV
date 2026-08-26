// ===== 数据库引擎（Sequelize，SQLAlchemy 风格的 ORM 层）=====
// - 当前默认 SQLite：server/data/app.db（sqlite3 驱动，已随依赖安装）
// - 迁移 MySQL 无需改代码：置环境变量 DB_DIALECT=mysql 等即可（见 config.js db 段）
// 对外暴露 live binding：db（Sequelize 实例）、models（{ User, Session, Conversation, Asset }）。
// 注意：模块加载时不建连，由 index.js 启动时 await initDb() 之后才可用（业务代码只在调用期读取）。
import fs from 'fs';
import path from 'path';
import { Sequelize } from 'sequelize';
import { CONFIG } from '../config.js';
import { log } from '../logger.js';
import { defineModels, buildIndexes } from './models.js';

export let db = null;
export let models = null;

function createInstance() {
  const cfg = CONFIG.db;
  if (cfg.dialect === 'mysql') {
    return new Sequelize(cfg.database, cfg.user, cfg.password, {
      host: cfg.host,
      port: cfg.port,
      dialect: 'mysql',
      logging: false,
      define: { charset: 'utf8mb4', collate: 'utf8mb4_unicode_ci' },
      pool: { max: 10, min: 1, idle: 10000 }
    });
  }
  // ---- SQLite ----
  fs.mkdirSync(path.dirname(cfg.sqliteFile), { recursive: true });
  return new Sequelize({
    dialect: 'sqlite',
    storage: cfg.sqliteFile,
    logging: false,
    pool: { max: 1, min: 1 }   // SQLite 单写者：串行连接，避免并发写锁冲突
  });
}

export async function initDb() {
  db = createInstance();
  await db.authenticate();

  // SQLite：WAL + busy_timeout，缓解多连接读写时的锁等待
  if (db.getDialect() === 'sqlite') {
    await db.query('PRAGMA journal_mode=WAL;');
    await db.query('PRAGMA busy_timeout=5000;');
    await db.query('PRAGMA foreign_keys=OFF;');
  }

  models = defineModels(db);
  await db.sync();              // 建表（幂等；后续 schema 演进由 sync 补齐新列）
  await buildIndexes(db);
  log(`[db] 已连接（dialect=${CONFIG.db.dialect}${CONFIG.db.dialect === 'sqlite' ? ', ' + CONFIG.db.sqliteFile : ', ' + CONFIG.db.host + ':' + CONFIG.db.port + '/' + CONFIG.db.database}）`);
  return db;
}

export async function closeDb() {
  try { if (db) await db.close(); } catch (_) {}
}
