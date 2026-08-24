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
  }
};

// 全局离散消息/对话框（可在 store 等非组件处调用）
export const { message, dialog } = createDiscreteApi(['message', 'dialog'], {
  configProviderProps: { theme: darkTheme, themeOverrides }
});
