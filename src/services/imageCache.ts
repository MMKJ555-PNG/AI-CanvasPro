/**
 * 图片本地化：生成结果先整张落到本地，再用本地地址显示（避免边下边显示、闪烁）
 */
import { invokeTauri, isTauriRuntime } from '../utils/tauriRuntime';

const cache = new Map<string, string>();

export async function toLocalImageSrc(url?: string): Promise<string> {
  if (!url) return '';
  if (/^(data:|blob:|asset:)/i.test(url) || url.startsWith('http://asset.localhost')) return url;
  if (!/^https?:\/\//i.test(url)) return url;
  if (!isTauriRuntime()) return url;
  const hit = cache.get(url);
  if (hit) return hit;
  try {
    const path = await invokeTauri<string>('cache_remote_image', { url });
    const { convertFileSrc } = await import('@tauri-apps/api/core');
    const local = convertFileSrc(path);
    cache.set(url, local);
    return local;
  } catch (error) {
    console.warn('[imageCache] 本地化失败，回退远程地址', error);
    return url;
  }
}

export const getCachedLocalImage = (url?: string): string => (url && cache.get(url)) || url || '';
