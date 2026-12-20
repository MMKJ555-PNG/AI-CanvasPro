import { theme, type ThemeConfig } from 'antd';

// Resolve the same palette as the document. Ant Design needs concrete colours for its algorithms.
export function getComponentTheme(dark: boolean): ThemeConfig {
  const css = getComputedStyle(document.documentElement);
  const token = (key: string) => css.getPropertyValue('--' + key).trim();
  const panel = token('panel');
  const accent = token('accent');
  const quiet = token('quiet');
  const field = {
    colorBgContainer: token('field-bg'), colorBorder: token('field-border'),
    borderRadius: 10, borderRadiusSM: 8, borderRadiusLG: 10,
    hoverBorderColor: accent, activeBorderColor: token('focus'),
    activeShadow: 'var(--ui-focus-ring)',
  };
  return {
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      fontFamily: token('font-ui'), fontSize: 14, borderRadius: 10, borderRadiusLG: 16,
      borderRadiusSM: 8, borderRadiusXS: 6, controlHeight: 36, controlHeightSM: 28, controlHeightLG: 44,
      colorPrimary: accent, colorInfo: accent, colorLink: accent, colorPrimaryHover: token('focus'),
      colorPrimaryActive: token('accent-pressed'), colorPrimaryBg: token('surface'),
      colorSuccess: token('success'), colorWarning: token('warning'), colorError: token('danger'),
      colorText: token('ink'), colorTextSecondary: quiet, colorTextTertiary: token('fg-tertiary'),
      colorTextPlaceholder: token('fg-quaternary'), colorTextDisabled: token('disabled-fg'),
      colorBgBase: token('page'), colorBgLayout: token('page'), colorBgContainer: panel,
      colorBgElevated: panel, colorBgContainerDisabled: token('disabled-bg'), colorBgMask: token('ui-scrim'),
      colorBorder: token('line-strong'), colorBorderSecondary: token('line'),
      boxShadow: token('depth-1'), boxShadowSecondary: token('depth-2'),
    },
    components: {
      Layout: { bodyBg: 'transparent', headerBg: token('page'), siderBg: 'transparent' },
      Button: { primaryShadow: 'none', defaultShadow: 'none', dangerShadow: 'none',
        primaryColor: token('action-ink'), fontWeight: 600, paddingInline: 20 },
      Input: field, InputNumber: field,
      // The selected glass includes a gradient, supplied by the dropdown's CSS.
      Select: { ...field, optionSelectedColor: token('selected-ink') },
      Progress: { defaultColor: token('progress-ink') },
      Modal: { contentBg: token('surface-modal'), headerBg: 'transparent', footerBg: 'transparent' },
      Table: { headerBg: token('surface'), borderColor: token('line'), rowHoverBg: token('surface') },
      Tabs: { itemColor: quiet, itemSelectedColor: accent, inkBarColor: accent },
      Tooltip: { colorBgSpotlight: panel, colorTextLightSolid: token('ink') },
    },
  };
}
