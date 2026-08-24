import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

// 全部路径/参数集中在这里，避免散落
export const CONFIG = {
  port: parseInt(process.env.PORT || '8090', 10),
  upstream: (process.env.UPSTREAM || 'http://10.127.48.252:32465').replace(/\/+$/, ''),

  // 静态前端（Vue 构建产物）
  dist: path.join(ROOT, 'dist'),
  legacy: path.join(ROOT, 'public'),

  // 视频结果暂存（7 天自动清理；历史对话会保存结果 URL，保证可复原播放）
  videoDir: path.join(__dirname, 'data', 'videos'),
  videoTtlMs: 7 * 24 * 60 * 60 * 1000,

  // 历史对话 JSON 存储（后端为唯一数据源）
  dataDir: path.join(__dirname, 'data'),
  convFile: path.join(__dirname, 'data', 'conversations.json'),
  logFile: path.join(__dirname, 'data', 'server.log'),

  // pi 智能体工作目录（仍在项目根 agent/，与开发 pi 隔离）
  agentDir: path.join(ROOT, 'agent'),
  agentPiDir: path.join(ROOT, 'agent', '.pi'),
  agentSessionDir: path.join(ROOT, 'agent', '.pi', 'sessions'),
  agentSystemFile: path.join(ROOT, 'agent', '.pi', 'SYSTEM.md'),
  agentModel: 'litellm/Qwen3.8-27B',

  // 本机全局 pi SDK（与 pi CLI 同一份）
  piSdkEntry: 'C:\\Users\\TeleAI\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\index.js'
};

export const ROOT_STATIC = fs.existsSync(CONFIG.dist) ? CONFIG.dist : CONFIG.legacy;
