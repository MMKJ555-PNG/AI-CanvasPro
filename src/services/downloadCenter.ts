/**
 * 工作台下载中心
 *
 * 设计目标：
 *  - 取消旧版「设置 → 全局下载地址」，改为每个工作台（项目）独立保存下载位置；
 *  - 工作台之间完全隔离：配置按 workspaceId 存在 localStorage，浏览器句柄按 key 存在 IndexedDB；
 *  - 桌面端走 Tauri 原生目录选择 + Rust 直接落盘，不依赖 WebView 的 File System Access API；
 *  - 浏览器端回退 File System Access API，再回退浏览器默认下载；
 *  - 同名文件由 Rust 端自动追加序号，不覆盖已有文件。
 */

import { fetch as appFetch } from '../utils/httpClient';
import { isTauriRuntime, invokeTauri } from '../utils/tauriRuntime';
import {
  blobToBase64DataUrl,
  clearDirHandle,
  getDirHandle,
  saveDirHandle,
  triggerBrowserDownload,
  verifyPermission,
  workspaceDirHandleKey,
  writeBlobToDirectory,
} from '../utils/downloadHelper';
import { blobToPngBlob, imageSourceToBlob, sanitizeFileName } from '../utils/imageUtils';

const CONFIG_STORAGE_KEY = 'workspace_download_configs_v1';

export type WorkspaceDownloadMode = 'native' | 'handle';

export interface WorkspaceDownloadConfig {
  mode: WorkspaceDownloadMode;
  /** native：绝对路径；handle：文件夹名称（浏览器沙盒无法取得绝对路径） */
  dir: string;
  /** 保存完成后是否自动打开下载文件夹 */
  autoOpen: boolean;
  updatedAt: number;
}

export interface WorkspaceDownloadMeta {
  /** 用户是否为该工作台单独指定过目录 */
  configured: boolean;
  mode: WorkspaceDownloadMode | 'default';
  /** 当前生效的下载目录（自定义目录或该工作台默认目录） */
  dir: string;
  /** 该工作台的默认目录（未自定义时使用） */
  defaultDir: string;
  autoOpen: boolean;
  /** 当前环境是否支持选择文件夹 */
  supportsPicker: boolean;
}

export interface WorkspaceSaveResult {
  via: 'native' | 'handle' | 'browser';
  /** 实际保存路径（浏览器下载时可能为空） */
  path?: string;
  fileName: string;
}

export interface PickWorkspaceDirResult {
  ok: boolean;
  canceled?: boolean;
  dir?: string;
  mode?: WorkspaceDownloadMode;
  error?: string;
}

type WorkspaceDownloadConfigMap = Record<string, WorkspaceDownloadConfig>;

const readConfigs = (): WorkspaceDownloadConfigMap => {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const next: WorkspaceDownloadConfigMap = {};
    Object.entries(parsed as Record<string, unknown>).forEach(([workspaceId, value]) => {
      if (!workspaceId || !value || typeof value !== 'object' || Array.isArray(value)) return;
      const record = value as Record<string, unknown>;
      const mode: WorkspaceDownloadMode = record.mode === 'handle' ? 'handle' : 'native';
      const dir = typeof record.dir === 'string' ? record.dir : '';
      next[workspaceId] = {
        mode,
        dir,
        autoOpen: record.autoOpen === true,
        updatedAt: typeof record.updatedAt === 'number' ? record.updatedAt : Date.now(),
      };
    });
    return next;
  } catch (error) {
    console.warn('[downloadCenter] 读取工作台下载配置失败', error);
    return {};
  }
};

const writeConfigs = (configs: WorkspaceDownloadConfigMap): void => {
  try {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(configs));
  } catch (error) {
    console.warn('[downloadCenter] 保存工作台下载配置失败', error);
  }
};

const sanitizeDownloadFileName = (name: string): string => {
  const cleaned = (name || '')
    .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || 'download';
};

const dataUrlToBlob = (dataUrl: string): Blob => {
  const comma = dataUrl.indexOf(',');
  if (!/^data:/i.test(dataUrl) || comma < 0) {
    throw new Error('不是有效的 data URL');
  }
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  const mime = /:(.*?);/.exec(meta)?.[1] || 'application/octet-stream';
  if (!/;base64/i.test(meta)) {
    return new Blob([decodeURIComponent(payload)], { type: mime });
  }
  const binary = atob(payload);
  const buffer = new ArrayBuffer(binary.length);
  const view = new Uint8Array(buffer);
  for (let index = 0; index < binary.length; index += 1) {
    view[index] = binary.charCodeAt(index);
  }
  return new Blob([buffer], { type: mime });
};

const defaultDirCache = new Map<string, string>();

