import { darkTheme, createDiscreteApi } from 'naive-ui';

// 即梦风格深色主题覆盖（让 Naive UI 组件贴近截图配色）
export const themeOverrides = {
  common: {
    primaryColor: '#38bdf8',
    primaryColorHover: '#4fc3f7',
    primaryColorPressed: '#0ea5e9',
    primaryColorSuppl: '#38bdf8',
    bodyColor: '#0a0b0e',
    cardColor: '#16181e',
    modalColor: '#16181e',
    popoverColor: '#16181e',
    inputColor: '#1a1c22',
    borderColor: '#262931',
    dividerColor: '#181a20',
    textColorBase: '#f2f3f5',
    textColor1: '#f2f3f5',
    textColor2: '#a6abb6',
    textColor3: '#6a707c',
    borderRadius: '8px',
    borderRadiusSmall: '6px'
  },
  Button: {
    borderRadiusTiny: '999px',
    borderRadiusSmall: '999px',
    borderRadiusMedium: '999px',
    borderRadiusLarge: '999px'
  },
  Input: {
    borderRadius: '8px'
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
    color: 'rgba(24,27,36,0.94)',
    colorInfo: 'rgba(24,27,36,0.94)',
    colorSuccess: 'rgba(24,27,36,0.94)',
    colorWarning: 'rgba(24,27,36,0.94)',
    colorError: 'rgba(24,27,36,0.94)',
    colorLoading: 'rgba(24,27,36,0.94)',
    // 文字统一高亮，靠左侧色条 + 图标区分类型
    textColor: '#eef0f4',
    textColorInfo: '#eef0f4',
    textColorSuccess: '#eef0f4',
    textColorWarning: '#eef0f4',
    textColorError: '#eef0f4',
    textColorLoading: '#eef0f4',
    iconColorInfo: '#38bdf8',
    iconColorSuccess: '#34d399',
    iconColorWarning: '#fbbf24',
    iconColorError: '#f87171',
    iconColorLoading: '#38bdf8',
    loadingColor: '#38bdf8',
    // 细边框 + 柔和投影（投影颜色统一走 base boxShadow）
    border: '1px solid rgba(255,255,255,0.07)',
    boxShadow: '0 12px 32px rgba(0,0,0,0.5), 0 2px 10px rgba(0,0,0,0.35)',
    boxShadowInfo: '0 12px 32px rgba(0,0,0,0.5), 0 2px 10px rgba(0,0,0,0.35)',
    boxShadowSuccess: '0 12px 32px rgba(0,0,0,0.5), 0 2px 10px rgba(0,0,0,0.35)',
    boxShadowWarning: '0 12px 32px rgba(0,0,0,0.5), 0 2px 10px rgba(0,0,0,0.35)',
    boxShadowError: '0 12px 32px rgba(0,0,0,0.5), 0 2px 10px rgba(0,0,0,0.35)',
    boxShadowLoading: '0 12px 32px rgba(0,0,0,0.5), 0 2px 10px rgba(0,0,0,0.35)',
    // 关闭按钮 hover/press 反馈
    closeIconColor: 'rgba(166,171,182,0.55)',
    closeIconColorHover: '#e8ecf2',
    closeIconColorPressed: '#f2f3f5',
    closeColorHover: 'rgba(255,255,255,0.08)',
    closeColorPressed: 'rgba(255,255,255,0.14)'
  }
};

// 全局离散消息/对话框（可在 store 等非组件处调用）
export const { message, dialog } = createDiscreteApi(['message', 'dialog'], {
  configProviderProps: { theme: darkTheme, themeOverrides }
});
