/**
 * 图片工具函数集合
 * 包含预加载、压缩、转换、缩略图等功能
 */
// 在 Tauri 桌面端使用 plugin-http（绕过 WebView CORS）；浏览器端回退到全局 fetch
import { fetch } from './httpClient';

// 缩略图缓存（key: 原图src的前64字符hash, value: 缩略图dataURL）
const thumbnailCache = new Map<string, string>();
const THUMBNAIL_CACHE_MAX = 100;

// 特性检测：是否可用 createImageBitmap + OffscreenCanvas 异步管线
const supportsBitmapPipeline =
  typeof createImageBitmap === 'function' &&
  typeof OffscreenCanvas === 'function';

function cacheThumbnail(cacheKey: string, thumb: string): void {
  if (thumbnailCache.size >= THUMBNAIL_CACHE_MAX) {
    const firstKey = thumbnailCache.keys().next().value;
    if (firstKey !== undefined) thumbnailCache.delete(firstKey);
  }
  thumbnailCache.set(cacheKey, thumb);
}

function blobToDataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

/**
 * 异步缩略图管线：createImageBitmap 负责“离主线程解码”，
 * OffscreenCanvas.convertToBlob 是异步编码（替代同步阻塞的 toDataURL）。
 * 相比旧实现，大幅减少主线程卡顿（尤其列表批量生成缩略图时）。
 */
async function createThumbnailBitmap(
  src: string,
  maxWidth: number,
  quality: number,
  cacheKey: string
): Promise<string> {
  // createImageBitmap 接受 Blob；data:/blob:/http(s) 均可通过 fetch 得到 Blob
  const res = await fetch(src);
  const srcBlob = await res.blob();
  const bitmap = await createImageBitmap(srcBlob);

  let w = bitmap.width;
  let h = bitmap.height;
  if (w > maxWidth) {
    h = Math.round(h * (maxWidth / w));
    w = maxWidth;
  }

  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    bitmap.close();
    return src;
  }
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();

  const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  const dataUrl = await blobToDataURL(outBlob);
  cacheThumbnail(cacheKey, dataUrl);
  return dataUrl;
}

/**
 * 旧版同步 canvas 管线：作为不支持 OffscreenCanvas/createImageBitmap 时的回退，
 * 以及异步管线失败（如跨域 fetch 被拦）时的兜底。
 */
function createThumbnailLegacy(
  src: string,
  maxWidth: number,
  quality: number,
  cacheKey: string
): Promise<string> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      let w = img.naturalWidth;
      let h = img.naturalHeight;
      if (w > maxWidth) {
        h = Math.round(h * (maxWidth / w));
        w = maxWidth;
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) { resolve(src); return; }
      ctx.drawImage(img, 0, 0, w, h);
      const thumb = canvas.toDataURL('image/jpeg', quality);
      cacheThumbnail(cacheKey, thumb);
      resolve(thumb);
    };
    img.onerror = () => resolve(src); // 失败时回退到原图
    img.src = src;
  });
}

/**
 * 为大图生成缩略图（用于卡片网格等场景，避免在DOM中放置完整Base64）
 * @param src 原始图片源（Base64 或 URL）
 * @param maxWidth 缩略图最大宽度，默认 300px
 * @param quality JPEG 压缩质量，默认 0.7
 * @returns Promise<string> 缩略图 Base64（通常 10-50 KB）
 */
export const createThumbnail = (
  src: string,
  maxWidth: number = 300,
  quality: number = 0.7
): Promise<string> => {
  // 生成缓存 key（取前64个字符 + 长度作为简易 hash）
  const cacheKey = `${src.substring(0, 64)}_${src.length}`;
  const cached = thumbnailCache.get(cacheKey);
  if (cached) return Promise.resolve(cached);

  // 优先异步管线；失败则回退到旧同步实现，保证健壮性
  if (supportsBitmapPipeline) {
    return createThumbnailBitmap(src, maxWidth, quality, cacheKey)
      .catch(() => createThumbnailLegacy(src, maxWidth, quality, cacheKey));
  }
  return createThumbnailLegacy(src, maxWidth, quality, cacheKey);
};