/** 工作台默认下载目录（Rust 生成，按工作台名 + 编号隔离） */
export async function getDefaultWorkspaceDownloadDir(
  workspaceName?: string,
  workspaceId?: string,
): Promise<string> {
  if (!isTauriRuntime()) return '';
  const cacheKey = `${workspaceId || ''}::${workspaceName || ''}`;
  const cached = defaultDirCache.get(cacheKey);
  if (cached !== undefined) return cached;
  try {
    const dir = await invokeTauri<string>('workspace_default_download_dir', {
      workspaceName: workspaceName || '',
      workspaceId: workspaceId || '',
    });
    const value = dir || '';
    if (value) defaultDirCache.set(cacheKey, value);
    return value;
  } catch (error) {
    console.warn('[downloadCenter] 获取工作台默认下载目录失败', error);
    return '';
  }
}

/** 读取某个工作台的下载配置信息（自定义目录 / 默认目录 / 自动打开） */
export async function getWorkspaceDownloadMeta(
  workspaceId: string,
  workspaceName?: string,
): Promise<WorkspaceDownloadMeta> {
  const config = workspaceId ? readConfigs()[workspaceId] : undefined;
  const defaultDir = await getDefaultWorkspaceDownloadDir(workspaceName, workspaceId);
  const hasHandlePicker = typeof (window as any).showDirectoryPicker === 'function';
  return {
    configured: !!config?.dir,
    mode: config?.dir ? config.mode : 'default',
    dir: config?.dir || defaultDir,
    defaultDir,
    autoOpen: config?.autoOpen === true,
    supportsPicker: isTauriRuntime() || hasHandlePicker,
  };
}

/**
 * 为某个工作台选择下载文件夹（只影响该工作台）。
 * 桌面端使用原生目录选择框；浏览器端使用 File System Access API。
 */
export async function pickWorkspaceDownloadDir(
  workspaceId: string,
  workspaceName?: string,
  startDir?: string,
): Promise<PickWorkspaceDirResult> {
  if (!workspaceId) throw new Error('工作台信息缺失');

  if (isTauriRuntime()) {
    const picked = await invokeTauri<string | null>('pick_download_folder', {
      startDir: startDir || '',
      title: '选择当前工作台的下载保存位置',
    });
    if (!picked) return { ok: false, canceled: true };

    const configs = readConfigs();
    configs[workspaceId] = {
      mode: 'native',
      dir: picked,
      autoOpen: configs[workspaceId]?.autoOpen === true,
      updatedAt: Date.now(),
    };
    writeConfigs(configs);
    defaultDirCache.delete(`${workspaceId}::${workspaceName || ''}`);
    return { ok: true, dir: picked, mode: 'native' };
  }

  const picker = (window as any).showDirectoryPicker;
  if (typeof picker !== 'function') {
    return { ok: false, error: '当前环境不支持选择文件夹，将使用浏览器默认下载目录' };
  }

  try {
    const handle: FileSystemDirectoryHandle = await picker.call(window, {
      mode: 'readwrite',
      startIn: 'downloads',
    });
    await saveDirHandle(workspaceDirHandleKey(workspaceId), handle);

    const configs = readConfigs();
    const dirName = handle.name || '已选择文件夹';
    configs[workspaceId] = {
      mode: 'handle',
      dir: dirName,
      autoOpen: configs[workspaceId]?.autoOpen === true,
      updatedAt: Date.now(),
    };
    writeConfigs(configs);
    defaultDirCache.delete(`${workspaceId}::${workspaceName || ''}`);
    return { ok: true, dir: dirName, mode: 'handle' };
  } catch (error: any) {
    if (error?.name === 'AbortError' || error?.name === 'NotAllowedError') {
      return { ok: false, canceled: true };
    }
    throw error;
  }
}

/** 清除某个工作台的自定义下载目录（恢复该工作台的默认目录） */
export async function resetWorkspaceDownloadDir(workspaceId: string): Promise<void> {
  const configs = readConfigs();
  const autoOpen = configs[workspaceId]?.autoOpen === true;
  delete configs[workspaceId];
  writeConfigs(configs);
  try {
    await clearDirHandle(workspaceDirHandleKey(workspaceId));
  } catch {
    /* ignore */
  }
  if (autoOpen && workspaceId) {
    // 保留「自动打开文件夹」偏好，但目录回到默认
    const next = readConfigs();
    next[workspaceId] = { mode: 'native', dir: '', autoOpen: true, updatedAt: Date.now() };
    writeConfigs(next);
  }
}

/** 设置某个工作台「保存后自动打开下载文件夹」 */
export function setWorkspaceDownloadAutoOpen(workspaceId: string, autoOpen: boolean): void {
  if (!workspaceId) return;
  const configs = readConfigs();
  const current = configs[workspaceId];
  configs[workspaceId] = {
    mode: current?.mode || 'native',
    dir: current?.dir || '',
    autoOpen,
    updatedAt: Date.now(),
  };
  writeConfigs(configs);
}

