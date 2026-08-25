// pnpm preview 包装脚本：
// 摘掉本项目的自定义参数 --api_port <n>，其余参数（--port / --host ...）原样透传给 vite preview。
// 后端 API 端口通过环境变量 VITE_API_PORT 交给 vite.config.js 的 /api 代理目标。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);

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

if (apiPort && !/^\d+$/.test(apiPort.trim())) {
  console.error('[preview] 无效的 --api_port 值:', apiPort);
  process.exit(1);
}

// vite 的 bin 未列入包 exports，从 package.json 的 bin 字段解析真实入口，跨平台直接交给 node 运行
const pkgJson = JSON.parse(fs.readFileSync(require.resolve('vite/package.json'), 'utf8'));
const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), pkgJson.bin.vite || 'bin/vite.js');

const child = spawn(process.execPath, [viteBin, 'preview', ...viteArgs], {
  stdio: 'inherit',
  env: { ...process.env, VITE_API_PORT: (apiPort || process.env.VITE_API_PORT || '').trim() }
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (err) => {
  console.error('[preview] 启动失败:', err.message);
  process.exit(1);
});