/**
 * 预加载单张图片（带进度回调）
 * 使用 httpClient.fetch：Tauri 桌面端经由 Rust 原生 HTTP 栈，绕过 WebView CORS 限制。
 * @param url 图片URL
 * @param onProgress 可选的进度回调
 * @returns Promise<string> 返回原始URL（图片已缓存到浏览器）
 */
export const preloadImage = (url: string, onProgress?: (progress: number) => void): Promise<string> => {
  return new Promise(async (resolve, reject) => {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        reject(new Error(`Failed to preload image: ${response.status}`));
        return;
      }

      let blob: Blob;
      const contentLength = response.headers.get('Content-Length');
      const total = contentLength ? parseInt(contentLength, 10) : 0;

      // 有 Content-Length 且 body 可流式读取时，逐块读取并上报进度
      if (total > 0 && response.body && onProgress) {
        const reader = response.body.getReader();
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value as Uint8Array<ArrayBuffer>);
            loaded += value.length;
            onProgress(Math.min(Math.round((loaded / total) * 100), 99));
          }
        }
        blob = new Blob(chunks);
      } else {
        // 无法流式读取时直接获取 blob（Tauri plugin-http 会缓冲完整响应）
        blob = await response.blob();
      }

      // 验证图片可以正常解码
      const blobUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(blobUrl);
        if (onProgress) onProgress(100);
        resolve(url);
      };
      img.onerror = () => {
        URL.revokeObjectURL(blobUrl);
        reject(new Error(`Failed to decode image: ${url}`));
      };
      img.src = blobUrl;
    } catch (error) {
      reject(error instanceof Error ? error : new Error(`Network error loading image: ${url}`));
    }
  });
};

/**
 * 预加载多张图片
 * @param urls 图片URL数组
 * @returns Promise<string[]> 返回原始URL数组
 */
export const preloadImages = (urls: string[]): Promise<string[]> => {
  return Promise.all(urls.map(url => preloadImage(url)));
};

/**
 * 压缩图片
 * @param imageData 图片数据（Base64或Blob）
 * @param maxSize 最大尺寸（宽或高的最大值）
 * @param quality 压缩质量 0-1
 * @returns Promise<string> 压缩后的Base64
 */
export const compressImage = (
  imageData: string | Blob,
  maxSize: number = 1024,
  quality: number = 0.8
): Promise<string> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    
    img.onload = () => {
      let { width, height } = img;

      // 清理 Blob 创建的 Object URL
      if (typeof imageData !== 'string') {
        URL.revokeObjectURL(img.src);
      }

      // 计算缩放比例
      if (width > maxSize || height > maxSize) {
        const ratio = Math.min(maxSize / width, maxSize / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }

      // 使用 Canvas 压缩
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Failed to get canvas context'));
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);

      // 转为 Base64
      const compressedBase64 = canvas.toDataURL('image/jpeg', quality);
      resolve(compressedBase64);
    };

    img.onerror = () => {
      // 清理 Blob 创建的 Object URL
      if (typeof imageData !== 'string') {
        URL.revokeObjectURL(img.src);
      }
      reject(new Error('Failed to load image for compression'));
    };
    
    // 设置图片源
    if (typeof imageData === 'string') {
      img.src = imageData;
    } else {
      img.src = URL.createObjectURL(imageData);
    }
  });
};

/**
 * Blob 转 Base64（优化版）
 * @param blob Blob对象
 * @returns Promise<string> Base64字符串
 */
export const blobToBase64 = (blob: Blob): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
};

/**
 * 批量并行处理 Blob 转 Base64
 * @param blobs Blob数组
 * @returns Promise<string[]> Base64字符串数组
 */
export const blobsToBase64Parallel = (blobs: Blob[]): Promise<string[]> => {
  return Promise.all(blobs.map(blobToBase64));
};

/**
 * 判断字符串是否为URL（而非Base64）
 * @param str 字符串
 * @returns boolean
 */
export const isUrl = (str: string): boolean => {
  return str.startsWith('http://') || str.startsWith('https://');
};

/**
 * 判断字符串是否为Base64
 * @param str 字符串
 * @returns boolean
 */
export const isBase64 = (str: string): boolean => {
  return str.startsWith('data:');
};

/**
 * 处理参考图：如果是URL则直接返回，如果是大的Base64则压缩
 * @param imageData 图片数据
 * @param maxSize 最大尺寸
 * @returns Promise<string> 处理后的图片数据
 */
