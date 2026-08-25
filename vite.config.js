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
      // 后端 REST/SSE 接口（智能体、视频生成、历史对话）→ server/ 后端
      '/api': {
        target: 'http://localhost:18090',
        changeOrigin: true
      }
    }
  }
});
