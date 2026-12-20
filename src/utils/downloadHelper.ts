/**
 * 下载助手工具
 *
 * 只负责「底层能力」：
 *  - IndexedDB 持久化文件夹句柄（按 key 隔离，工作台使用 workspace:<id>）
 *  - 权限校验 / 写入文件
 *  - 浏览器默认下载回退
 *  - 旧版全局下载配置清理
 *
 * 业务层的下载目录选择、按工作台隔离等逻辑见 `src/services/downloadCenter.ts`。
 */

const DB_NAME = 'DownloadHelperDB';
const STORE_NAME = 'dirHandles';

/** 旧版「设置 → 全局下载位置」使用的句柄 key（仅用于清理迁移） */
export const LEGACY_GLOBAL_DIR_HANDLE_KEY = 'downloadDir';

/** 工作台句柄 key：每个工作台独立保存 */
export const workspaceDirHandleKey = (workspaceId: string): string =>
  `workspace:${workspaceId || 'default'}`;

const openDB = (): Promise<IDBDatabase> => {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
  });
};

/** 保存文件夹句柄到 IndexedDB（按 key 隔离） */
export const saveDirHandle = async (
  key: string,
  handle: FileSystemDirectoryHandle,
): Promise<void> => {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.put(handle, key);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();

    transaction.oncomplete = () => db.close();
  });
};

/** 从 IndexedDB 获取指定 key 的文件夹句柄 */
export const getDirHandle = async (
  key: string,
): Promise<FileSystemDirectoryHandle | null> => {
  try {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, 'readonly');
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(key);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || null);

      transaction.oncomplete = () => db.close();
    });
  } catch {
    return null;
  }
};

/** 清除指定 key 的文件夹句柄 */
export const clearDirHandle = async (key: string): Promise<void> => {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, 'readwrite');
    const store = transaction.objectStore(STORE_NAME);
    const request = store.delete(key);

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();

    transaction.oncomplete = () => db.close();
  });
};

/** 验证并请求文件夹读写权限 */
export const verifyPermission = async (
  handle: FileSystemDirectoryHandle,
): Promise<boolean> => {
  try {
    // @ts-ignore - queryPermission / requestPermission 是较新的 API
    const options = { mode: 'readwrite' };

    // @ts-ignore
    if ((await handle.queryPermission(options)) === 'granted') {
      return true;
    }

    // @ts-ignore
    if ((await handle.requestPermission(options)) === 'granted') {
      return true;
    }

    return false;
  } catch {
    return false;
  }
};

/** 在文件夹句柄里找一个不重名的文件名（与桌面端序号规则保持一致） */
const findAvailableFileName = async (
  handle: FileSystemDirectoryHandle,
  fileName: string,
): Promise<string> => {
  const exists = async (name: string): Promise<boolean> => {
    try {
      await handle.getFileHandle(name);
      return true;
    } catch (error: any) {
      if (error?.name === 'NotFoundError') return false;
      throw error;
    }
  };

  if (!(await exists(fileName))) return fileName;

  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  for (let index = 1; index < 1000; index += 1) {
    const next = `${base}(${index})${ext}`;
    if (!(await exists(next))) return next;
  }
  return `${base}_${Date.now()}${ext}`;
};

/** 通过文件夹句柄写入文件（同名自动编号，不覆盖），返回 `文件夹名/文件名` */
export const writeBlobToDirectory = async (
  handle: FileSystemDirectoryHandle,
  blob: Blob,
  fileName: string,
): Promise<string> => {
  const finalName = await findAvailableFileName(handle, fileName);
  const fileHandle = await handle.getFileHandle(finalName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
  return `${handle.name}/${finalName}`;
};

/** 浏览器默认下载（Blob URL，不复制文件内容） */
export const triggerBrowserDownload = (blob: Blob, fileName: string): void => {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 15000);
};

/** Blob → data URL（用于通过 Tauri IPC 落盘） */
export const blobToBase64DataUrl = (blob: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result === 'string' && result) resolve(result);
      else reject(new Error('读取下载内容失败'));
    };
    reader.onerror = () => reject(reader.error || new Error('读取下载内容失败'));
    reader.readAsDataURL(blob);
  });
};

/**
 * 清理旧版全局下载配置：
 *  - localStorage.download_path
 *  - IndexedDB 中旧版全局文件夹句柄
 *
 * 新版本每个工作台各自保存自己的下载位置，不再存在全局配置。
 */
export const clearLegacyGlobalDownloadSettings = async (): Promise<void> => {
  try {
    localStorage.removeItem('download_path');
  } catch {
    /* ignore */
  }
  try {
    await clearDirHandle(LEGACY_GLOBAL_DIR_HANDLE_KEY);
  } catch {
    /* ignore */
  }
};
