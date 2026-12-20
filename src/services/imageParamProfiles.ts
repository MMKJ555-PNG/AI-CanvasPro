/**
 * 图像生成参数档案（按 平台 + 模型 保存）
 *
 * 作用：设置页「图像参数匹配」测试成功后，可一键「应用到生成」，
 *      把确认过的 协议 / 比例 / 画质 精确写入工作台与 AI 角色的图像生成参数，
 *      并在没有任何显式参数时作为全局默认值兜底。
 */
import type { ImageProtocol } from './imageModelProfiles';
import { getImageCapability } from './modelCapabilities';

export interface ImageModelParamProfile {
  providerId?: string;
  model: string;
  /** 比例，如 16:9 */
  aspectRatio: string;
  /** 画质档位：1K / 2K / 4K */
  imageSize: string;
  /** 质量等级：auto / low / medium / high（可选） */
  quality?: string;
  /** 请求协议（auto = 自动匹配） */
  protocol?: ImageProtocol | 'auto';
  updatedAt: number;
}

const PROFILE_PREFIX = 'image_param_profile::';
/** 当前生效的全局图像参数（用于没有显式指定模型的生成入口） */
export const ACTIVE_IMAGE_PARAMS_KEY = 'image_param_active';
/** 参数应用事件：已打开的工作台 / AI角色 页面即时同步 */
export const IMAGE_PARAMS_APPLIED_EVENT = 'dsh:image-params-applied';

const safeGet = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const safeSet = (key: string, value: string) => {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
};

const profileKey = (providerId: string | undefined, model: string) =>
  PROFILE_PREFIX + (providerId || 'default') + '::' + model;