export const processReferenceImage = async (
  imageData: string,
  maxSize: number = 1024
): Promise<string> => {
  // 如果是URL，直接返回（API可能支持直接使用URL）
  if (isUrl(imageData)) {
    return imageData;
  }
  
  // 如果是Base64，检查是否需要压缩
  if (isBase64(imageData)) {
    // 估算Base64大小（去掉头部后的长度 * 0.75 约等于字节数）
    const base64Data = imageData.split(',')[1] || '';
    const estimatedSize = base64Data.length * 0.75;
    
    // 如果大于500KB，进行压缩
    if (estimatedSize > 500 * 1024) {
      console.log('[imageUtils] 压缩大图片，原始大小约:', Math.round(estimatedSize / 1024), 'KB');
      return compressImage(imageData, maxSize, 0.8);
    }
  }
  
  return imageData;
};

/**
 * 将远程 URL 图片转换为 Base64 永久保存
 * 统一的图片持久化函数，确保所有图片来源都能永久保存
 * 自动压缩大图片以防止内存溢出
 * @param imageSource 图片来源（URL 或 Base64）
 * @param onProgress 可选的进度回调
 * @param maxSize 最大尺寸（宽或高），默认 1920px
 * @param quality 压缩质量 0-1，默认 0.85
 * @returns Promise<string> Base64 字符串
 */
export const convertToBase64ForStorage = async (
  imageSource: string,
  onProgress?: (progress: number) => void,
  maxSize: number = 1920,
  quality: number = 0.85
): Promise<string> => {
  // 如果已经是 Base64，检查大小并可能压缩
  if (isBase64(imageSource)) {
    const base64Data = imageSource.split(',')[1] || '';
    const estimatedSize = base64Data.length * 0.75;
    // 如果大于 500KB，进行压缩
    if (estimatedSize > 500 * 1024) {
      console.log('[imageUtils] Base64 图片过大，进行压缩...');
      return compressImage(imageSource, maxSize, quality);
    }
    console.log('[imageUtils] 图片已是 Base64 格式，大小合适');
    return imageSource;
  }
  
  // 如果是 blob: URL，需要先获取 Blob
  if (imageSource.startsWith('blob:')) {
    try {
      const response = await fetch(imageSource);
      const blob = await response.blob();
      const base64 = await blobToBase64(blob);
      // 压缩后返回
      console.log('[imageUtils] blob: URL 已转换，进行压缩...');
      return compressImage(base64, maxSize, quality);
    } catch (error) {
      console.error('[imageUtils] 转换 blob: URL 失败:', error);
      throw new Error('无法转换 blob: URL');
    }
  }
  
  // 如果是远程 URL，下载并转换
  // 使用 httpClient.fetch：Tauri 桌面端经由 Rust 原生 HTTP 栈，绕过 WebView CORS 限制。
  if (isUrl(imageSource)) {
    try {
      console.log('[imageUtils] 开始下载远程图片:', imageSource.substring(0, 50) + '...');

      const response = await fetch(imageSource);
      if (!response.ok) {
        throw new Error(`下载失败: ${response.status}`);
      }

      const contentLength = response.headers.get('Content-Length');
      const total = contentLength ? parseInt(contentLength, 10) : 0;
      let blob: Blob;

      if (total > 0 && response.body && onProgress) {
        const reader = response.body.getReader();
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let loaded = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value as Uint8Array<ArrayBuffer>);
            loaded += value.length;
            onProgress(Math.min(Math.round((loaded / total) * 100), 99));
          }
        }
        blob = new Blob(chunks);
      } else {
        blob = await response.blob();
      }

      if (onProgress) onProgress(100);

      const base64 = await blobToBase64(blob);
      // 压缩后返回
      console.log('[imageUtils] 远程图片已下载，进行压缩...');
      const compressed = await compressImage(base64, maxSize, quality);
      console.log('[imageUtils] 压缩完成，最终大小:', Math.round(compressed.length / 1024), 'KB');
      return compressed;
    } catch (error) {
      console.error('[imageUtils] 下载远程图片失败:', error);
      throw error;
    }
  }
  
  // 其他情况，原样返回
  return imageSource;
};

