import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

// 允许构建后运行 `pnpm preview --api_port <端口>` 指定后端 API 端口（默认 18080）。
// 由 scripts/preview.mjs 把 --api_port 摘掉并写入 VITE_API_PORT 再交给 vite，
// 同时以相同端口启动后端 server/index.js；
// 这里保持三处兜底：argv(--api_port) > 环境变量 VITE_API_PORT > 默认 18080
function pickApiPort() {
  const a = process.argv || [];
  for (let i = 0; i < a.length - 1; i++) {
    if (a[i] === '--api_port') {
      const v = parseInt(a[i + 1], 10);
      if (v > 0) return v;
    }
  }
  for (const x of a) {
    if (x.startsWith('--api_port=')) {
      const v = parseInt(x.slice(11), 10);
      if (v > 0) return v;
    }
  }
  const envPort = parseInt(process.env.VITE_API_PORT || '', 10);
  return envPort > 0 ? envPort : 18080;
}

const proxies = {
  '/v1': {
    target: 'http://10.127.48.252:32465',
    changeOrigin: true
  },
  // 后端 REST/SSE 接口（智能体、视频生成、历史对话）→ server/ 后端
  '/api': {
    target: `http://localhost:${pickApiPort()}`,
    changeOrigin: true
  }
};

export default defineConfig({
  plugins: [vue()],
  build: {
    outDir: 'dist',
    emptyOutDir: true
  },
  server: {
    port: 8091,
    host: "0.0.0.0",
    allowedHosts: ['superv.yoobit.cn'],
    proxy: proxies
  },
  preview: {
    host: "0.0.0.0",
    port: 8091,
    proxy: proxies
  }
});
