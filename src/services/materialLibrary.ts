/**
 * 素材库（工作台「素材」弹窗）
 *
 * 作用：把用户上传的图像持久化保存在本机，作为分镜提示词上方的参考素材。
 * 说明：这些图像只存在于本软件内部（本机 IndexedDB），不联网、不上传到任何服务器，
 *       除了「按顺序应用为参考素材」之外没有其它用途。
 *
 * 存储：独立数据库 zhexian-material-library / materials，
 *       容量受限或 IndexedDB 不可用时自动回落到 localStorage（仅小图能进得去）。
 */

import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/** 素材库中的一张图像 */
export interface MaterialImage {
  /** 素材ID */
  id: string;
  /** 原始文件名（仅用于展示） */
  name: string;
  /** 原图 data URL：应用到分镜时用它 */
  dataUrl: string;
  /** 缩略图 data URL：网格显示用，避免一次渲染几十张原图 */
  thumb: string;
  width: number;
  height: number;
  /** 原图字节数 */
  size: number;
  /** 上传时间戳（毫秒），用于排序 */
  createdAt: number;
}

/** 单个素材文件大小上限（24MB） */
export const MAX_MATERIAL_FILE_BYTES = 24 * 1024 * 1024;
/** 缩略图最长边 */
const THUMB_MAX_EDGE = 360;
/** 缩略图质量 */
const THUMB_QUALITY = 0.78;

const DB_NAME = 'zhexian-material-library';
const STORE_NAME = 'materials';
const DB_VERSION = 1;
const FALLBACK_STORAGE_KEY = 'ws_material_library_v1';

interface MaterialDB extends DBSchema {
  materials: { key: string; value: MaterialImage; indexes: { 'by-created': number } };
}

let dbPromise: Promise<IDBPDatabase<MaterialDB>> | null = null;

function getMaterialDB(): Promise<IDBPDatabase<MaterialDB>> {
  if (!dbPromise) {
    dbPromise = openDB<MaterialDB>(DB_NAME, DB_VERSION, {
      upgrade(database) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('by-created', 'createdAt');
      },
    });
  }
  return dbPromise;
}

// ============================================================
// localStorage 回落（IndexedDB 不可用 / 写入失败时）
// ============================================================

function readFallback(): MaterialImage[] {
  try {
    const raw = localStorage.getItem(FALLBACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item: unknown): item is MaterialImage => {
      if (!item || typeof item !== 'object') return false;
      const record = item as Partial<MaterialImage>;
      return typeof record.id === 'string' && typeof record.dataUrl === 'string';
    });
  } catch {
    return [];
  }
}

function writeFallback(list: MaterialImage[]): void {
  try {
    localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(list));
  } catch {
    /* 配额不足时静默失败，调用方会提示保存失败 */
  }
}

// ============================================================
// 图像处理
// ============================================================

function createMaterialId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `mat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取失败'));
    reader.readAsDataURL(file);
  });
}

/**
 * 解码图像 → 生成缩略图 + 记录原始尺寸。
 * PNG 保留透明通道（用 PNG 编码），其余走 JPEG 压缩。
 */
async function buildThumb(file: File): Promise<{ thumb: string; width: number; height: number }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = objectUrl;
    });
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    if (!width || !height) throw new Error('图片尺寸异常');

    const scale = Math.min(1, THUMB_MAX_EDGE / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { thumb: '', width, height };
    ctx.drawImage(image, 0, 0, targetWidth, targetHeight);

    const isPng = file.type === 'image/png' || /\.png$/i.test(file.name);
    const thumb = isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', THUMB_QUALITY);
    return { thumb, width, height };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

// ============================================================
// 读写接口
// ============================================================

/** 读取素材库（按上传时间从早到晚排列，即卡片从左往右的顺序） */
export async function listMaterials(): Promise<MaterialImage[]> {
  let list: MaterialImage[];
  try {
    const db = await getMaterialDB();
    list = await db.getAllFromIndex(STORE_NAME, 'by-created');
  } catch (error) {
    console.warn('[materialLibrary] IndexedDB 读取失败，改用本地回落存储:', error);
    list = readFallback();
  }
  return [...list].sort((a, b) => a.createdAt - b.createdAt);
}

async function putMaterial(item: MaterialImage): Promise<void> {
  try {
    const db = await getMaterialDB();
    await db.put(STORE_NAME, item);
  } catch (error) {
    console.warn('[materialLibrary] IndexedDB 写入失败，改用本地回落存储:', error);
    writeFallback([...readFallback(), item]);
  }
}

export interface AddMaterialsResult {
  /** 成功入库的素材（按选择顺序） */
  items: MaterialImage[];
  /** 失败的素材与原因 */
  failed: { name: string; reason: string }[];
}

/** 把用户选择的文件批量写入素材库（持久化） */
export async function addMaterialsFromFiles(files: File[]): Promise<AddMaterialsResult> {
  const items: MaterialImage[] = [];
  const failed: { name: string; reason: string }[] = [];
  const baseTime = Date.now();

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    const displayName = file.name || `素材-${index + 1}`;
    if (!file.type.startsWith('image/')) {
      failed.push({ name: displayName, reason: '不是图像文件' });
      continue;
    }
    if (file.size > MAX_MATERIAL_FILE_BYTES) {
      failed.push({ name: displayName, reason: `超过 ${Math.round(MAX_MATERIAL_FILE_BYTES / 1024 / 1024)}MB` });
      continue;
    }
    try {
      const [dataUrl, meta] = await Promise.all([fileToDataUrl(file), buildThumb(file)]);
      if (!dataUrl.startsWith('data:')) throw new Error('读取失败');
      const item: MaterialImage = {
        id: createMaterialId(),
        name: displayName,
        dataUrl,
        thumb: meta.thumb || dataUrl,
        width: meta.width,
        height: meta.height,
        size: file.size,
        // 同一批文件用递增时间戳，保证「批量上传」时顺序稳定
        createdAt: baseTime + index,
      };
      await putMaterial(item);
      items.push(item);
    } catch (error) {
      failed.push({ name: displayName, reason: error instanceof Error ? error.message : '处理失败' });
    }
  }

  return { items, failed };
}

/** 从素材库删除一张图像 */
export async function deleteMaterial(id: string): Promise<void> {
  try {
    const db = await getMaterialDB();
    await db.delete(STORE_NAME, id);
    // 回落存储里可能也残留过同一条（例如上一次写入失败），顺手清掉
    if (readFallback().some(item => item.id === id)) {
      writeFallback(readFallback().filter(item => item.id !== id));
    }
  } catch (error) {
    console.warn('[materialLibrary] IndexedDB 删除失败，改用本地回落存储:', error);
    writeFallback(readFallback().filter(item => item.id !== id));
  }
}

/** 清空素材库 */
export async function clearMaterials(): Promise<void> {
  try {
    const db = await getMaterialDB();
    await db.clear(STORE_NAME);
  } catch (error) {
    console.warn('[materialLibrary] IndexedDB 清空失败，改用本地回落存储:', error);
  }
  writeFallback([]);
}
