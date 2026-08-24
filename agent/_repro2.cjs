// 最小复现：与 server.js 完全相同的 spawn 方式
const { spawn } = require('child_process');
const path = require('path');

const AGENT_DIR = path.resolve(__dirname, '..');
const PI_CLI = 'C:\\Users\\TeleAI\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js';
const SESSION_DIR = path.join(AGENT_DIR, 'agent', '.pi', 'sessions');
const sessionFile = path.join(SESSION_DIR, '_repro_' + Date.now() + '.jsonl');

const sys = '你是测试。只输出 {"ok":true}';
const args = [
  '--mode', 'json', '-na',
  '--session-dir', SESSION_DIR,
  '--session', sessionFile,
  '--no-extensions', '--no-skills', '--no-context-files', '--no-prompt-templates',
  '--model', 'litellm/Qwen3.8-27B',
  '--system-prompt', sys,
  'hi'
];

console.log('[repro] spawning...', new Date().toISOString());
const cp = spawn(process.execPath, [PI_CLI, ...args], {
  cwd: path.join(AGENT_DIR, 'agent'),
  env: { ...process.env, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' },
  windowsHide: false
});
let n = 0;
cp.stdout.on('data', d => {
  n++;
  const line = d.toString().split('\n')[0].slice(0, 80);
  console.log('[repro stdout #' + n + '] ' + new Date().toISOString().slice(11, 19) + ' ' + line);
  if (n > 12) { console.log('[repro] enough, killing'); cp.kill(); process.exit(0); }
});
cp.stderr.on('data', d => console.log('[repro stderr] ' + d.toString().slice(0, 200)));
cp.on('error', e => console.log('[repro spawn error]', e.message));
cp.on('close', (code, signal) => { console.log('[repro] close code=' + code + ' signal=' + signal + ' after ' + n + ' stdout events'); process.exit(0); });
setTimeout(() => { console.log('[repro] TIMEOUT 30s — 无任何 stdout'); try { cp.kill(); } catch (e) {} process.exit(1); }, 30000);
