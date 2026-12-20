/**
 * 场景图片保存
 *
 * 交互：点击「下载」只弹出系统的「另存为」窗口，由用户自己选择目录并手动保存（不做自动保存）。
 *  - 支持 File System Access API（Tauri / Chromium）时：调用原生另存为对话框
 *  - 若环境不支持：回退到浏览器默认下载
 *  - 用户取消保存：静默返回，不提示、不写文件
 */

import { fetch as appFetch } from './httpClient';
import { isTauriRuntime, invokeTauri } from './tauriRuntime';

export { isTauriRuntime };

export const SCENE_DOWNLOAD_DIR_KEY = 'scene_download_dir';

export function getSceneDownloadDir(): string {
  try { return localStorage.getItem(SCENE_DOWNLOAD_DIR_KEY) || ''; } catch { return ''; }
}

export function setSceneDownloadDir(dir: string): void {
  try {
    if (dir && dir.trim()) localStorage.setItem(SCENE_DOWNLOAD_DIR_KEY, dir.trim());
    else localStorage.removeItem(SCENE_DOWNLOAD_DIR_KEY);
  } catch { /* ignore */ }
}


export const parentDir = (fullPath: string): string => {
  const idx = fullPath.lastIndexOf('\\');
  return idx > 0 ? fullPath.slice(0, idx) : fullPath;
};

/** 默认保存目录（由后端返回，仅用于界面提示） */
export async function getDefaultSceneDir(): Promise<string> {
  if (!isTauriRuntime()) return '';
  try { return await invokeTauri<string>('scene_default_dir'); } catch { return ''; }
}

/** data URL → Blob（不依赖 fetch，避免 WebView2 对 data: 的 fetch 限制） */
export function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',');
  if (!/^data:/i.test(dataUrl) || comma < 0) {
    throw new Error('不是有效的 data URL');
  }
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  const mime = /:(.*?);/.exec(meta)?.[1] || 'image/png';
  const isBase64 = /;base64/i.test(meta);
  if (isBase64) {
    const binary = atob(payload);
    const buffer = new ArrayBuffer(binary.length);
    const view = new Uint8Array(buffer);
    for (let i = 0; i < binary.length; i += 1) view[i] = binary.charCodeAt(i);
    return new Blob([buffer], { type: mime });
  }
  const text = new TextEncoder().encode(decodeURIComponent(payload));
  return new Blob([text.buffer as ArrayBuffer], { type: mime });
}

/**
 * 把任务里的图片引用解析成 Blob。
 * 支持：data URL、blob: URL、http(s) 图片地址（远程地址先抓取再保存）。
 */
export async function resolveImageBlob(source: string): Promise<Blob> {
  if (!source) throw new Error('图片数据为空');
  if (/^data:/i.test(source)) {
    const blob = dataUrlToBlob(source);
    if (!blob.size) throw new Error('图片数据为空');
    return blob;
  }
  if (/^(https?|blob):/i.test(source)) {
    // 远程地址优先走应用内 HTTP 客户端（Tauri 下不受浏览器 CORS 限制）
    let resp: Response;
    try {
      resp = await appFetch(source, { method: 'GET' });
    } catch (error) {
      console.warn('[sceneDownload] 应用内抓取失败，改用浏览器 fetch', error);
      resp = await fetch(source);
    }
    if (!resp.ok) throw new Error('图片下载失败：HTTP ' + resp.status);
    const blob = await resp.blob();
    if (!blob.size) throw new Error('图片下载失败：返回内容为空');
    const type = blob.type || 'image/png';
    return type.startsWith('image/') ? blob : new Blob([blob], { type: 'image/png' });
  }
  throw new Error('不支持的图片地址');
}

/** 依据 MIME 推断扩展名 */
const extOfMime = (mime: string): string => {
  if (/jpe?g/i.test(mime)) return '.jpg';
  if (/webp/i.test(mime)) return '.webp';
  if (/gif/i.test(mime)) return '.gif';
  return '.png';
};

export interface SceneSaveOutcome {
  /** saved=已保存；canceled=用户取消；fallback=浏览器默认下载 */
  status: 'saved' | 'canceled' | 'fallback';
  /** 文件名（另存为选择的文件名或浏览器下载名） */
  fileName?: string;
  /** 保存方式 */
  via?: 'dialog' | 'browser';
}

/**
 * 弹出「另存为」对话框，让用户手动选择保存位置并保存。
 * 不会自动写入任何默认目录。
 */
export async function saveSceneImageWithDialog(
  dataUrl: string | undefined,
  fileName: string,
): Promise<SceneSaveOutcome> {
  if (!dataUrl) throw new Error('图片数据为空');

  // 先解析成真实 Blob：远程 URL / data URL / blob URL 都能保存
  const blob = await resolveImageBlob(dataUrl);
  const ext = extOfMime(blob.type || '');
  const baseName = fileName.replace(/\.(png|jpe?g|webp|gif)$/i, '');
  const name = baseName + ext;

  const picker = (window as any).showSaveFilePicker;
  if (typeof picker === 'function') {
    try {
      const handle = await picker.call(window, {
        suggestedName: name,
        types: [{
          description: ext === '.jpg' ? 'JPEG 图片' : ext === '.webp' ? 'WebP 图片' : 'PNG 图片',
          accept: { [blob.type || 'image/png']: [ext] },
        }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      // 校验写入结果，避免出现 0 字节文件却提示成功
      try {
        const written = await handle.getFile();
        if (!written || !written.size) throw new Error('文件写入为空');
      } catch (verifyError: any) {
        if (verifyError && verifyError.message === '文件写入为空') throw verifyError;
        // 某些实现不支持 getFile，忽略校验
      }
      return { status: 'saved', fileName: handle.name || name, via: 'dialog' };
    } catch (error: any) {
      if (error && (error.name === 'AbortError' || error.name === 'NotAllowedError')) {
        return { status: 'canceled' };
      }
      // 另存为失败（权限/路径异常）时回退到浏览器下载，避免“看似保存了但没文件”
      console.warn('[sceneDownload] 另存为失败，回退浏览器下载', error);
    }
  }

  // 回退：用 Blob URL 触发下载（远程图片也能正常保存）
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  return { status: 'fallback', fileName: name, via: 'browser' };
}

/** 仅打开文件夹（设置目录时使用） */
export async function openFolderPath(path: string): Promise<boolean> {
  if (!isTauriRuntime()) return false;
  try {
    await invokeTauri('open_folder', { path });
    return true;
  } catch (error) {
    console.warn('[sceneDownload] 打开目录失败', error);
    return false;
  }
}