/** 在系统文件管理器中打开某个工作台的下载文件夹 */
export async function openWorkspaceDownloadDir(
  workspaceId: string,
  workspaceName?: string,
): Promise<boolean> {
  const meta = await getWorkspaceDownloadMeta(workspaceId, workspaceName);
  if (!meta.dir) return false;
  if (!isTauriRuntime()) return false;
  await invokeTauri('open_folder', { path: meta.dir });
  return true;
}

const resolveBlob = async (source: { blob?: Blob; url?: string }): Promise<Blob> => {
  if (source.blob) return source.blob;
  const url = source.url || '';
  if (!url) throw new Error('没有可保存的内容');
  if (/^data:/i.test(url)) return dataUrlToBlob(url);
  // blob: / asset: 由 WebView 自身解析；http(s) 在 Tauri 端经 plugin-http 绕过 CORS
  const useBrowserFetch = /^(blob:|asset:)/i.test(url) || url.startsWith('http://asset.localhost');
  const response = useBrowserFetch ? await globalThis.fetch(url) : await appFetch(url);
  if (!response.ok) throw new Error(`下载失败：HTTP ${response.status}`);
  const blob = await response.blob();
  if (!blob.size) throw new Error('下载内容为空');
  return blob;
};

/**
 * 把内容保存到指定工作台的下载目录。
 * 每个工作台各自读取自己的配置，互不影响。
 */
export async function saveToWorkspace(
  workspaceId: string,
  workspaceName: string | undefined,
  fileName: string,
  source: { blob?: Blob; url?: string },
): Promise<WorkspaceSaveResult> {
  if (!workspaceId) throw new Error('工作台信息缺失');

  const safeName = sanitizeDownloadFileName(fileName);
  const config = readConfigs()[workspaceId];
  const blob = await resolveBlob(source);

  if (isTauriRuntime()) {
    const configuredDir = config?.mode === 'native' ? config.dir : '';
    const dir = configuredDir || await getDefaultWorkspaceDownloadDir(workspaceName, workspaceId);
    if (!dir) throw new Error('没有可用的下载目录，请先在工作台下载设置中选择文件夹');
    try {
      const data = await blobToBase64DataUrl(blob);
      const path = await invokeTauri<string>('save_download_file', {
        dir,
        fileName: safeName,
        data,
      });
      if (config?.autoOpen) {
        invokeTauri('open_folder', { path: dir }).catch(() => {});
      }
      return { via: 'native', path, fileName: safeName };
    } catch (error) {
      console.warn('[downloadCenter] 原生保存失败，回退浏览器下载', error);
    }
  }

  if (config?.mode === 'handle') {
    try {
      const handle = await getDirHandle(workspaceDirHandleKey(workspaceId));
      if (handle && await verifyPermission(handle)) {
        const path = await writeBlobToDirectory(handle, blob, safeName);
        return { via: 'handle', path, fileName: safeName };
      }
    } catch (error) {
      console.warn('[downloadCenter] 文件夹句柄写入失败，回退浏览器下载', error);
    }
  }

  triggerBrowserDownload(blob, safeName);
  return { via: 'browser', fileName: safeName };
}

/** 保存图片到工作台目录：统一转成真正的 PNG 再落盘 */
export async function saveImageToWorkspace(
  workspaceId: string,
  workspaceName: string | undefined,
  imageSource: string,
  fileName: string,
): Promise<WorkspaceSaveResult> {
  const rawBlob = await imageSourceToBlob(imageSource);
  const pngBlob = await blobToPngBlob(rawBlob);
  const safeBase = sanitizeFileName(fileName || 'image');
  const name = /\.png$/i.test(safeBase) ? safeBase : `${safeBase}.png`;
  return saveToWorkspace(workspaceId, workspaceName, name, { blob: pngBlob });
}

/**
 * 与工作台无关的下载（例如 AI 角色页的「下载图片」）。
 * 桌面端保存到 `下载\源极AI漫剧`，浏览器端走默认下载。
 */
export async function saveBlobToDefaultDownloads(
  blob: Blob,
  fileName: string,
): Promise<string> {
  const safeName = sanitizeDownloadFileName(fileName);
  if (isTauriRuntime()) {
    try {
      const data = await blobToBase64DataUrl(blob);
      return await invokeTauri<string>('save_download_file', {
        dir: null,
        fileName: safeName,
        data,
      });
    } catch (error) {
      console.warn('[downloadCenter] 默认目录保存失败，回退浏览器下载', error);
    }
  }
  triggerBrowserDownload(blob, safeName);
  return safeName;
}

/** 保存提示语：优先展示真实路径 */
export const describeSaveResult = (result: WorkspaceSaveResult): string => (
  result.path ? `已保存到 ${result.path}` : '已保存到浏览器默认下载目录'
);
