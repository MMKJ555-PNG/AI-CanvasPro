/**
 * 模型能力识别与自动校准（Model Capability）
 * ------------------------------------------------------------
 * 目标：不再让用户手动「图像参数匹配 / 文本推理强度」来试错，
 *      而是在拉取模型时，根据模型 ID 直接推导出它「准确」的能力参数：
 *        · 文本模型：是否支持思考、走哪种推理协议、默认强度、输出上限
 *        · 图像模型：模型族、请求协议链、是否支持图生图、图生图方式、
 *                   是否支持 1K/2K/4K、推荐比例与画质
 *
 * 能力只由模型 ID 决定（幂等），因此按模型 ID 缓存即可，
 * 生成时优先读缓存，缺失时即时推导并回填，保证老数据也能自动生效。
 */
import {
  detectImageFamily,
  modelSupportsImageSize,
  type ImageProtocol,
} from './imageModelProfiles';
import {
  detectTextModelCapability,
  type TextModelCapability,
} from './textModelProfiles';
import type { I2IMode } from './imageI2ISettings';
import type { ModelCategory } from '../types';

export type ImageSizeTier = '1K' | '2K' | '4K';

export interface ImageModelCapability {
  /** 模型族 id */
  family: string;
  /** 请求协议链（按优先级） */
  protocols: ImageProtocol[];
  /** 是否支持带参考图生成（图生图） */
  supportsImageToImage: boolean;
  /** 自动推荐 / 默认使用的图生图方式（auto 时按协议自动选择） */
  defaultI2IMode: I2IMode;
  /** 是否支持 1K/2K/4K 画质档位 */
  supportsImageSize: boolean;
  /** 可用画质档位 */
  sizeTiers: ImageSizeTier[];
  /** 推荐默认比例 */
  defaultAspectRatio: string;
  /** 推荐默认画质 */
  defaultImageSize: ImageSizeTier;
  /** 可选范围比例（用于 UI 下拉收敛，保留常用全集） */
  aspectRatios: string[];
}

export type ModelCapability =
  | { kind: 'text'; text: TextModelCapability }
  | { kind: 'image'; image: ImageModelCapability }
  | { kind: 'none' };

/** 通用比例全集 */
const COMMON_RATIOS = ['1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '21:9'];

const isFanke = (id: string) => id.startsWith('ft-image') || id.includes('fanke');

/** 由模型 ID 推导图像能力（纯函数、幂等） */
export function detectImageCapability(modelId: string): ImageModelCapability {
  const id = (modelId || '').toLowerCase().trim();
  const family = detectImageFamily(modelId);
  const supportsImageSize = modelSupportsImageSize(modelId);

  // 图生图方式：按家族首选协议决定，运行时协议链仍会自动回退
  let defaultI2IMode: I2IMode = 'auto';
  if (family.protocols[0] === 'openai-chat-image') defaultI2IMode = 'chat';
  else if (family.protocols[0] === 'gemini-native') defaultI2IMode = 'inline';
  else if (family.protocols[0] === 'openai-images') defaultI2IMode = 'image-array';
  else if (family.protocols[0] === 'gpt-image-2-async') defaultI2IMode = 'image-array';
  else if (family.protocols[0] === 'fanke-image') defaultI2IMode = 'image-array';

  // 少数只做文生图的旧模型：明确不支持参考图，避免多传字段被拒
  const pureT2I = /(dall-e[-_ ]?2|stable-diffusion-v1|sd-v1)/.test(id);
  const supportsImageToImage = !pureT2I;

  // 画质档位：支持则给 1K/2K/4K，否则只保留默认 2K（生成时不会发送档位参数）
  const sizeTiers: ImageSizeTier[] = supportsImageSize ? ['1K', '2K', '4K'] : ['2K'];
  const defaultImageSize: ImageSizeTier = supportsImageSize ? '2K' : '2K';

  // 默认比例：横幅/竖幅模型给更合适的默认，其余 16:9
  let defaultAspectRatio = '16:9';
  if (/(portrait|headshot|avatar|id-photo)/.test(id)) defaultAspectRatio = '3:4';

  return {
    family: family.id,
    protocols: family.protocols,
    supportsImageToImage,
    defaultI2IMode,
    supportsImageSize,
    sizeTiers,
    defaultAspectRatio,
    defaultImageSize,
    aspectRatios: COMMON_RATIOS,
  };
}

/** 由模型 ID + 分类推导完整能力档案 */
export function detectModelCapability(modelId: string, category?: ModelCategory): ModelCapability {
  const cat = category || guessCategoryById(modelId);
  if (cat === 'image') return { kind: 'image', image: detectImageCapability(modelId) };
  if (cat === 'text' || cat === 'other') {
    return { kind: 'text', text: detectTextModelCapability(modelId) };
  }
  return { kind: 'none' };
}

/** 无分类时的简易兜底分类（与 types 关键词保持一致的方向） */
function guessCategoryById(modelId: string): ModelCategory {
  const id = (modelId || '').toLowerCase();
  if (/(dall-e|dalle|gpt-image|imagen|flux|stable-diffusion|sdxl|seedream|ideogram|recraft|midjourney|nano-banana|kolors|qwen-image|seededit|jimeng)/.test(id)) {
    return 'image';
  }
  if (/(veo|sora|kling|runway|hailuo|pika|luma|cogvideo|vidu|pixverse|seedance|wanx)/.test(id)) {
    return 'video';
  }
  if (/(whisper|tts|speech|audio|voice|music|bark|eleven)/.test(id)) return 'audio';
  if (/(embedding|rerank|moderation)/.test(id)) return 'other';
  return 'text';
}

/* ---------------- 按模型 ID 缓存能力档案 ---------------- */

const CACHE_PREFIX = 'model_capability::';

const safeGet = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const safeSet = (key: string, value: string): void => {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
};

/** 读取（缺失或版本不符时即时推导并回填） */
export function getModelCapability(modelId: string, category?: ModelCategory): ModelCapability {
  if (!modelId) return { kind: 'none' };
  const key = CACHE_PREFIX + modelId;
  const raw = safeGet(key);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { v?: number; cap?: ModelCapability };
      if (parsed && parsed.v === 2 && parsed.cap) return parsed.cap;
    } catch { /* fall through */ }
  }
  const cap = detectModelCapability(modelId, category);
  safeSet(key, JSON.stringify({ v: 2, cap }));
  return cap;
}

/** 拉取模型时写入能力档案（批量） */
export function cacheModelCapabilities(models: Array<{ id: string; category?: ModelCategory }>): void {
  models.forEach((m) => {
    if (!m.id) return;
    const cap = detectModelCapability(m.id, m.category);
    safeSet(CACHE_PREFIX + m.id, JSON.stringify({ v: 2, cap }));
  });
}

/** 取图像能力（非图像模型返回 null） */
export function getImageCapability(modelId: string): ImageModelCapability | null {
  const cap = getModelCapability(modelId, 'image');
  return cap.kind === 'image' ? cap.image : null;
}

/** 取文本能力（非文本模型返回默认不支持） */
export function getTextCapability(modelId: string): TextModelCapability {
  const cap = getModelCapability(modelId, 'text');
  return cap.kind === 'text' ? cap.text : detectTextModelCapability(modelId);
}
