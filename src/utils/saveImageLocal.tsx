/**
 * 图片「保存到本地」
 * ------------------------------------------------------------------
 * 交互：点下载 → 弹系统「另存为」对话框，用户自己选保存位置（不在软件里弹自制弹窗）。
 *  - 桌面端：Rust save_file_with_dialog（rfd 原生对话框）+ 直接写文件
 *  - 浏览器预览：只能走浏览器下载
 *  - 用户取消：静默返回
 */
import { appMessage as message } from './antdApp';
import { blobToBase64DataUrl, triggerBrowserDownload } from './downloadHelper';
import { blobToPngBlob, detectImageKind, imageSourceToBlob, sanitizeFileName } from './imageUtils';
import { invokeTauri, isTauriRuntime } from './tauriRuntime';

export interface SaveImageResult {
  /** saved=已保存；canceled=用户取消；browser=浏览器下载 */
  status: 'saved' | 'canceled' | 'browser';
  /** 完整文件路径（桌面端） */
  path: string;
  dir: string;
  fileName: string;
}

const parentDir = (fullPath: string): string => {
  const idx = Math.max(fullPath.lastIndexOf('\\'), fullPath.lastIndexOf('/'));
  return idx > 0 ? fullPath.slice(0, idx) : fullPath;
};

const normalizeName = (fileName: string, ext: string): string => {
  const safe = sanitizeFileName(fileName || 'image');
  const base = safe.replace(/\.(png|jpe?g|webp|gif|bmp)$/i, '');
  return `${base || 'image'}.${ext}`;
};

/**
 * 保存图片：桌面端弹系统「另存为」对话框，由用户选择保存位置。
 * 关键：保存前会校验文件头，确保写出去的是真图片（不是 HTML/JSON 错误页）。
 * @param startDir 可选：对话框默认打开的目录
 */
export async function saveImageToLocal(
  source: string | Blob,
  fileName: string,
  startDir?: string,
): Promise<SaveImageResult> {
  if (!source) throw new Error('没有可保存的图片');
  const rawBlob = typeof source === 'string' ? await imageSourceToBlob(source) : source;
  if (!rawBlob || !rawBlob.size) throw new Error('图片内容是空的，无法保存');

  // ① 先按文件头确认拿到的确实是图片
  const rawKind = await detectImageKind(rawBlob);
  if (!rawKind) {
    const head = await rawBlob.slice(0, 120).text().catch(() => '');
    throw new Error(
      '拿到的不是图片数据（可能是链接过期、被防盗链拦截或返回了错误页）'
      + (head ? `：${head.replace(/\s+/g, ' ').slice(0, 80)}` : ''),
    );
  }

  // ② 统一转 PNG；转不了就按真实格式保存（扩展名跟随真实类型）
  let blob = rawBlob;
  let ext = rawKind;
  try {
    const png = await blobToPngBlob(rawBlob);
    if (await detectImageKind(png) === 'png') {
      blob = png;
      ext = 'png';
    }
  } catch {
    // 保留原图
  }
  const name = normalizeName(fileName, ext);

  if (isTauriRuntime()) {
    const data = await blobToBase64DataUrl(blob);
    const path = await invokeTauri<string | null>('save_file_with_dialog', {
      fileName: name,
      data,
      startDir: startDir && startDir.trim() ? startDir.trim() : null,
    });
    if (!path) return { status: 'canceled', path: '', dir: '', fileName: name };
    return { status: 'saved', path, dir: parentDir(path), fileName: name };
  }

  triggerBrowserDownload(blob, name);
  return { status: 'browser', path: '', dir: '', fileName: name };
}

/** 保存后只给一条轻提示（不弹自制窗口） */
export function notifySaveResult(result: SaveImageResult, autoOpen = false): void {
  if (result.status === 'saved') {
    message.success(`已保存到 ${result.path}`);
    if (autoOpen && result.dir) {
      void invokeTauri('open_folder', { path: result.dir }).catch(() => undefined);
    }
    return;
  }
  if (result.status === 'browser') {
    message.success('已开始浏览器下载，请到浏览器下载目录查看');
    return;
  }
  // canceled：静默
}
