export const ZOOM_STORAGE_KEY = 'ui_zoom';
export const ZOOM_MIN = 50;
export const ZOOM_MAX = 200;

const IS_TAURI =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/**
 * 缩放实现：transform: scale() + 缩小 #root 的逻辑尺寸。
 *
 * setZoom API 只改变渲染层缩放，不改变 CSS 布局视口，
 * 导致三列布局仍按原宽度计算，渲染放大后右侧超出物理屏幕，
 * overflow: hidden/auto 对渲染层溢出无效。
 *
 * transform 方案：将 #root 逻辑尺寸缩到 (100/scale)vw × (100/scale)vh，
 * 再 scale 回视口大小，子组件通过 height/width: 100% 继承正确尺寸，
 * 所有列都在缩小后的逻辑空间里排布，不会超出物理屏幕。
 */
export function applyUiZoom(percent: number): void {
  const scale = percent / 100;

  // 清除旧方案残留
  document.documentElement.style.zoom = '';

  const root = document.getElementById('root');
  if (!root) return;

  if (scale === 1) {
    root.style.transform = '';
    root.style.width = '';
    root.style.height = '';
    document.documentElement.style.removeProperty('--app-100vh');
  } else {
    const inv = (100 / scale).toFixed(6);
    root.style.transform = `scale(${scale})`;
    root.style.transformOrigin = '0 0';
    root.style.width = `${inv}vw`;
    root.style.height = `${inv}vh`;
    // 让 CSS 容器用正确的逻辑高度，而不是原始 100vh（会溢出 #root）
    document.documentElement.style.setProperty('--app-100vh', `${inv}vh`);
  }
}

export function loadAndApplyUiZoom(): void {
  const saved = localStorage.getItem(ZOOM_STORAGE_KEY);
  if (!saved) return;
  const ratio = parseFloat(saved);
  if (!isNaN(ratio) && ratio >= ZOOM_MIN / 100 && ratio <= ZOOM_MAX / 100) {
    applyUiZoom(Math.round(ratio * 100));
  }
}
