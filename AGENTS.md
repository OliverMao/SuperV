# H3-Web 项目约定（pi 启动自动加载）

遵循此文件 + `docs/色彩规范.md`。两者冲突时以本文为最高优先级；色彩细节以 `docs/色彩规范.md` 为准。

## 🎨 色彩 —— 最高优先级强制规则

1. **全站颜色唯一来源**：`src/styles/theme.js`（设计令牌）。
   组件 `<style>` 一律 `var(--token)`；模板内联取色用 `var(--token)`；JS 侧 `import { palette } from '../styles/theme.js'`。
2. **禁止**在 `.vue` / `.js` / `.css` / `config.js` / `store.js` 出现硬编码颜色
   （hex / rgb / rgba / hsl / 具名颜色）；透明度叠加统一用 `color-mix(in srgb, var(--token) N%, transparent)`。
3. 新增 UI 颜色时，先查 `theme.js` 是否已有可复用令牌；确需新增 → 只能在 `theme.js` 对应分组添加（带用途注释），或用 `colorOf`/`deriveAccent`/`deriveCovers` 自动派生，消费处引用变量。
4. 涉及颜色的改动必须通读 `docs/色彩规范.md`（含令牌目录、新增流程、验收命令），交付前跑其第 6 节扫描命令。
5. 换肤：改 `theme.js` 的 `ACTIVE_THEME` 或控制台 `setTheme('xxx')`（可选：everest/matterhorn/fuji/kilimanjaro/denali/aconcagua），不得在组件里旁路主题。

## 🧱 其它工程约定

- 前端：Vue 3 + Vite + Naive UI + vue-router（hash 模式），组件在 `src/components`，视图在 `src/views`。
- 使用 pnpm 替代 npm
- Naive UI 主题覆盖统一在 `src/naive.js`（从 theme.js 构建），组件内不要行内改主题变量。
- 后端接口：`/api` 由 `server/index.js`（node）代理/提供，`/v1` 代理到推理网关。
- 登录/注册走 `src/store.js` 的 `actions.login / register`（用户名密码体系），登录页视觉见 `src/views/LoginView.vue`。
- 提交前 `pnpm build` 必须通过。
- 无需启动后端服务，防止与用户自己启动的服务冲突，需告知用户需要启动验证了
