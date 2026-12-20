/**
 * 统一的 HTTP 客户端。
 *
 * - 在 Tauri 桌面端：使用 tauri-plugin-http，请求经由 Rust 原生 HTTP 栈发送，
 *   完全绕过 WebView 的同源策略（CORS），可直连任意 API。
 * - 在浏览器端：回退到全局 fetch，行为与原来相同。
 *
 * 用法：在模块顶部加一行
 *   import { fetch } from '../utils/httpClient';
 * 即可遮蔽全局 fetch，无需修改任何现有的 fetch() 调用。
 */

const IS_TAURI =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// 缓存已加载的 Tauri fetch，避免每次请求都触发动态 import
let _tauriFetch: ((input: any, init?: any) => Promise<Response>) | null = null;

export async function fetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  if (IS_TAURI) {
    if (!_tauriFetch) {
      const mod = await import('@tauri-apps/plugin-http');
      _tauriFetch = mod.fetch as unknown as (input: any, init?: any) => Promise<Response>;
    }
    return _tauriFetch(input, init);
  }
  return globalThis.fetch(input, init);
}
