// ===== 一次性迁移：旧 JSON 落盘（server/data/*.json）→ SQLite 数据库 =====
// 首次启动（对应表为空）时从旧 JSON 导入历史数据，成功后把 JSON 改名 .bak 备份，
// 后续启动直接走数据库，不再回读 JSON。
import fs from 'fs';
import path from 'path';
import { CONFIG } from '../config.js';
import { log } from '../logger.js';
import { models } from './index.js';
import { sanitizeUser, TOKEN_TTL_MS } from '../users.js';
import { convToRowsForImport } from '../conversations.js';
import { assetRowsForImport, seedAssetsIfEmpty } from '../assets.js';

function readJson(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}
function backup(file) {
  try {
    if (fs.existsSync(file)) fs.renameSync(file, file + '.bak');   // 迁移成功后转 .bak 备份
  } catch (_) {}
}

// 导入单个集合：表非空 / 无旧数据 / 无效数据 → 跳过；成功则导入并转 .bak
async function importCollection(name, file, model, toRows) {
  if (await model.count() > 0) return false;      // 表已有数据（本次或历史），直接跳过
  const arr = readJson(file);
  if (!Array.isArray(arr) || arr.length === 0) return false;
  const rows = toRows(arr);
  if (!rows.length) return false;
  await model.bulkCreate(rows, { ignoreDuplicates: true });
  log(`[migrate] ${name}：从 ${path.basename(file)} 导入 ${rows.length} 条`);
  backup(file);
  return true;
}

// 启动时调用（initDb 建表之后）：
//   · users / sessions / conversations / assets 依次从旧 JSON 导入（表为空时）
//   · 旧 assets.json 缺失或为空时，从对话导入既有成片做种子（与旧版行为一致）
export async function migrateFromJson() {
  try {
    await importCollection('用户账户', CONFIG.userFile, models.User,
      (arr) => arr.map(sanitizeUser).filter(Boolean));
    await importCollection('登录会话', CONFIG.sessionFile, models.Session,
      (arr) => {
        const now = Date.now();
        return (Array.isArray(arr) ? arr : [])
          .filter(s => s && s.token && s.userId && now - Number(s.createdAt) <= TOKEN_TTL_MS && now - Number(s.createdAt) >= 0)
          .map(s => ({ token: String(s.token).slice(0, 64), userId: String(s.userId).slice(0, 64), createdAt: Number(s.createdAt) || now }));
      });
    await importCollection('历史对话', CONFIG.convFile, models.Conversation, convToRowsForImport);

    // 资产：优先从旧 assets.json 导入；否则从对话成片做种子（仅表为空时）
    const assetCount = await models.Asset.count();
    if (assetCount === 0) {
      const arr = readJson(CONFIG.assetFile);
      const rows = Array.isArray(arr) && arr.length ? assetRowsForImport(arr) : [];
      if (rows.length) {
        await models.Asset.bulkCreate(rows, { ignoreDuplicates: true });
        log(`[migrate] 资产库：从 ${path.basename(CONFIG.assetFile)} 导入 ${rows.length} 条`);
        backup(CONFIG.assetFile);
      } else {
        await seedAssetsIfEmpty();   // 旧资产文件缺失/为空 → 从对话种子（内部自带日志与空表判断）
      }
    }
  } catch (e) {
    log(`[migrate] 旧数据导入失败（不影响继续，仍以数据库为准）: ${e && e.message || e}`);
  }
}
