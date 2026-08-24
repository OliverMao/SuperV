import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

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
    proxy: {
      '/v1': {
        target: 'http://10.127.48.252:32465',
        changeOrigin: true
      },
      // pi 智能体接口转发到 server.js（npm run dev 一并启动）
      '/api/agent': {
        target: 'http://localhost:8090',
        changeOrigin: true
      }
    }
  }
});
