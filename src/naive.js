import { darkTheme, lightTheme, createDiscreteApi } from 'naive-ui';
import { palette, activeMode } from './styles/theme.js';

// 当前明暗模式对应的 Naive 基础主题（供 App.vue 的 <n-config-provider> 消费）
export const naiveTheme = activeMode === 'light' ? lightTheme : darkTheme;

// 主题覆盖（让 Naive UI 组件全站配色统一走 src/styles/theme.js 调色板；
// palette 已随当前明暗模式 + 山峰主题生成，深浅模式自动接管）
export const themeOverrides = {
  common: {
    primaryColor: palette.accent,
    primaryColorHover: palette.accentHover,
    primaryColorPressed: palette.accentPressed,
    primaryColorSuppl: palette.accent,
    bodyColor: palette.bg,
    cardColor: palette.surface2,
    modalColor: palette.surface2,
    popoverColor: palette.surface2,
    inputColor: palette.surface1,
    borderColor: palette.border,
    dividerColor: palette.borderDivider,
    textColorBase: palette.text1,
    textColor1: palette.text1,
    textColor2: palette.text3,
    textColor3: palette.text5,
    borderRadius: '8px',
    borderRadiusSmall: '6px',
    // 内置滚动条（下拉/选择/滚动容器等）走统一的 --scrollbar 令牌，悬停强调色
    scrollbarColor: palette.scrollbar,
    scrollbarColorHover: palette.accent
  },
  Button: {
    borderRadiusTiny: '999px',
    borderRadiusSmall: '999px',
    borderRadiusMedium: '999px',
    borderRadiusLarge: '999px'
  },
  Input: {
    borderRadius: '8px',
    heightLarge: '46px',
    fontSizeLarge: '14px'
  },
  Dropdown: {
    borderRadius: '10px',
    padding: '6px'
  },
  // Toast（message 弹窗）精简干练的深色玻璃卡片样式
  Message: {
    borderRadius: '10px',
    padding: '11px 16px',
    minWidth: '300px',
    maxWidth: '460px',
    fontSize: '13px',
    lineHeight: '1.55',
    iconSize: '18px',
    iconMargin: '0 10px 0 0',
    closeSize: '18px',
    closeIconSize: '15px',
    // 统一深色玻璃底（半透明由全局 css 叠加 backdrop-filter 实现）
    color: palette.toastBg,
    colorInfo: palette.toastBg,
    colorSuccess: palette.toastBg,
    colorWarning: palette.toastBg,
    colorError: palette.toastBg,
    colorLoading: palette.toastBg,
    // 文字统一高亮，靠左侧色条 + 图标区分类型
    textColor: palette.text1,
    textColorInfo: palette.text1,
    textColorSuccess: palette.text1,
    textColorWarning: palette.text1,
    textColorError: palette.text1,
    textColorLoading: palette.text1,
    iconColorInfo: palette.info,
    iconColorSuccess: palette.success,
    iconColorWarning: palette.warning,
    iconColorError: palette.danger,
    iconColorLoading: palette.info,
    loadingColor: palette.info,
    // 细边框 + 柔和投影（投影/描边颜色统一走 theme.js 浮层令牌）
    border: `1px solid ${palette.overlayGlaze}`,
    boxShadow: `0 12px 32px ${palette.shadowDeep}, 0 2px 10px ${palette.shadowSoft}`,
    boxShadowInfo: `0 12px 32px ${palette.shadowDeep}, 0 2px 10px ${palette.shadowSoft}`,
    boxShadowSuccess: `0 12px 32px ${palette.shadowDeep}, 0 2px 10px ${palette.shadowSoft}`,
    boxShadowWarning: `0 12px 32px ${palette.shadowDeep}, 0 2px 10px ${palette.shadowSoft}`,
    boxShadowError: `0 12px 32px ${palette.shadowDeep}, 0 2px 10px ${palette.shadowSoft}`,
    boxShadowLoading: `0 12px 32px ${palette.shadowDeep}, 0 2px 10px ${palette.shadowSoft}`,
    // 关闭按钮 hover/press 反馈
    closeIconColor: palette.overlayIcon,
    closeIconColorHover: palette.text1,
    closeIconColorPressed: palette.text0,
    closeColorHover: palette.overlayHover,
    closeColorPressed: palette.overlayPressed
  }
};

// 全局离散消息/对话框（可在 store 等非组件处调用，theme 跟随当前明暗模式）
export const { message, dialog } = createDiscreteApi(['message', 'dialog'], {
  configProviderProps: { theme: naiveTheme, themeOverrides }
});
