// =====================================================================
// 全站唯一色彩来源（设计令牌 Design Tokens）
// ⚠️ 使用/新增/修改颜色的规则请先阅读：docs/色彩规范.md（AGENTS.md 已引用）
//   · 基础令牌（中性底色/边框/文字/语义/聊天等）分「深色 dark / 浅色 light」两套，随模式切换
//   · 主题色 = 一组「世界著名山峰」主题,切换只要改一个变量
// 切换联动：
//   ① CSS 变量（main.js 注入 :root 的 --xxx，供各组件 var() 使用）
//   ② Naive UI 主题覆盖（naive.js 从此文件构建 themeOverrides + 深浅 naiveTheme）
//   ③ 全局样式（global.css 的 var() 引用）
// 组件内禁止再出现硬编码色值，一律 var(--token)。
// =====================================================================

// ============ 切换模式 / 主题：二选一 ============
// 深色/浅色模式：改下面的 ACTIVE_MODE 默认，或控制台 setMode('light') / toggleMode()
// 山峰主题：改下面的 ACTIVE_THEME 默认，或控制台 setTheme('fuji')（两种能力相互正交，可任意组合）
export const ACTIVE_THEME = 'everest';   // ← 在这里指定默认山峰主题
export const ACTIVE_MODE  = 'dark';      // ← 在这里指定默认明暗模式（'dark' | 'light'）

// ================================================================
// ① 山峰主题色（每组只需给「峰貌主色 accent」+「渐变终点 accentTo」，
//    其余 hover / pressed / 边框 / 渐变变体自动派生，保证视觉一致性）
// ================================================================
export const themes = {
  // 珠穆朗玛峰 · 8849m · 世界之巅冰峰蓝（默认，保持原有天空蓝→靛蓝风味）
  everest: {
    label: '珠穆朗玛峰', en: 'Everest', alt: 8849,
    accent: '#38bdf8', accentTo: '#6366f1'
  },
  // 马特洪峰 · 4478m · 阿尔卑斯钢岩蓝（冷峻利落的钢铁蓝）
  matterhorn: {
    label: '马特洪峰', en: 'Matterhorn', alt: 4478,
    accent: '#3b82f6', accentTo: '#4338ca'
  },
  // 富士山 · 3776m · 樱花粉（春樱与赤富士的粉红）
  fuji: {
    label: '富士山', en: 'Fuji', alt: 3776,
    accent: '#f472b6', accentTo: '#db2777'
  },
  // 乞力马扎罗 · 5895m · 赤道金辉（非洲之巅的暖金日出）
  kilimanjaro: {
    label: '乞力马扎罗', en: 'Kilimanjaro', alt: 5895,
    accent: '#f59e0b', accentTo: '#ea580c'
  },
  // 迪纳利 · 6190m · 冰川青（阿拉斯加冰川翡翠青）
  denali: {
    label: '迪纳利', en: 'Denali', alt: 6190,
    accent: '#2dd4bf', accentTo: '#0e7490'
  },
  // 阿空加瓜 · 6961m · 安第斯紫（南美之巅的暮色极光紫）
  aconcagua: {
    label: '阿空加瓜', en: 'Aconcagua', alt: 6961,
    accent: '#a78bfa', accentTo: '#7c3aed'
  }
};

// ================================================================
// ② 色彩工具（hex 混合 / 提亮 / 压暗），用于派生主题色变体
// ================================================================
function hexToRgb(hex) {
  let h = String(hex).replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbToHex(r, g, b) {
  return '#' + [r, g, b].map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}
function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex(...A.map((v, i) => v + (B[i] - v) * t));
}
const lighten = (c, t) => mix(c, '#ffffff', t);
const darken  = (c, t) => mix(c, '#000000', t);
// 强调色边框：压暗 25% 得到与主色同色的柔和边框
const borderOf = c => darken(c, 0.25);

