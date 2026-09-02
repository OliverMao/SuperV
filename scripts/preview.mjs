// pnpm preview 包装脚本：
// 1. 摘掉本项目自定义参数 --api_port <n>，其余参数（--port / --host ...）原样透传给 vite preview；
// 2. 自动同时启动后端 server/index.js（监听 --api_port 指定端口，默认 18080）；
// 3. 前端 vite preview 默认监听 8091 端口（vite.config.js 的 preview.port，可用 --port 覆盖）；
// 4. 任一进程退出时自动终止另一进程。
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const args = process.argv.slice(2);
const viteArgs = [];
let apiPort = '';

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--api_port') {
    apiPort = args[++i] || '';
  } else if (a.startsWith('--api_port=')) {
    apiPort = a.slice(11);
  } else {
    viteArgs.push(a);
  }
}

// 端口优先级：--api_port > 环境变量 VITE_API_PORT > 默认 18080（与 vite.config.js 兜底一致）
apiPort = (apiPort || process.env.VITE_API_PORT || '18080').trim();
if (!/^\d+$/.test(apiPort)) {
  console.error('[preview] 无效的 --api_port 值:', apiPort);
  process.exit(1);
}

// vite 的 bin 未列入包 exports，从 package.json 的 bin 字段解析真实入口，跨平台直接交给 node 运行
const pkgJson = JSON.parse(fs.readFileSync(require.resolve('vite/package.json'), 'utf8'));
const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), pkgJson.bin.vite || 'bin/vite.js');
const serverEntry = path.join(rootDir, 'server', 'index.js');

// preview 需要构建产物，缺失时自动补一次 build
if (!fs.existsSync(path.join(rootDir, 'dist', 'index.html'))) {
  console.log('[preview] 未发现 dist 构建产物，先执行 vite build ...');
  const r = spawnSync(process.execPath, [viteBin, 'build'], { stdio: 'inherit', cwd: rootDir });
  if (r.status !== 0) {
    console.error('[preview] vite build 失败，终止启动');
    process.exit(r.status ?? 1);
  }
}

let shuttingDown = false;
const children = [];

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const c of children) {
    try { c.kill(); } catch { /* 忽略 */ }
  }
  setTimeout(() => process.exit(code), 200);
}

function start(name, cmd, cmdArgs, extraEnv) {
  const child = spawn(cmd, cmdArgs, { stdio: 'inherit', cwd: rootDir, env: { ...process.env, ...extraEnv } });
  children.push(child);
  child.on('exit', (code) => {
    if (shuttingDown) return;
    console.error(`[preview] ${name} 已退出(code=${code ?? 'null'})，正在停止另一进程...`);
    shutdown(code ?? 1);
  });
  child.on('error', (err) => {
    console.error(`[preview] ${name} 启动失败:`, err.message);
    shutdown(1);
  });
  return child;
}

console.log(`[preview] 后端 API: http://localhost:${apiPort}   前端: http://localhost:8091`);

// 后端：优先级 命令 --port > 环境变量 PORT > 默认 18090，这里两者都指定为 apiPort，保证监听一致
start('server', process.execPath, [serverEntry, '--port', apiPort], { PORT: apiPort });
// 前端：VITE_API_PORT 交给 vite.config.js 的 /api 代理目标
start('vite', process.execPath, [viteBin, 'preview', ...viteArgs], { VITE_API_PORT: apiPort });

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
