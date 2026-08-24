import http from 'http';
import { CONFIG } from './config.js';
import { log } from './logger.js';
import { sendJson } from './util.js';
import { serveStatic } from './static.js';
import { proxy } from './proxy.js';
import { agentChat } from './agent.js';
import { videoGenerate, serveVideoResult } from './video.js';
import {
  listConversations, upsertConversation, deleteConversation, clearConversations
} from './conversations.js';
import { listAssets, createAsset, deleteAsset } from './assets.js';

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  const t0 = Date.now();
  res.on('finish', () => {
    log(`${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - t0}ms)`);
  });

  const url = req.url || '/';
  const method = req.method || 'GET';

  try {
    // 智能体对话（SSE，pi SDK）
    if (url === '/api/agent/chat' && method === 'POST') return agentChat(req, res);

    // 视频生成（SSE，桥接上游同步接口）
    if (url === '/api/video/generate' && method === 'POST') return videoGenerate(req, res);
    if (url.startsWith('/api/video/result/')) {
      return serveVideoResult(req, res, url.slice('/api/video/result/'.length));
    }

    // 资产（独立于对话的资产库：删除对话不影响资产；删除资产不影响对话内视频播放）
    //   GET    /api/assets       → 列出全部资产
    //   POST   /api/assets       → 生成成功后登记一条资产（同 URL 幂等更新）
    //   DELETE /api/assets/:id   → 移除资产记录（保留 mp4 文件）
    if (url === '/api/assets' && method === 'GET') return listAssets(req, res);
    if (url === '/api/assets' && method === 'POST') return createAsset(req, res);
    if (url.startsWith('/api/assets/')) {
      const id = decodeURIComponent(url.slice('/api/assets/'.length));
      if (id && method === 'DELETE') return deleteAsset(req, res, id);
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    // 历史对话（后端 JSON 持久化，唯一数据源）
    if (url.startsWith('/api/conversations')) {
      const rest = url.slice('/api/conversations'.length).replace(/\/+$/, '');
      if (rest === '') {
        if (method === 'GET') return listConversations(req, res);
        if (method === 'DELETE') return clearConversations(req, res);
      } else if (rest.startsWith('/')) {
        const id = decodeURIComponent(rest.slice(1));
        if (method === 'PUT') return upsertConversation(req, res, id);
        if (method === 'DELETE') return deleteConversation(req, res, id);
      }
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    // 上游 vLLM 代理
    if (url.startsWith('/v1/')) return proxy(req, res);

    // 静态前端
    return serveStatic(req, res, url);
  } catch (e) {
    log(`[router] error: ${e && e.message || e}`);
    if (!res.headersSent) sendJson(res, 500, { error: '服务器内部错误: ' + (e && e.message || e) });
    else { try { res.destroy(); } catch (_) {} }
  }
});

server.listen(CONFIG.port, '0.0.0.0', () => {
  log(`h3-web server running at http://0.0.0.0:${CONFIG.port}`);
  log(`static root: ${CONFIG.dist}  |  upstream: ${CONFIG.upstream}`);
});