// 一组山峰主题 → 完整的 accent 系令牌
// mode 参数决定聊天气泡底/边的混色方向：深色模式 accent 入深底成暗调气泡，
// 浅色模式 accent 入白底成浅彩气泡（文字仍用 --text2，两种模式均可读）
function deriveAccent(t, mode) {
  const chat = mode === 'light'
    ? { chatUserBg: mix(t.accent, '#ffffff', 0.86), chatUserBorder: mix(t.accent, '#ffffff', 0.72) }
    : { chatUserBg: mix(t.accent, '#0c0e13', 0.5),  chatUserBorder: mix(t.accent, '#0c0e13', 0.7) };
  return {
    info:          t.accent,                 // Naive info（随主题）
    accent:        t.accent,                 // 主强调色（naive primaryColor）
    accentHover:   lighten(t.accent, 0.18),
    accentPressed: darken(t.accent, 0.15),
    accentBorder:  borderOf(t.accent),       // 强调色边框
    accentFrom:    t.accent,                 // 渐变起点（发送按钮）
    accentTo:      t.accentTo,               // 渐变终点
    accentToHover: lighten(t.accentTo, 0.18),
    accentToPressed: darken(t.accentTo, 0.15),
    // 聊天气泡（用户侧）：背景 / 边框随模式+主题派生（禁止手写覆盖）
    chatUserBg:     chat.chatUserBg,
    chatUserBorder: chat.chatUserBorder
  };
}

// ================================================================
// ③ 基础令牌（中性底 / 边框 / 文字 / 语义 / 聊天）—— 分深色/浅色两套，随模式切换
//    两套的语义与命名完全一致，组件只需 var(--token) 即可自动适配明暗
// ================================================================
const darkBase = {
  // ---------- 中性底色（从暗到亮） ----------
  bg:            '#0a0b0e',   // 应用 / 登录页底色
  bgDeep:        '#0e1015',   // 最深内嵌：思考块、代码、视频信息条
  surface3:      '#10131a',   // 下凹内层块：引用盒、生成项、资产卡片
  surface2:      '#16181e',   // 卡片 / 面板基础（naive cardColor）
  surfaceHover:  '#171a21',   // 悬停高亮 / AI 气泡底
  surface1:      '#1a1c22',   // 抬升表面：输入框、编辑器（naive inputColor）
  surfaceActive: '#1d2130',   // 选中项底（会话列表）

  // ---------- 实底控件（按钮） ----------
  control:        '#272b35',
  controlHover:   '#333846',
  controlPressed: '#22252e',

  // ---------- 边框 / 滚动条 ----------
  border:        '#262931',   // 主边框（naive borderColor）
  borderSoft:    '#22252d',   // 次级边框（元素 / 内部区块）
  borderInner:   '#1c2029',   // 细分隔线
  borderDivider: '#181a20',   // 布局分隔线（naive dividerColor）
  scrollbar:     '#3a4050',   // 滚动条

  // ---------- 文字（从白到灰） ----------
  text0: '#ffffff',
  text1: '#f2f3f5',   // 标题 / 主文字
  text2: '#dfe2e8',   // 正文
  text3: '#a6abb6',   // 次级文字（naive textColor2）
  text4: '#8a909c',   // 弱化文字 / 图标
  text5: '#6a707c',   // 提示 / 占位
  text6: '#565b66',   // 最弱 / 禁用

  // ---------- 语义色（不随山峰主题，保持语义可辨识） ----------
  success:     '#34d399',
  successHover: '#5fe2b8',
  warning:     '#fbbf24',
  danger:      '#f87171',
  dangerSolid: '#dc3c3c',
  dangerBg:    'rgba(220,60,60,.18)',   // 删除悬停底
  dangerStrong:'rgba(220,60,60,.9)',    // 删除按钮实底

  // ---------- 聊天气泡（随模式+主题：chatUserBg/chatUserBorder 由 deriveAccent 派生覆盖，勿改此处） ----------

  // ---------- 纯色（媒体底恒为黑 / 强调按钮文字恒为白，两模式一致） ----------
  black: '#000000',   // 视频 / 播放器底色
  white: '#ffffff',

  // ---------- 极轻底色（面板上的轻描边/轻底：框选、编组框、浮层按钮底） ----------
  panelTint:     'rgba(255,255,255,.03)',
  // ---------- 浮层（toast / 遮罩玻璃） ----------
  toastBg:       'rgba(24,27,36,.94)',   // 消息弹窗底
  panelBlur:     'rgba(24,27,36,.9)',    // 玻璃面板底
  overlayGlaze:  'rgba(255,255,255,.07)',// 浮层描边 / 高亮
  overlayHover:  'rgba(255,255,255,.08)',// 浮层悬停
  overlayPressed:'rgba(255,255,255,.14)',// 浮层按下
  overlayIcon:   'rgba(166,171,182,.55)',// 浮层关闭图标
  shadowDeep:    'rgba(0,0,0,.5)',       // 深投影色
  shadowSoft:    'rgba(0,0,0,.35)'       // 柔和投影色
};

