import fs from 'fs';
import path from 'path';
import { CONFIG } from './config.js';

// 统一日志：控制台 + server/data/server.log 追加
export function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  fs.mkdir(path.dirname(CONFIG.logFile), { recursive: true }, () => {
    fs.appendFile(CONFIG.logFile, line + '\n', () => {});
  });
}