export function getModelParamProfile(providerId: string | undefined, model: string): ImageModelParamProfile | null {
  const raw = safeGet(profileKey(providerId, model));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ImageModelParamProfile;
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveModelParamProfile(profile: ImageModelParamProfile): void {
  safeSet(profileKey(profile.providerId, profile.model), JSON.stringify(profile));
}

export function getActiveImageParams(): ImageModelParamProfile | null {
  const raw = safeGet(ACTIVE_IMAGE_PARAMS_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ImageModelParamProfile;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** 工作台「图片比例」下拉的取值（16:9 → 16:9 宽屏） */
const WORKSPACE_RATIOS = ['1:1 方形', '3:2 标准', '4:3 经典', '16:9 宽屏', '9:16 竖屏', '2:3 肖像', '3:4', '21:9 超宽'];
export function toWorkspaceRatio(aspectRatio?: string): string {
  const ratio = String(aspectRatio || '16:9').trim();
  const hit = WORKSPACE_RATIOS.find(o => o === ratio || o.startsWith(ratio + ' '));
  return hit || ratio;
}

/** AI 角色页「图片比例」下拉的取值（与工作台一致的 8 种） */
export const CHARACTER_RATIO_VALUES = ['16:9', '9:16', '4:3', '3:4', '1:1', '3:2', '2:3', '21:9'];
export function toCharacterRatio(aspectRatio?: string): string {
  const ratio = String(aspectRatio || '16:9').trim();
  return CHARACTER_RATIO_VALUES.includes(ratio) ? ratio : '16:9';
}

const normalizeRatioValue = (value?: string): string =>
  String(value || '').split(' ')[0].trim() || '16:9';

const normalizeImageSizeValue = (value?: string): string => {
  const raw = String(value || '').toUpperCase();
  if (raw.includes('4K')) return '4K';
  if (raw.includes('1K')) return '1K';
  if (raw.includes('2K')) return '2K';
  return '2K';
};

/**
 * 解析一次生成真正使用的图像参数：
 * 显式传入 > 该平台+模型已保存档案 > 全局生效档案 > 模型能力识别默认值 > 原默认值
 */
export function resolveEffectiveImageParams(input: {
  providerId?: string;
  model?: string;
  aspectRatio?: string;
  imageSize?: string;
  quality?: string;
}): { aspectRatio: string; imageSize: string; quality?: string; source: 'explicit' | 'profile' | 'active' | 'capability' | 'default' } {
  const profile = input.model ? getModelParamProfile(input.providerId, input.model) : null;
  const active = getActiveImageParams();
  const fallback = profile || active;

  const hasExplicitRatio = !!input.aspectRatio;
  const hasExplicitSize = !!input.imageSize;
  if (hasExplicitRatio && hasExplicitSize) {
    return {
      aspectRatio: normalizeRatioValue(input.aspectRatio),
      imageSize: normalizeImageSizeValue(input.imageSize),
      quality: input.quality,
      source: 'explicit',
    };
  }

  // 没有档案时，用模型能力识别出的默认值兜底（无需用户手动「参数匹配」）
  let capRatio: string | undefined;
  let capSize: string | undefined;
  let capQuality: string | undefined;
  if (!fallback && input.model) {
    try {
      const cap = getImageCapability(input.model);
      if (cap) {
        capRatio = cap.defaultAspectRatio;
        capSize = cap.defaultImageSize;
      }
    } catch { /* ignore */ }
  }

  const finalFallback = fallback
    ? { aspectRatio: fallback.aspectRatio, imageSize: fallback.imageSize, quality: fallback.quality }
    : capRatio
      ? { aspectRatio: capRatio, imageSize: capSize, quality: capQuality }
      : null;

  return {
    aspectRatio: normalizeRatioValue(hasExplicitRatio ? input.aspectRatio : finalFallback?.aspectRatio),
    imageSize: normalizeImageSizeValue(hasExplicitSize ? input.imageSize : finalFallback?.imageSize),
    quality: input.quality || finalFallback?.quality,
    source: hasExplicitRatio || hasExplicitSize
      ? 'explicit'
      : profile ? 'profile' : active ? 'active' : capRatio ? 'capability' : 'default',
  };
}

export interface ApplyImageParamsResult {
  workspace: boolean;
  aiCharacter: boolean;
}

/**
 * 把参数写到所有「需要生成图像」的地方：
 * 1) 工作台右侧画面参数（比例 / 画质）并切换为对应图像模型
 * 2) AI 角色页（比例 / 画质 / 模型）
 * 3) 全局生效参数（供其它未显式传参的生成入口兜底）
 * 4) 广播事件，已打开的页面即时同步
 */
export function applyImageParamsToApp(profile: ImageModelParamProfile): ApplyImageParamsResult {
  const result: ApplyImageParamsResult = { workspace: false, aiCharacter: false };
  const ratio = normalizeRatioValue(profile.aspectRatio);
  const size = normalizeImageSizeValue(profile.imageSize);
  const quality = profile.quality;

  // 1) 工作台持久化状态
  try {
    const raw = safeGet('workspace_right_panel_state');
    let envelope: any = null;
    if (raw) {
      try { envelope = JSON.parse(raw); } catch { envelope = null; }
    }
    if (!envelope || typeof envelope !== 'object') {
      envelope = { version: 2, updatedAt: Date.now(), data: {} };
    }
    if (!envelope.data || typeof envelope.data !== 'object') envelope.data = {};
    envelope.data.imageRatio = toWorkspaceRatio(ratio);
    envelope.data.imageQuality = size;
    if (quality) envelope.data.imageQualityLevel = quality;
    if (profile.providerId) envelope.data.selPlatformId = profile.providerId;
    envelope.data.selImageModel = profile.model;
    if (profile.providerId) {
      const selections = envelope.data.platformSelections && typeof envelope.data.platformSelections === 'object'
        ? envelope.data.platformSelections
        : {};
      selections[profile.providerId] = { ...(selections[profile.providerId] || {}), imageModel: profile.model };
      envelope.data.platformSelections = selections;
    }
    envelope.updatedAt = Date.now();
    safeSet('workspace_right_panel_state', JSON.stringify(envelope));
    result.workspace = true;
  } catch {
    result.workspace = false;
  }

  // 2) AI 角色页
  try {
    safeSet('ai_character_aspect_ratio', toCharacterRatio(ratio));
    safeSet('ai_character_image_size', size);
    if (quality) safeSet('ai_character_image_quality', quality);
    if (profile.providerId) {
      safeSet('ac_platform', profile.providerId);
      // AI 角色页按平台记忆模型（ac_img_<平台ID>），同步写入避免被恢复逻辑清空
      safeSet('ac_img_' + profile.providerId, profile.model);
      safeSet('ac_prev_platform', profile.providerId);
    }
    safeSet('ac_image_model', profile.model);
    result.aiCharacter = true;
  } catch {
    result.aiCharacter = false;
  }

  // 3) 全局生效参数
  safeSet(ACTIVE_IMAGE_PARAMS_KEY, JSON.stringify(profile));

  // 4) 通知已打开的页面
  try {
    window.dispatchEvent(new CustomEvent(IMAGE_PARAMS_APPLIED_EVENT, { detail: profile }));
  } catch { /* 忽略事件派发异常 */ }

  return result;
}
