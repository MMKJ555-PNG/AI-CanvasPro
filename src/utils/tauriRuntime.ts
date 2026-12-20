/**
 * Tauri 运行时探测与命令调用。
 *
 * 下载功能同时兼容两种运行环境：
 *  - Tauri 桌面端：调用 Rust 原生命令（原生目录选择 + 直接落盘）
 *  - 浏览器 / 网页预览：回退到 File System Access API / 浏览器下载
 */

export const isTauriRuntime = (): boolean => {
  if (typeof window === 'undefined') return false;
  const w = window as any;
  return !!(w.__TAURI_INTERNALS__ || w.__TAURI__);
};

/** 动态加载 @tauri-apps/api/core，避免浏览器环境下打包报错 */
export const invokeTauri = async <T = unknown>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> => {
  const core = await import('@tauri-apps/api/core');
  return core.invoke<T>(cmd, args);
};
