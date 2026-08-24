const { spawn } = require('child_process');
const PI_CLI = 'C:\\Users\\TeleAI\\AppData\\Roaming\\npm\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\cli.js';
function t(name, args, stdio) {
  return new Promise(res => {
    const t0 = Date.now();
    const cp = spawn(process.execPath, [PI_CLI, ...args], { cwd: 'D:\\mProject\\h3-web\\agent', stdio, env: { ...process.env, PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1' }, windowsHide: true });
    let out = '';
    const to = setTimeout(() => { console.log(name, '=> TIMEOUT 8s (挂起)'); try{cp.kill();}catch(e){} res(); }, 8000);
    cp.stdout.on('data', d => out += d);
    cp.stderr.on('data', d => out += d);
    cp.on('close', (code, sig) => { clearTimeout(to); console.log(name, '=> close', code, sig, `${Date.now()-t0}ms out=${out.slice(0,120).replace(/\n/g,'|')}`); res(); });
    cp.on('error', e => { clearTimeout(to); console.log(name, '=> spawn error', e.message); res(); });
  });
}
(async () => {
  await t('version', ['--version']);
})();
