/**
 * 视频取回与本地缓存
 * ------------------------------------------------------------------
 * 豆包 CDN 的视频直链在 WebView 里会被拒绝（403：来源/UA 校验），
 * 所以播放前必须先由后端（Rust reqwest + 正确 Referer/UA）把文件落盘，
 * 再通过 Tauri 的 asset 协议交给 <video> 播放：
 *   - 走 asset 协议 → 支持 Range / 任意拖动进度条 / 重启后仍可播放
 *   - 后端不可用时回退成 blob: URL（仅当前会话有效）
 *   - 再回退原始 https 直链（部分平台 CDN 允许直连）
 */
import { invoke, convertFileSrc } from '@tauri-apps/api/core';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const isDesktopRuntime = (): boolean => {
  if (typeof window === 'undefined') return false;
  const w = window as any;
  return Boolean(w.__TAURI_INTERNALS__ || w.__TAURI__);
};

const isRemote = (url: string): boolean => /^https?:\/\//i.test(url);
const isAlreadyPlayable = (url: string): boolean => /^(data:|blob:|asset:)/i.test(url) || url.startsWith('http://asset.localhost');

/** 把后端返回的文件路径转成 <video>/<img> 能直接使用的 URL */
export const localPathToSrc = (path: string): string => {
  if (!path) return '';
  try {
    return convertFileSrc(path);
  } catch {
    return path;
  }
};

/** 通过 Tauri HTTP 抓成 Blob（不被浏览器 CORS / Origin 拦截） */
async function fetchAsBlob(url: string): Promise<Blob | null> {
  try {
    const res = await tauriFetch(url, {
      method: 'GET',
      headers: {
        Referer: 'https://www.doubao.com/',
        'User-Agent': DESKTOP_UA,
      },
      connectTimeout: 30000,
    });
    if (!res.ok) {
      console.warn('[videoCache] 抓取失败：HTTP', res.status, String(url).slice(0, 120));
      return null;
    }
    const type = res.headers.get('content-type') || '';
    if (/text\/html|application\/json/i.test(type)) {
      console.warn('[videoCache] 返回的不是视频：', type);
      return null;
    }
    const buffer = await res.arrayBuffer();
    if (!buffer || buffer.byteLength < 2048) return null;
    return new Blob([buffer], { type: 'video/mp4' });
  } catch (error) {
    console.warn('[videoCache] 抓取异常', error);
    return null;
  }
}

/**
 * 把远端视频变成可播放的本地地址。
 * 返回 asset://（持久） > blob:（本会话） > 原始地址（兜底）。
 */
export async function toPlayableVideoSrc(url: string, fileNameHint?: string): Promise<string> {
  const raw = String(url || '').trim();
  if (!raw) return '';
  if (!isRemote(raw) || isAlreadyPlayable(raw)) return raw;

  // 1) 后端落盘：断网重开也能播，且支持拖动进度条
  if (isDesktopRuntime()) {
    try {
      const path = await invoke<string>('cache_remote_video', {
        url: raw,
        fileName: fileNameHint || null,
      });
      if (path) return localPathToSrc(path);
    } catch (error) {
      console.warn('[videoCache] 本地缓存失败，回退 blob', error);
    }
  }

  // 2) 前端抓取成 blob
  const blob = await fetchAsBlob(raw);
  if (blob) return URL.createObjectURL(blob);

  // 3) 原始直链（有些平台允许 WebView 直接播放）
  return raw;
}

/** 已缓存到本地的视频直接返回路径，避免重复下载 */
export async function resolveCachedVideoPath(url: string): Promise<string | null> {
  if (!isDesktopRuntime() || !isRemote(url)) return null;
  try {
    const path = await invoke<string>('cache_remote_video', { url, fileName: null });
    return path || null;
  } catch {
    return null;
  }
}
