import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');

// ---- .env 配置加载（仅对配置文件里的默认值生效，真实环境变量优先级更高，不会被覆盖）----
// 读取顺序：项目根目录 .env → server/.env（后读优先）；都可缺省。
// server/.env 不应提交到版本库（含凭据），见 .gitignore；模板见 server/.env.example。
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
dotenv.config({ path: path.join(__dirname, '.env'), quiet: true });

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

  // 视频生成上游（SGLang 0.5.19，OpenAI-Sora 兼容视频层 / MiniMaxH3Pipeline）：异步任务模型
  //   POST /v1/videos 提交（multipart）→ GET /v1/videos/{id} 轮询 → GET /v1/videos/{id}/content 下载成片
  //   旧 vLLM 部署为同步接口 POST /v1/videos/sync —— videoEngine=auto 时由 server/video.js 运行时探测自动选协议
  // 引擎选择规范化：仅接受 auto|sglang|vllm（大小写不敏感）；其它值 console.warn 一句并回退 auto，
  // 避免 VIDEO_ENGINE 拼错值（如 sglan）在 video.js 里被当成强制协议误分支
  videoEngine: (() => {
    const raw = String(process.env.VIDEO_ENGINE || 'auto').toLowerCase();
    if (raw === 'auto' || raw === 'sglang' || raw === 'vllm') return raw;
    console.warn(`[config] VIDEO_ENGINE 非法值 "${process.env.VIDEO_ENGINE}"，仅支持 auto|sglang|vllm，已回退 auto`);
    return 'auto';
  })(),                                                                   // 引擎选择：auto|sglang|vllm；auto=运行时自动探测（见 server/video.js detectEngine），非 auto 强制对应协议分支
  videoModel: process.env.VIDEO_MODEL || '/workspace/s/yuanc/jzy/VideoCam/VLLM/H3/MiniMax-H3',   // 上游 served model id（置空则请求不携带 model 字段）
  videoTask: process.env.VIDEO_TASK || 'ref2va',                          // 上游任务类型（服务端必填 fl2va/ref2va/t2va；Mixed Reference 模式固定 ref2va，置空则请求不携带 task）
  videoPlaceholder: process.env.VIDEO_PLACEHOLDER || '',                  // 自定义占位参考图路径（无参考生成时用）；空 = 用内置 64x64 中性灰图
  videoPollMs: Number(process.env.VIDEO_POLL_MS || 2000),                 // 上游任务轮询间隔（ms）
  videoTimeoutMs: Number(process.env.VIDEO_TIMEOUT_MS || 30 * 60 * 1000), // 生成总超时（ms，提交 + 轮询全程）

  // 静态前端（Vue 构建产物）
  dist: path.join(ROOT, 'dist'),
  legacy: path.join(ROOT, 'public'),

  // 视频结果暂存（7 天自动清理；历史对话会保存结果 URL，保证可复原播放）
  videoDir: path.join(__dirname, 'data', 'videos'),
  videoTtlMs: 7 * 24 * 60 * 60 * 1000,

  // 视频预览图抽帧（ffmpeg/ffprobe；默认走系统 PATH——Windows 确保 D:\FFmpeg\bin 在 PATH，或用 FFMPEG_PATH / FFPROBE_PATH 指定）
  ffmpeg: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobe: process.env.FFPROBE_PATH || 'ffprobe',

  // ---- S3 兼容对象存储（OSS）——生成成片/预览图的大文件托管 ----
  // 目的：成片（mp4）与首帧预览图（jpg）上传至 OSS 后，前端直接向 OSS 拉取，
  //     不再让大文件经后端 Node 中转（后端只负责生成/上传，交付走 CDN/OSS）。
  // 凭据支持两套变量名的任意组合（OSS_* 优先，RUSTFS_* 兼容用户对象存储容器的环境变量名）：
  //   OSS_ENDPOINT / RUSTFS_ENDPOINT    S3 兼容端点（含 scheme）——必需；若为 :9000 之类可省端口
  //   OSS_BUCKET   / RUSTFS_BUCKET      桶名                                ——必需
  //   OSS_ACCESS_KEY / RUSTFS_ACCESS_KEY  AccessKeyID                       ——必需
  //   OSS_SECRET_KEY / RUSTFS_SECRET_KEY  SecretAccessKey                   ——必需
  // 其余（全部可选，未配置走默认值 / 禁用）：
  //   OSS_REGION=region（默认 us-east-1）
  //   OSS_FORCE_PATH=1 路径风格（MinIO/自建 OSS 用 path-style；阿里云 OSS 虚拟托管风格则置 0）；默认 1
  //   OSS_PREFIX=对象键前缀（默认 videos；成片 <prefix>/video_*.mp4、预览图同名 .jpg）
  //   OSS_PUBLIC_BASE=公有读 CDN/域名（如 https://cdn.example.com；不设则自动用 endpoint/bucket 拼 URL）
  //   OSS_ACL=public-read（默认：上传附带 ACL，返回公有直链）| none（不附带 ACL、也不签发预签名，
  //           直接返回直链——适合桶级读策略放行的网关，如本仓库 server/.env 所配 rustfs）
  //         | private（私有桶：不附带 ACL，返回预签名直读 URL；注意预签名有有效期 OSS_PRESIGN_TTL，
  //           历史对话里早已落库的旧链接到期后会失效）
  //   OSS_PRESIGN_TTL=私有桶预签名直读有效期秒（默认 6h）
  //   OSS_MULTIPART=1 分片上传（默认 1，@aws-sdk/lib-storage；适合大视频，失败可对已传分片复用）
  // 未配置（或缺失任一必需项）时自动回退本地落盘，不影响旧流程。
  oss: {
    endpoint: (process.env.OSS_ENDPOINT || process.env.RUSTFS_ENDPOINT || '').replace(/\/+$/, ''),
    bucket: process.env.OSS_BUCKET || process.env.RUSTFS_BUCKET || '',
    accessKeyId: process.env.OSS_ACCESS_KEY || process.env.RUSTFS_ACCESS_KEY || '',
    secretAccessKey: process.env.OSS_SECRET_KEY || process.env.RUSTFS_SECRET_KEY || '',
    enabled: !!(process.env.OSS_ENDPOINT || process.env.RUSTFS_ENDPOINT) &&
             !!(process.env.OSS_BUCKET || process.env.RUSTFS_BUCKET) &&
             !!(process.env.OSS_ACCESS_KEY || process.env.RUSTFS_ACCESS_KEY) &&
             !!(process.env.OSS_SECRET_KEY || process.env.RUSTFS_SECRET_KEY),
    region: process.env.OSS_REGION || 'us-east-1',
    forcePathStyle: String(process.env.OSS_FORCE_PATH ?? '1') !== '0',
    prefix: (process.env.OSS_PREFIX || 'videos').replace(/^\/+|\/+$/g, ''),
    publicBase: (process.env.OSS_PUBLIC_BASE || '').replace(/\/+$/, ''),
    acl: (process.env.OSS_ACL || 'public-read').toLowerCase(),
    presignTtl: Number(process.env.OSS_PRESIGN_TTL || 6 * 60 * 60),
    multipart: String(process.env.OSS_MULTIPART ?? '1') !== '0'
  },

  // 参考文件缓存（上传后按内容哈希去重存盘，对话复原/再次生成时按 id 复用，无需重新上传）
  refDir: path.join(__dirname, 'data', 'refs'),
  refTtlMs: 30 * 24 * 60 * 60 * 1000,

  // 登录页背景视频（用户提供的大体积原片 + ffmpeg 压缩后的 _web 版，循环播放用压缩版）
  loginVideoDir: path.join(__dirname, 'data', 'loginPageVideo'),

  // DA3 深度视频服务（简单契约：原始视频进 → 原始视频出，帧率保持一致；异步任务）。
  // 流程：POST <base>/api/video/process 上传原始视频（仅 file）→ 返回 job_id →
  //       轮询 <base>/api/jobs/{job_id} → 下载 <base>/api/jobs/{job_id}/download（输出视频）
  depthService: (process.env.DEPTH_SERVICE || 'http://10.127.48.252:31785').replace(/\/+$/, ''),
  // 深度视频输出落盘（任务完成自动从上游下载，随任务 TTL 清理）
  depthDir: path.join(__dirname, 'data', 'depth'),
  depthTtlMs: 24 * 60 * 60 * 1000,
  // DA3 任务轮询间隔（ms）
  depthPollMs: Number(process.env.DEPTH_POLL_MS || 2000),

  // 历史对话 / 资产 JSON 存储（仅用于首次启动一次性迁移到数据库；迁移完成后转 .bak 备份）
  dataDir: path.join(__dirname, 'data'),
  convFile: path.join(__dirname, 'data', 'conversations.json'),
  assetFile: path.join(__dirname, 'data', 'assets.json'),
  logFile: path.join(__dirname, 'data', 'server.log'),

  // 用户账户 + 登录会话（token）持久化：重启不丢账号、不强制登出（token 7 天 TTL 到期自动清理）
  userFile: path.join(__dirname, 'data', 'users.json'),
  sessionFile: path.join(__dirname, 'data', 'sessions.json'),

  // ---- 数据存储引擎（ORM 层，方言可切换，迁移 MySQL 只改配置不改代码）----
  // 当前默认 SQLite（server/data/app.db），由 Sequelize 驱动（类似 Python 的 SQLAlchemy：
  // 模型 / 查询 / 建表统一封装，底层方言可随时切换）。
  // 迁移到 MySQL（mysql2 驱动已随依赖安装）：设置环境变量即可自动走 MySQL，代码零改动：
  //   DB_DIALECT=mysql DB_HOST=127.0.0.1 DB_PORT=3306 DB_USER=root DB_PASSWORD=xxx DB_DATABASE=h3_web
  db: {
    dialect: process.env.DB_DIALECT || 'sqlite',        // sqlite | mysql
    sqliteFile: path.join(__dirname, 'data', 'app.db'), // sqlite 文件路径
    host: process.env.DB_HOST || '127.0.0.1',           // mysql
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_DATABASE || 'h3_web'
  },

  // pi 智能体工作目录（仍在项目根 agent/，与开发 pi 隔离）
  agentDir: path.join(ROOT, 'agent'),
  agentPiDir: path.join(ROOT, 'agent', '.pi'),
  agentSessionDir: path.join(ROOT, 'agent', '.pi', 'sessions'),
  agentSystemFile: path.join(ROOT, 'agent', '.pi', 'SYSTEM.md'),
  agentModel: 'litellm/Qwen3.8-27B',
  // 智能体执行日志：把 pi session 每轮事件（轮次开始/结束、思考、工具调用、最终文本）打印到服务端日志
  // 用于排查 skill 加载与对话流程；不需要时置 AGENT_LOG=0 关闭（留 1 或删除表示开启）
  agentLog: (process.env.AGENT_LOG ?? '1') !== '0',
  // 本机全局 pi SDK（与 pi CLI 同一份）
  piSdkEntry: 'C:\\Users\\TeleAI\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\index.js'
};

export const ROOT_STATIC = fs.existsSync(CONFIG.dist) ? CONFIG.dist : CONFIG.legacy;