const lightBase = {
  // ---------- 中性底色（与深色语义一一对应；亮→颗粒递进：页底最亮，嵌入块逐级压灰） ----------
  bg:            '#f3f4f7',   // 应用 / 登录页底色（浅灰，避免刺眼纯白）
  bgDeep:        '#e7eaef',   // 最深内嵌：思考块、代码、视频信息条（比底色压灰一层，形成内嵌感）
  surface3:      '#e2e6ec',   // 下凹内层块：引用盒、生成项、资产卡片（再深一档）
  surface2:      '#ffffff',   // 卡片 / 面板基础（naive cardColor，纯白）
  surfaceHover:  '#eceff4',   // 悬停高亮 / AI 气泡底（浅灰，与纯白卡片区分）
  surface1:      '#ffffff',   // 抬升表面：输入框、编辑器（naive inputColor）
  surfaceActive: '#e3ecf9',   // 选中项底（浅蓝灰，会话列表）

  // ---------- 实底控件（按钮） ----------
  control:        '#e2e6ec',
  controlHover:   '#d6dbe3',
  controlPressed: '#eef0f4',

  // ---------- 边框 / 滚动条 ----------
  border:        '#d8dce3',   // 主边框（naive borderColor）
  borderSoft:    '#e1e4ea',   // 次级边框（元素 / 内部区块）
  borderInner:   '#e8ebf1',   // 细分隔线
  borderDivider: '#eef0f4',   // 布局分隔线（naive dividerColor）
  scrollbar:     '#c5cbd5',   // 滚动条

  // ---------- 文字（从深到浅） ----------
  text0: '#ffffff',           // 纯白：强调按钮文字 / 顶部浮层文字（两模式一致，勿改）
  text1: '#1c1f28',   // 标题 / 主文字
  text2: '#333842',   // 正文
  text3: '#525966',   // 次级文字（naive textColor2）
  text4: '#707886',   // 弱化文字 / 图标
  text5: '#9299a6',   // 提示 / 占位
  text6: '#b4bbc5',   // 最弱 / 禁用

  // ---------- 语义色（浅底上加深保证对比度，色相保持） ----------
  success:     '#12a075',
  successHover: '#0e8f66',
  warning:     '#d97706',
  danger:      '#dc2626',
  dangerSolid: '#e03131',
  dangerBg:    'rgba(220,38,38,.12)',
  dangerStrong:'rgba(220,38,38,.9)',

  // ---------- 聊天气泡（随模式+主题：chatUserBg/chatUserBorder 由 deriveAccent 派生覆盖） ----------

  // ---------- 纯色（媒体底恒为黑 / 强调按钮文字恒为白） ----------
  black: '#000000',
  white: '#ffffff',

  // ---------- 极轻底色（浅色模式转深色叠加：框选、编组框、浮层按钮底） ----------
  panelTint:     'rgba(26,32,42,.04)',
  // ---------- 浮层（toast / 遮罩玻璃） ----------
  toastBg:       'rgba(255,255,255,.96)',  // 消息弹窗底（浅色玻璃）
  panelBlur:     'rgba(255,255,255,.9)',   // 玻璃面板底
  overlayGlaze:  'rgba(26,32,42,.10)',     // 浮层描边 / 高亮（转深色叠加）
  overlayHover:  'rgba(26,32,42,.14)',     // 浮层悬停
  overlayPressed:'rgba(26,32,42,.22)',     // 浮层按下
  overlayIcon:   'rgba(46,52,64,.5)',      // 浮层关闭图标
  shadowDeep:    'rgba(38,45,60,.16)',     // 深投影色（浅色模式用柔和灰影）
  shadowSoft:    'rgba(38,45,60,.08)'      // 柔和投影色
};

// ================================================================
// ④ 明暗模式（两种模式的令牌一一对应，切换只需一个变量）
// ================================================================
export const modes = {
  dark:  { label: '深色', en: 'Dark',  base: darkBase },
  light: { label: '浅色', en: 'Light', base: lightBase }
};

const MODE_STORAGE_KEY = 'h3-ui-mode';

function detectActiveMode() {
  try {
    const v = localStorage.getItem(MODE_STORAGE_KEY);
    if (v && modes[v]) return v;
  } catch (_) {}
  return ACTIVE_MODE;
}

export const activeMode = detectActiveMode();
export const activeModeMeta = modes[activeMode] || modes.dark;

