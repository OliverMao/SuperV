// 通用 HTTP 工具：JSON 响应 + JSON 请求体解析
export function sendJson(res, code, obj) {
  try {
    if (res.headersSent || res.writableEnded) { res.destroy(); return; }
    const body = JSON.stringify(obj);
    res.writeHead(code, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(body)
    });
    res.end(body);
  } catch (_) {}
}

export function readJsonBody(req, limit = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let done = false;
    req.on('data', (d) => {
      if (done) return;
      raw += d;
      if (Buffer.byteLength(raw) > limit) {
        done = true;
        req.destroy();
        reject(new Error('请求体过大'));
      }
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try { resolve(raw ? JSON.parse(raw) : {}); }
      catch (_) { reject(new Error('无效 JSON')); }
    });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}
