import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

// 端口优先级：命令 --port <n>  > 环境变量 PORT  >  默认 18090
function pickPort() {
  const args = process.argv || [];
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === '--port') {
      const v = parseInt(args[i + 1], 10);
      if (v > 0) return v;
    }
  }
  for (const a of args) {
    if (a.startsWith('--port=')) {
      const v = parseInt(a.slice(7), 10);
      if (v > 0) return v;
    }
  }
  return parseInt(process.env.PORT || '18090', 10);
}

// 全部路径/参数集中在这里，避免散落
export const CONFIG = {
  port: pickPort(),
  upstream: (process.env.UPSTREAM || 'http://10.127.48.252:32465').replace(/\/+$/, ''),

  // 静态前端（Vue 构建产物）
  dist: path.join(ROOT, 'dist'),
  legacy: path.join(ROOT, 'public'),

  // 视频结果暂存（7 天自动清理；历史对话会保存结果 URL，保证可复原播放）
  videoDir: path.join(__dirname, 'data', 'videos'),
  videoTtlMs: 7 * 24 * 60 * 60 * 1000,

  // 视频预览图抽帧（ffmpeg/ffprobe；默认走系统 PATH——Windows 确保 D:\FFmpeg\bin 在 PATH，或用 FFMPEG_PATH / FFPROBE_PATH 指定）
  ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: process.env.FFPROBE_PATH || 'ffprobe',

  // 参考文件缓存（上传后按内容哈希去重存盘，对话复原/再次生成时按 id 复用，无需重新上传）
  refDir: path.join(__dirname, 'data', 'refs'),
  refTtlMs: 30 * 24 * 60 * 60 * 1000,

  // 登录页背景视频（用户提供的大体积原片 + ffmpeg 压缩后的 _web 版，循环播放用压缩版）
  loginVideoDir: path.join(__dirname, 'data', 'loginPageVideo'),

  // 历史对话 JSON 存储（后端为唯一数据源）
  dataDir: path.join(__dirname, 'data'),
  convFile: path.join(__dirname, 'data', 'conversations.json'),
  logFile: path.join(__dirname, 'data', 'server.log'),

  // 用户账户 + 登录会话（token）持久化：重启不丢账号、不强制登出（token 7 天 TTL 到期自动清理）
  userFile: path.join(__dirname, 'data', 'users.json'),
  sessionFile: path.join(__dirname, 'data', 'sessions.json'),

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