// 运行时切换明暗模式（控制台/UI：setMode('light') / setMode('dark')），写入 localStorage 后刷新。
// 与山峰主题正交：setTheme 只管 accent 色系，setMode 只管明暗基础令牌。
export function setMode(name) {
  if (!name || !modes[name]) { console.warn(`模式「${name}」不存在，可选：${Object.keys(modes).join(' / ')}`); return false; }
  try { localStorage.setItem(MODE_STORAGE_KEY, name); } catch (_) {}
  location.reload();
  return true;
}
// 快捷切换：当前深色 → 浅色，当前浅色 → 深色
export function toggleMode() {
  return setMode(activeMode === 'dark' ? 'light' : 'dark');
}

// ================================================================
// ⑤ 组装：当前模式基础令牌 + 当前山峰主题派生强调色
// ================================================================
const STORAGE_KEY = 'h3-ui-theme';

function detectActiveTheme() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v && themes[v]) return v;
  } catch (_) {}
  return ACTIVE_THEME;
}

export const activeTheme = detectActiveTheme();
export const activeThemeMeta = themes[activeTheme] || themes[ACTIVE_THEME];

// 全站生效调色板（当前模式基础令牌 + 当前山峰主题派生出的强调色）
export const palette = { ...activeModeMeta.base, ...deriveAccent(activeThemeMeta, activeMode) };

// ================================================================
// ⑦ 视频封面风格（config.js 的模板卡片封面）：随山峰主题自动派生
// 用主题强调色 accent / accentTo 提亮、压暗、混色生成三层渐变，
// 换主题时生成卡片封面色调同步变化（封面为媒体卡，深色渐变在浅色模式同样成立，不随模式变）。
// ================================================================
function deriveCovers(meta) {
  const A = meta.accent, T = meta.accentTo;   // 峰貌主色 / 渐变终点
  return {
    // 单文本：主题色暖光透射 + 同色深景深
    t2va: `radial-gradient(120% 90% at 70% 18%, ${lighten(A, .35)}, transparent 55%),
          linear-gradient(160deg, ${darken(A, .45)}, ${darken(A, .8)})`,
    // 首尾图：主题终点色冷调纵向渐变（首层层光 → 底深景）
    first_last: `radial-gradient(55% 42% at 50% 30%, ${lighten(T, .4)}, transparent 62%),
          radial-gradient(110% 100% at 50% 105%, ${darken(T, .35)}, transparent 72%),
          linear-gradient(168deg, ${darken(T, .55)}, ${darken(T, .9)})`,
    // 多图：accent 高光 + accentTo 混色，多彩层次
    image: `radial-gradient(48% 38% at 50% 24%, ${lighten(A, .3)}, transparent 62%),
          radial-gradient(110% 100% at 50% 105%, ${darken(T, .45)}, transparent 72%),
          linear-gradient(164deg, ${mix(A, T, .5)}, ${darken(T, .8)})`
  };
}

// 供 config.js 引用的封面渐变（对应 tr2va / first_last / image 三个模式）
export const coverStyles = deriveCovers(activeThemeMeta);

// 供需要在模板/卡片中按山峰自定义封面的场景使用
export function coverOf(themeKey) {
  return themes[themeKey] ? deriveCovers(themes[themeKey]) : coverStyles;
}

// 运行时切换主题（浏览器控制台：setTheme('fuji')，或 UI），写入 localStorage 后刷新
export function setTheme(name) {
  if (!themes[name]) { console.warn(`主题「${name}」不存在，可选：${Object.keys(themes).join(' / ')}`); return false; }
  try { localStorage.setItem(STORAGE_KEY, name); } catch (_) {}
  location.reload();
  return true;
}

// ================================================================
// ⑧ 序列化工具
// ================================================================
// 将调色板序列化为 CSS 变量声明（camelCase → kebab-case）
// 例：accentHover → --accent-hover；panelTint → --panel-tint
export function toCssVars(p) {
  return Object.entries(p)
    .map(([key, val]) => `--${key.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}: ${val};`)
    .join(' ');
}

// =====================================================================
// 便捷取色：rgba 叠加统一用 color-mix 与 --var 组合，
// 例：color-mix(in srgb, var(--accent) 14%, transparent)
// =====================================================================

// 由 CSS 变量名取样式值（供 JS/naive 使用）
export function varName(key) {
  return `var(--${key})`;
}
