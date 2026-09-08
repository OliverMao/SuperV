import http from 'http';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson } from './util.js';
import { serveStatic } from './static.js';
import { proxy } from './proxy.js';
import { agentChat } from './agent.js';
import { listSkills } from './skills.js';
import { videoGenerate, serveVideoResult, serveVideoPoster, serveVideoTask } from './video.js';
import { depthGenerate, serveDepthTask, serveDepthResult, serveDepthHealth } from './depthvideo.js';
import { uploadRef, serveRef } from './refs.js';
import { listLoginVideos, serveLoginVideo, initLoginVideos } from './loginpage.js';
import {
  listConversations, getConversation, upsertConversation, deleteConversation, clearConversations
} from './conversations.js';
import { listAssets, createAsset, deleteAsset } from './assets.js';
import { register, login, logout, me, initUserStore } from './users.js';
import { initDb } from './db/index.js';
import { migrateFromJson } from './db/migrate.js';

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  const t0 = Date.now();
  res.on('finish', () => {
    log(`${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - t0}ms)`);
  });

  const url = req.url || '/';
  const method = (req.method || 'GET').toUpperCase();
  const pathOnly = url.split('?')[0];   // 路由匹配用纯 path（input_references 上传带 query 参数）

  try {
    // 用户系统（账户表先写成变量）；前端需登录后才能进入创作/资产页
    //   POST /api/auth/register → 注册（成功直接发放 token）
    //   POST /api/auth/login    → 登录，返回 { token, user }
    //   POST /api/auth/logout   → 注销（token 失效）
    //   GET  /api/auth/me       → 校验 token 返回当前用户（启动恢复登录态）
    if (pathOnly === '/api/auth/register' && method === 'POST') return register(req, res);
    if (pathOnly === '/api/auth/login' && method === 'POST') return login(req, res);
    if (pathOnly === '/api/auth/logout' && method === 'POST') return logout(req, res);
    if (pathOnly === '/api/auth/me' && method === 'GET') return me(req, res);

    // 智能体对话（SSE，pi SDK）
    if (pathOnly === '/api/agent/chat' && method === 'POST') return agentChat(req, res);

    // 智能体技能目录（预设于 server/agent/skills；前端「选中智能体可调用哪些 skill」的清单来源）
    //   GET /api/agent/skills → 全部可用技能（{ name, title, description, license, version, homepage }）
    if (pathOnly === '/api/agent/skills' && method === 'GET') return sendJson(res, 200, { skills: listSkills() });

    // 参考文件缓存（上传后按内容哈希存盘，生成时按 id 复用；复原会话可展示/预览，无需重传）
    //   POST /api/refs?name=&kind=  → 上传一个参考文件（raw body），返回 { id, name, kind }
    //   GET  /api/refs/<id>         → 交付缓存的参考文件（带 Range，供展示/预览）
    if (pathOnly === '/api/refs' && method === 'POST') return uploadRef(req, res);
    if (pathOnly.startsWith('/api/refs/')) {
      const id = decodeURIComponent(pathOnly.slice('/api/refs/'.length));
      return serveRef(req, res, id);
    }

    // 视频生成（SSE，桥接上游同步接口）
    if (pathOnly === '/api/video/generate' && method === 'POST') return videoGenerate(req, res);
    if (pathOnly.startsWith('/api/video/poster/')) {
      return serveVideoPoster(req, res, pathOnly.slice('/api/video/poster/'.length));
    }
    // 生成任务状态查询（生成中刷新后前端轮询恢复：running/done/error）
    if (pathOnly.startsWith('/api/video/tasks/')) {
      return serveVideoTask(req, res, decodeURIComponent(pathOnly.slice('/api/video/tasks/'.length)));
    }
    if (pathOnly.startsWith('/api/video/result/')) {
      return serveVideoResult(req, res, pathOnly.slice('/api/video/result/'.length));
    }

    // 深度视频（DA3 工具接口，简单契约：原始视频进 → 原始视频出，帧率保持一致；异步任务：上传 → 轮询 → 下载）
    // 上游是独立服务（CONFIG.depthService，默认 http://10.127.48.252:31785，GET /help 看说明）。
    // 后端拿到参考视频(缓存 id)后转发上游创建任务，后台轮询上游并自动下载输出视频；
    // 输出视频（原始视频，帧率与输入一致）会登记为可复用参考 ref_id，前端经用户同意后可加入参考列表，作为后续引导生成。
    //   POST /api/depth/generate          提交：{ ref_id } → { taskId, jobId }
    //   GET  /api/depth/tasks/:taskId     查询进度/结果（queued/running/done/error + results）
    //   GET  /api/depth/result/<taskId>/<file>  交付已下载产物（Range 断点续传）
    //   GET  /api/depth/health            上游健康检查
    if (pathOnly === '/api/depth/generate' && method === 'POST') return depthGenerate(req, res);
    if (pathOnly === '/api/depth/health' && method === 'GET') return serveDepthHealth(req, res);
    if (pathOnly.startsWith('/api/depth/tasks/')) {
      return serveDepthTask(req, res, decodeURIComponent(pathOnly.slice('/api/depth/tasks/'.length)));
    }
    if (pathOnly.startsWith('/api/depth/result/')) {
      return serveDepthResult(req, res, pathOnly.slice('/api/depth/result/'.length));
    }

    // 登录页背景视频（仅循环播放压缩版，支持 Range）
    //   GET /api/login/videos          → 压缩版文件清单
    //   GET /api/login/video/<name>    → 交付背景视频（流式，Range 断点续传）
    if (pathOnly === '/api/login/videos' && method === 'GET') return listLoginVideos(req, res);
    if (pathOnly.startsWith('/api/login/video/')) {
      return serveLoginVideo(req, res, pathOnly.slice('/api/login/video/'.length));
    }

    // 资产（独立于对话的资产库：删除对话不影响资产；删除资产不影响对话内视频播放）
    //   GET    /api/assets       → 列出全部资产
    //   POST   /api/assets       → 生成成功后登记一条资产（同 URL 幂等更新）
    //   DELETE /api/assets/:id   → 移除资产记录（保留 mp4 文件）
    if (pathOnly === '/api/assets' && method === 'GET') return listAssets(req, res);
    if (pathOnly === '/api/assets' && method === 'POST') return createAsset(req, res);
    if (pathOnly.startsWith('/api/assets/')) {
      const id = decodeURIComponent(pathOnly.slice('/api/assets/'.length));
      if (id && method === 'DELETE') return deleteAsset(req, res, id);
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    // 历史对话（数据库持久化，唯一数据源）
    if (pathOnly.startsWith('/api/conversations')) {
      const rest = pathOnly.slice('/api/conversations'.length).replace(/\/+$/, '');
      if (rest === '') {
        if (method === 'GET') return listConversations(req, res);
        if (method === 'DELETE') return clearConversations(req, res);
      } else if (rest.startsWith('/')) {
        const id = decodeURIComponent(rest.slice(1));
        if (method === 'GET') return getConversation(req, res, id);
        if (method === 'PUT') return upsertConversation(req, res, id);
        if (method === 'DELETE') return deleteConversation(req, res, id);
      }
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    // 上游 SGLang 代理
    if (pathOnly.startsWith('/v1/')) return proxy(req, res);

    // 静态前端
    return serveStatic(req, res, url);
  } catch (e) {
    log(`[router] error: ${e && e.message || e}`);
    if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误: ' + (e && e.message || e) });
    else { try { res.destroy(); } catch (_) {} }
  }
});

// 启动流程：连接数据库并建表/同步 schema → 一次性迁移旧 JSON 数据 → 惰性初始化登录页视频
// （无需再手动维护 JSON；后续切 MySQL 只改环境变量，见 config.js db 段）
async function main() {
  await initDb();            // Sequelize 连接 + 建表 + 索引（SQLite 默认，可切 mysql）
  await migrateFromJson();   // 旧 JSON → 数据库（一次性；成功后 JSON 转 .bak 备份）
  await initUserStore();     // 清理过期会话 + 账户统计
  initLoginVideos();         // 登录页背景视频：新增原片自动压缩并加入播放列表（幂等）
  server.listen(CONFIG.port, '0.0.0.0', () => {
    log(`h3-web server running at http://0.0.0.0:${CONFIG.port}`);
    log(`static root: ${CONFIG.dist}  |  upstream: ${CONFIG.upstream}`);
  });
}

main().catch((e) => {
  log(`[boot] 启动失败: ${e && e.stack || e}`);
  process.exit(1);
});