/**
 * 将任意图片来源（Base64 / blob: / http(s) URL）统一转换为 Blob。
 * Base64 通过 atob 直接解码，避免 Tauri plugin-http 无法处理 data: URL 的问题。
 * @param imageSource 图片来源
 * @returns Promise<Blob>
 */
export const imageSourceToBlob = async (imageSource: string): Promise<Blob> => {
  if (isBase64(imageSource)) {
    // Base64 转 Blob
    const parts = imageSource.split(',');
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mimeType = mimeMatch ? mimeMatch[1] : 'image/png';
    const byteString = atob(parts[1] || '');
    const arrayBuffer = new ArrayBuffer(byteString.length);
    const uint8Array = new Uint8Array(arrayBuffer);
    for (let i = 0; i < byteString.length; i++) {
      uint8Array[i] = byteString.charCodeAt(i);
    }
    return new Blob([uint8Array], { type: mimeType });
  }
  if (isUrl(imageSource) || imageSource.startsWith('blob:')) {
    // blob: / asset: 只能由 WebView 自身解析；http(s) 在 Tauri 端经 plugin-http 绕过 CORS
    const useBrowserFetch = imageSource.startsWith('blob:')
      || /^asset:/i.test(imageSource)
      || imageSource.startsWith('http://asset.localhost');
    const response = useBrowserFetch
      ? await globalThis.fetch(imageSource)
      : await fetch(imageSource);
    if (!response.ok) throw new Error(`下载失败: ${response.status}`);
    return response.blob();
  }
  throw new Error('不支持的图片格式');
};

/**
 * 将任意图片 Blob 重新编码为真正的 PNG Blob。
 * AI 接口常返回 JPEG/WebP，这里用 canvas 解码后以 image/png 导出，
 * 确保下载得到的是货真价实的 PNG（保留透明通道），而非仅改扩展名。
 * 解码或编码失败时回退为原始 Blob。
 * @param blob 原始图片 Blob
 * @returns Promise<Blob> PNG 格式 Blob
 */
/** 依据文件头判断真实图片类型（防止把 HTML/JSON 当成图片保存） */
export const detectImageKindFromBytes = (bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | 'bmp' | '' => {
  if (!bytes || bytes.length < 12) return '';
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
  // RIFF....WEBP
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46
    && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
  return '';
};

/** 读 Blob 头部判断是不是真图片；是则返回格式，否则返回空串 */
export const detectImageKind = async (blob: Blob): Promise<'png' | 'jpg' | 'gif' | 'webp' | 'bmp' | ''> => {
  try {
    const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    return detectImageKindFromBytes(head);
  } catch {
    return '';
  }
};

export const blobToPngBlob = async (blob: Blob): Promise<Blob> => {
  // 已经是 PNG 则无需转换（但仍要保证真的是图片，见 detectImageKind）
  if (blob.type === 'image/png' && await detectImageKind(blob)) return blob;
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('图片解码失败'));
      image.src = objectUrl;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return blob;
    ctx.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/png');
    });
    return pngBlob || blob;
  } catch (error) {
    console.warn('[imageUtils] PNG 转换失败，使用原始格式:', error);
    return blob;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};

/**
 * 清理文件名中 Windows/常见文件系统不允许的字符
 * @param name 原始文件名（不含扩展名）
 */
export const sanitizeFileName = (name: string): string => {
  const cleaned = (name || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').replace(/\s+/g, ' ').trim();
  return cleaned || 'image';
};

/**
 * 保存图片到本地文件
 * @param imageSource 图片来源（URL 或 Base64）
 * @param filename 文件名（不含扩展名）
 */
export const saveImageToLocalFile = async (
  imageSource: string,
  filename: string = 'image'
): Promise<void> => {
  try {
    // 统一走 saveImageToLocal：桌面端由 Rust 落盘，不再依赖 WebView 的 <a download>（会被静默吞掉）
    const { saveImageToLocal } = await import('./saveImageLocal');
    const result = await saveImageToLocal(imageSource, filename);
    console.log('[imageUtils] 图片已保存:', result.path || result.fileName);
    return;
  } catch (error) {
    console.error('[imageUtils] 保存图片失败', error);
    throw error;
  }
};
