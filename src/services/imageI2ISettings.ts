/**
 * 图生图（参考图）能力匹配
 * ------------------------------------------------------------------
 * 不同 API 平台对"带参考图生成"的协议要求不一样：
 *   · OpenAI Images 兼容 → /images/edits（multipart，image=文件）
 *   · 部分网关 → /images/generations（body.image = [dataURL,...]）
 *   · Chat 多模态 → /chat/completions（content 里塞 image_url）
 *   · Gemini 原生 → generateContent（inline_data）
 *   · 少数平台完全不支持参考图 → 关闭
 * 这里按「平台 + 模型」记住用户选的模式，生成时套用。
 */

export type I2IMode = 'auto' | 'edits' | 'image-array' | 'chat' | 'inline' | 'off';

export const I2I_MODE_LABELS: Record<I2IMode, string> = {
  auto: '自动（按模型族选择）',
  edits: 'OpenAI Edits（multipart 上传参考图）',
  'image-array': 'Images 数组（body.image = [dataURL]）',
  chat: 'Chat 多模态（image_url）',
  inline: 'Gemini inline_data',
  off: '不支持参考图（图生图关闭）',
};

const STORAGE_KEY = 'image_i2i_config_v1';

type ConfigMap = Record<string, I2IMode>;

const read = (): ConfigMap => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: ConfigMap = {};
    Object.entries(parsed as Record<string, unknown>).forEach(([key, value]) => {
      if (typeof value === 'string' && (value as I2IMode) in I2I_MODE_LABELS) out[key] = value as I2IMode;
    });
    return out;
  } catch {
    return {};
  }
};

const write = (map: ConfigMap): void => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
};

const modelKey = (providerId?: string, model?: string): string => `${providerId || ''}::${model || ''}`;
const providerKey = (providerId?: string): string => `${providerId || ''}::`;

/** 取某个「平台+模型」的图生图模式：模型级 > 平台级 > 全局 > auto */
export const getI2IMode = (providerId?: string, model?: string): I2IMode => {
  const map = read();
  return map[modelKey(providerId, model)]
    || map[providerKey(providerId)]
    || map['::']
    || 'auto';
};

export const setI2IMode = (providerId: string | undefined, model: string | undefined, mode: I2IMode): void => {
  const map = read();
  const key = modelKey(providerId, model);
  if (mode === 'auto') delete map[key];
  else map[key] = mode;
  write(map);
};

export const I2I_STORAGE_KEY = STORAGE_KEY;
