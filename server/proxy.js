import http from 'http';
import https from 'https';
import { CONFIG } from './config.js';
import { log } from './logger.js';

const upstreamUrl = new URL(CONFIG.upstream);
const upstreamModule = upstreamUrl.protocol === 'https:' ? https : http;

// /v1/* 反向代理（multipart 原样透传，不解析）
export function proxy(req, res) {
  const target = new URL(CONFIG.upstream + req.url);
  const headers = { ...req.headers };
  headers.host = target.host;
  delete headers.connection;
  delete headers['accept-encoding']; // 避免压缩/解压环节
  delete headers['transfer-encoding']; // 交给 Node 重算，避免重复分帧

  log(`[proxy] ${req.method} ${req.url} | length=${req.headers['content-length'] || '-'} | type=${(req.headers['content-type'] || '').slice(0, 50)}`);

  const preq = upstreamModule.request(target, { method: req.method, headers }, (pres) => {
    const rHeaders = { ...pres.headers };
    delete rHeaders.connection;
    res.writeHead(pres.statusCode, rHeaders);
    pres.pipe(res);
  });

  preq.on('error', (err) => {
    log(`[proxy] upstream error: ${err.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: { message: '上游服务不可用: ' + err.message, type: 'ProxyError', code: 502 } }));
    } else {
      res.destroy();
    }
  });

  req.on('error', (err) => { log(`[proxy] client req error: ${err.message}`); preq.destroy(err); });
  req.on('aborted', () => { log('[proxy] client aborted'); preq.destroy(); });
  req.pipe(preq);
}
