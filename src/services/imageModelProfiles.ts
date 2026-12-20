/**
 * 图像模型协议档案（Image Model Profile）
 *
 * 背景：不同平台/不同图像模型的请求协议、参数名、返回结构都不一样。
 * 这里把「模型 → 请求协议链」抽象成数据，生成时按链路依次尝试，
 * 成功即记住该平台+模型对应的协议，后续直接复用。
 */

export type ImageProtocol =
  | 'gpt-image-2-async'   // /images/generations（size=比例 + resolution），返回 task_id 后轮询
  | 'openai-images'       // /images/generations（size=像素，b64_json/url）
  | 'openai-chat-image'   // /chat/completions + modalities=["image","text"]
  | 'gemini-native'       // /v1beta/models/{model}:generateContent
  | 'fanke-image';        // /api/open/v1/image/generate（jobId 轮询 /image/status）

export interface ImageModelFamily {
  id: 'gpt-image' | 'gemini-image' | 'seedream' | 'flux' | 'generic';
  label: string;
  description: string;
  protocols: ImageProtocol[];
}

export interface ImageRequestContext {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  /** 形如 16:9 */
  aspectRatio: string;
  /** 形如 1K / 2K / 4K */
  imageSize?: string;
  /** auto / low / medium / high */
  quality?: string;
  /** 图生图协议偏好（来自设置 → 图像参数匹配） */
  i2iMode?: 'auto' | 'edits' | 'image-array' | 'chat' | 'inline' | 'off';
  /** data URL 数组 */
  referenceImages: string[];
}

export interface ImageRequestSpec {
  protocol: ImageProtocol;
  label: string;
  endpoint: string;
  /** 备用端点（例如 gemini 的 /v1beta 与 /v1 两种路径） */
  alternateEndpoints?: string[];
  headers: Record<string, string>;
  body: Record<string, unknown>;
  /** 异步任务轮询路径模板，含 {id} 占位；以 http 开头时按绝对地址使用 */
  pollPath?: string;
  /** 需要以 multipart/form-data 提交时使用（本地参考图） */
  multipart?: {
    fields: Record<string, string>;
    images: string[];
    imageField: string;
  };
}

/** 飞拓 / 公开模型站点的 base 归一化：统一到 .../api/open/v1 */
export function fankeApiBase(baseUrl: string): string {
  const base = (baseUrl || '').replace(/\/+$/, '');
  if (!base) return base;
  if (/\/api\/open\/v1$/i.test(base)) return base;
  if (/\/api\/open$/i.test(base)) return base + '/v1';
  if (/\/v1$/i.test(base)) return base.replace(/\/v1$/i, '/api/open/v1');
  return base + '/api/open/v1';
}

const IMAGE_PROTOCOL_LABELS: Record<ImageProtocol, string> = {
  'gpt-image-2-async': 'OpenAI Images（比例+分辨率，异步任务）',
  'openai-images': 'OpenAI Images（像素尺寸）',
  'openai-chat-image': 'Chat Completions 多模态出图',
  'gemini-native': 'Gemini 原生 generateContent',
  'fanke-image': '公开模型图片任务（/image/generate + jobId 轮询）',
};

const PROTOCOL_NOTES: Record<ImageProtocol, { endpoint: string; params: string; response: string }> = {
  'gpt-image-2-async': {
    endpoint: 'POST {base}/images/generations → GET {base}/tasks/{id}',
    params: 'size=比例（如 16:9）、resolution=1k/2k/4k、image_urls=参考图',
    response: 'data[0].task_id → result.images[0].url[0]',
  },
  'openai-images': {
    endpoint: 'POST {base}/images/generations',
    params: 'size=像素（如 2048x1152）、response_format=b64_json、image=参考图',
    response: 'data[0].b64_json / data[0].url',
  },
  'openai-chat-image': {
    endpoint: 'POST {base}/chat/completions',
    params: 'modalities=["image","text"]、messages 内 text + image_url 参考图、image_config.aspect_ratio',
    response: 'choices[0].message.images[0].image_url.url 或 content 内的 data:image',
  },
  'fanke-image': {
    endpoint: 'POST {base}/image/generate → GET {base}/image/status?jobId=',
    params: 'model、prompt、ratio、imageSize(1K/2K/4K)、imageUrls；本地图片走 multipart images',
    response: 'status=success + resultUrls[]；status=submitted 时按 jobId 轮询',
  },
  'gemini-native': {
    endpoint: 'POST {base}/v1beta/models/{model}:generateContent（兼容 /v1）',
    params: 'generationConfig.responseModalities、imageConfig.aspectRatio / imageSize、inline_data 参考图',
    response: 'candidates[0].content.parts[].inlineData.data',
  },
};

export const ALL_IMAGE_PROTOCOLS: ImageProtocol[] = [
  'gpt-image-2-async', 'openai-images', 'openai-chat-image', 'gemini-native', 'fanke-image',
];

export function getProtocolLabel(protocol: ImageProtocol): string {
  return IMAGE_PROTOCOL_LABELS[protocol] || protocol;
}

export function getProtocolNotes(protocol: ImageProtocol) {
  return PROTOCOL_NOTES[protocol];
}

/** 归一化比例：'16:9 宽屏' → '16:9' */
export function normalizeAspectRatio(input?: string): string {
  const raw = String(input || '').trim();
  const m = raw.match(/(\d{1,2})\s*[:：]\s*(\d{1,2})/);
  if (m) return `${m[1]}:${m[2]}`;
  return '1:1';
}

/** 归一化画质档位：'2K' → '2K'，缺省 2K */
export function normalizeImageSize(input?: string): string {
  const raw = String(input || '').toUpperCase();
  if (raw.includes('4K') || raw.includes('4096')) return '4K';
  if (raw.includes('1K') || raw.includes('1024')) return '1K';
  return '2K';
}

/** 比例 + 档位 → 像素尺寸（长边 1024 / 2048 / 4096，按 16 对齐） */
export function ratioToPixels(aspectRatio?: string, imageSize?: string): string {
  const ratio = normalizeAspectRatio(aspectRatio);
  const [rw, rh] = ratio.split(':').map(n => Math.max(1, Number(n) || 1));
  const size = normalizeImageSize(imageSize);
  const longEdge = size === '4K' ? 4096 : size === '1K' ? 1024 : 2048;
  const round16 = (v: number) => Math.max(256, Math.round(v / 16) * 16);
  const landscape = rw >= rh;
  const w = landscape ? longEdge : round16((longEdge * rw) / rh);
  const h = landscape ? round16((longEdge * rh) / rw) : longEdge;
  return `${w}x${h}`;
}

/** 该模型是否支持 1K / 2K / 4K 画质档位参数 */
export function modelSupportsImageSize(modelId: string): boolean {
  const id = (modelId || '').toLowerCase();
  if (!id) return false;
  if (id.startsWith('ft-image')) return true;
  if (id.includes('nano-banana') || id.includes('nb-image')) return true;
  if (id.includes('gpt-image')) return true;
  if (id.includes('gemini') && (id.includes('image') || id.includes('imagen'))) return true;
  if (id.startsWith('imagen')) return true;
  // 以下模型族同样支持 1K/2K/4K 画质参数（曾因返回 false 导致选了 4K 仍按 2K 发送）
  if (id.includes('seedream') || id.includes('doubao') || id.includes('jimeng') || id.includes('seededit')) return true;
  if (id.includes('flux') || id.includes('seed') || id.includes('sd') || id.includes('sdxl')) return true;
  if (id.includes('ideogram') || id.includes('recraft') || id.includes('qwen-image') || id.includes('kolors')) return true;
  return false;
}

/** 从模型 ID 识别模型族 */
export function detectImageFamily(modelId: string): ImageModelFamily {
  const id = (modelId || '').toLowerCase();
  if (id.startsWith('ft-image') || id.includes('fanke')) {
    return {
      id: 'generic',
      label: '公开模型站点图像（jobId 轮询）',
      description: 'ft-image-v1 系列：/api/open/v1/image/generate 提交后按 jobId 查询 /image/status',
      protocols: ['fanke-image', 'openai-images'],
    };
  }
  if (id.includes('gpt-image-2')) {
    return {
      id: 'gpt-image',
      label: 'GPT Image（异步任务）',
      description: 'gpt-image-2 系列：/images/generations 提交任务后轮询 /tasks/{id}',
      protocols: ['gpt-image-2-async', 'openai-images', 'openai-chat-image'],
    };
  }
  if (id.includes('gpt-image') || id.includes('dall-e') || id.includes('dalle')) {
    return {
      id: 'gpt-image',
      label: 'OpenAI 图像',
      description: 'OpenAI Images 协议，size 使用像素尺寸',
      protocols: ['openai-images', 'openai-chat-image'],
    };
  }
  // Nano Banana 系列：历史上多数平台通过 /images/generations 提供，优先保持原路径
  if (id.includes('nano-banana') || id.includes('nano_banana') || id.includes('nb-image')) {
    return {
      id: 'gemini-image',
      label: 'Nano Banana 图像',
      description: 'Nano Banana 系列：优先 OpenAI Images 兼容协议，失败再尝试原生 generateContent',
      protocols: ['openai-images', 'gemini-native', 'openai-chat-image'],
    };
  }
  if (
    id.includes('gemini') && (id.includes('image') || id.includes('imagen'))
    || id.startsWith('imagen')
  ) {
    return {
      id: 'gemini-image',
      label: 'Gemini 图像',
      description: 'Gemini 3 Pro Image 系列，优先原生 generateContent，其次 Chat 多模态与 Images',
      protocols: ['gemini-native', 'openai-chat-image', 'openai-images'],
    };
  }
  if (id.includes('seedream') || id.includes('doubao') || id.includes('seededit') || id.includes('jimeng')) {
    return {
      id: 'seedream',
      label: '即梦 / 豆包图像',
      description: '多为 OpenAI Images 兼容协议',
      protocols: ['openai-images', 'openai-chat-image'],
    };
  }
  if (id.includes('flux') || id.includes('stable-diffusion') || id.includes('sd-') || id.includes('sdxl')) {
    return {
      id: 'flux',
      label: 'Flux / Stable Diffusion',
      description: '多为 OpenAI Images 兼容协议',
      protocols: ['openai-images', 'openai-chat-image'],
    };
  }
  return {
    id: 'generic',
    label: '通用图像模型',
    description: '先按 OpenAI Images 协议尝试，失败自动切换 Chat 多模态',
    protocols: ['openai-images', 'openai-chat-image', 'gemini-native'],
  };
}

const mimeOfDataUrl = (dataUrl: string): string => {
  const m = /^data:([^;]+);base64,/.exec(dataUrl || '');
  return m ? m[1] : 'image/png';
};
const bodyOfDataUrl = (dataUrl: string): string => {
  const idx = (dataUrl || '').indexOf('base64,');
  return idx >= 0 ? dataUrl.slice(idx + 7) : dataUrl;
};

/** 依据协议构建一次具体请求 */
export function buildImageRequestSpec(protocol: ImageProtocol, ctx: ImageRequestContext): ImageRequestSpec {
  const base = (ctx.baseUrl || '').replace(/\/+$/, '');
  const ratio = normalizeAspectRatio(ctx.aspectRatio);
  const pixels = ratioToPixels(ratio, ctx.imageSize);
  const size = normalizeImageSize(ctx.imageSize);
  const authHeaders: Record<string, string> = {
    'Authorization': `Bearer ${ctx.apiKey}`,
    'Content-Type': 'application/json',
  };
  const i2iMode = ctx.i2iMode || 'auto';
  const refs = i2iMode === 'off' ? [] : ctx.referenceImages;
  // 明确指定 OpenAI Edits：走 /images/edits 的 multipart 上传（很多平台的图生图只认这个）
  if (i2iMode === 'edits' && refs.length > 0) {
    return {
      protocol,
      label: 'OpenAI Edits（上传参考图）',
      endpoint: `${base}/images/edits`,
      headers: { Authorization: `Bearer ${ctx.apiKey}` },
      body: {},
      multipart: {
        fields: { model: ctx.model, prompt: ctx.prompt, n: '1', size: pixels },
        images: refs,
        imageField: 'image',
      },
    };
  }

  if (protocol === 'gpt-image-2-async') {
    const body: Record<string, unknown> = {
      model: ctx.model,
      prompt: ctx.prompt,
      n: 1,
      size: ratio,
      resolution: size.toLowerCase(),
    };
    if (refs.length > 0) body.image_urls = refs;
    // gpt-image-2-official 额外支持 quality
    if (ctx.model.toLowerCase().includes('-official') && ctx.quality) body.quality = ctx.quality;
    return {
      protocol,
      label: IMAGE_PROTOCOL_LABELS[protocol],
      endpoint: `${base}/images/generations`,
      headers: authHeaders,
      body,
      pollPath: '/tasks/{id}',
    };
  }

  if (protocol === 'openai-images') {
    const body: Record<string, unknown> = {
      model: ctx.model,
      prompt: ctx.prompt,
      n: 1,
      size: pixels,
      response_format: 'b64_json',
    };
    if (ctx.quality && /^(low|medium|high|auto)$/i.test(ctx.quality)) body.quality = ctx.quality;
    if (refs.length > 0) body.image = refs;
    return {
      protocol,
      label: IMAGE_PROTOCOL_LABELS[protocol],
      endpoint: `${base}/images/generations`,
      headers: authHeaders,
      body,
    };
  }

  if (protocol === 'openai-chat-image') {
    const content: Array<Record<string, unknown>> = [{ type: 'text', text: ctx.prompt }];
    refs.slice(0, 4).forEach((img) => {
      content.push({ type: 'image_url', image_url: { url: img } });
    });
    const body: Record<string, unknown> = {
      model: ctx.model,
      messages: [{ role: 'user', content }],
      modalities: ['image', 'text'],
      image_config: { aspect_ratio: ratio, image_size: size.toLowerCase() },
      stream: false,
    };
    return {
      protocol,
      label: IMAGE_PROTOCOL_LABELS[protocol],
      endpoint: `${base}/chat/completions`,
      headers: authHeaders,
      body,
    };
  }

  if (protocol === 'fanke-image') {
    const apiBase = fankeApiBase(base);
    const fields: Record<string, string> = {
      model: ctx.model,
      prompt: ctx.prompt,
      ratio: ratio || 'auto',
    };
    if (size && size !== '默认' && size !== 'AUTO') fields.imageSize = size;
    const publicRefs = refs.filter(u => /^https?:\/\//i.test(u));
    const localRefs = refs.filter(u => u.startsWith('data:'));
    const fankeHeaders: Record<string, string> = {
      'Authorization': `Bearer ${ctx.apiKey}`,
      'X-Public-Model-Ids': '1',
    };
    if (localRefs.length > 0) {
      return {
        protocol,
        label: IMAGE_PROTOCOL_LABELS[protocol],
        endpoint: `${apiBase}/image/generate`,
        headers: fankeHeaders,
        body: {},
        multipart: {
          fields: { ...fields, ...(publicRefs.length ? {} : {}) },
          images: localRefs,
          imageField: 'images',
        },
        pollPath: `${apiBase}/image/status?jobId={id}&_t=${Date.now()}`,
      };
    }
    return {
      protocol,
      label: IMAGE_PROTOCOL_LABELS[protocol],
      endpoint: `${apiBase}/image/generate`,
      headers: { ...fankeHeaders, 'Content-Type': 'application/json' },
      body: { ...fields, imageUrls: publicRefs },
      pollPath: `${apiBase}/image/status?jobId={id}&_t=${Date.now()}`,
    };
  }

  // gemini-native
  const parts: Array<Record<string, unknown>> = [{ text: ctx.prompt }];
  refs.slice(0, 4).forEach((img) => {
    parts.push({
      inline_data: { mime_type: mimeOfDataUrl(img), data: bodyOfDataUrl(img) },
    });
  });
  const body: Record<string, unknown> = {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      responseModalities: ['TEXT', 'IMAGE'],
      imageConfig: { aspectRatio: ratio, imageSize: size },
    },
  };
  const root = base.replace(/\/v1$/i, '');
  return {
    protocol,
    label: IMAGE_PROTOCOL_LABELS[protocol],
    endpoint: `${root}/v1beta/models/${encodeURIComponent(ctx.model)}:generateContent`,
    alternateEndpoints: [
      `${base}/models/${encodeURIComponent(ctx.model)}:generateContent`,
    ],
    headers: { ...authHeaders, 'x-goog-api-key': ctx.apiKey },
    body,
  };
}

/* ============================================================
   协议偏好：手动指定（设置页）> 自动学习（生成成功记录）> 模型族默认
   ============================================================ */

const OVERRIDE_PREFIX = 'image_protocol_override::';
const LEARNED_PREFIX = 'image_protocol_learned::';

const safeGet = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const safeSet = (key: string, value: string) => {
  try { localStorage.setItem(key, value); return true; } catch { return false; }
};
const safeRemove = (key: string) => {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
};

const isProtocol = (v: unknown): v is ImageProtocol =>
  typeof v === 'string' && (ALL_IMAGE_PROTOCOLS as string[]).includes(v);

export function getProtocolOverride(providerId: string | undefined, model: string): ImageProtocol | 'auto' | null {
  const raw = safeGet(OVERRIDE_PREFIX + (providerId || 'default') + '::' + model);
  if (!raw) return null;
  if (raw === 'auto') return 'auto';
  return isProtocol(raw) ? raw : null;
}

export function saveProtocolOverride(providerId: string | undefined, model: string, protocol: ImageProtocol | 'auto' | null) {
  const key = OVERRIDE_PREFIX + (providerId || 'default') + '::' + model;
  if (!protocol) { safeRemove(key); return; }
  safeSet(key, protocol);
}

export function getLearnedProtocol(providerId: string | undefined, model: string): ImageProtocol | null {
  const raw = safeGet(LEARNED_PREFIX + (providerId || 'default') + '::' + model);
  return isProtocol(raw) ? raw : null;
}

export function saveLearnedProtocol(providerId: string | undefined, model: string, protocol: ImageProtocol) {
  safeSet(LEARNED_PREFIX + (providerId || 'default') + '::' + model, protocol);
}

export function clearLearnedProtocol(providerId: string | undefined, model: string) {
  safeRemove(LEARNED_PREFIX + (providerId || 'default') + '::' + model);
}

/**
 * 生成候选请求链（优先级从高到低）：
 * 1. 平台级协议兼容偏好（设置页用户显式选择）→ 锁定该协议
 * 2. 模型级手动指定 → 锁定该协议
 * 3. 自动学习 → 该协议优先
 * 4. 模型族默认顺序
 */
export function buildImageRequestCandidates(
  model: string,
  ctx: ImageRequestContext,
  providerId?: string,
  platformProtocol?: string | null,
): { family: ImageModelFamily; specs: ImageRequestSpec[]; mode: 'platform' | 'override' | 'learned' | 'auto' } {
  const family = detectImageFamily(model);
  // 1) 平台级协议兼容（用户在该 API 平台显式指定了统一协议）
  if (platformProtocol && platformProtocol !== 'auto' && isProtocol(platformProtocol)) {
    return { family, specs: [buildImageRequestSpec(platformProtocol, ctx)], mode: 'platform' };
  }
  // 2) 模型级手动指定
  const override = getProtocolOverride(providerId, model);
  if (override && override !== 'auto') {
    return { family, specs: [buildImageRequestSpec(override, ctx)], mode: 'override' };
  }
  const learned = getLearnedProtocol(providerId, model);
  const ordered: ImageProtocol[] = [];
  if (learned) ordered.push(learned);
  const base = (ctx.baseUrl || '').toLowerCase();
  const isFankeSite = base.includes('fanke') || (ctx.model || '').toLowerCase().startsWith('ft-image');
  if (isFankeSite && !ordered.includes('fanke-image')) ordered.push('fanke-image');
  family.protocols.forEach(p => { if (!ordered.includes(p)) ordered.push(p); });
  return {
    family,
    specs: ordered.map(p => buildImageRequestSpec(p, ctx)),
    mode: learned ? 'learned' : 'auto',
  };
}

/* ============================================================
   响应解析：覆盖 url / b64_json / chat images / gemini candidates
   ============================================================ */

const toDataUrl = (b64: string, mime = 'image/png'): string =>
  b64.startsWith('data:') ? b64 : `data:${mime};base64,${b64}`;

const looksLikeImageUrl = (v: string): boolean =>
  /^https?:\/\//i.test(v) && !/\.(json|txt|html?)$/i.test(v);

function fromPartLike(value: any): string | null {
  if (!value || typeof value !== 'object') return null;
  const inline = value.inlineData || value.inline_data;
  if (inline?.data) return toDataUrl(inline.data, inline.mimeType || inline.mime_type || 'image/png');
  if (typeof value.url === 'string' && value.url) return value.url;
  if (typeof value.b64_json === 'string' && value.b64_json) return toDataUrl(value.b64_json);
  if (typeof value.image_url === 'object' && value.image_url?.url) return String(value.image_url.url);
  if (typeof value.image_url === 'string') return value.image_url;
  return null;
}

function collectFromArray(list: any[], depth: number): string | null {
  for (const item of list) {
    const hit = extractImageResult(item, depth + 1);
    if (hit) return hit;
  }
  return null;
}

/** 从任意响应中提取图片（URL 或 data URL） */
export function extractImageResult(payload: any, depth = 0): string | null {
  if (!payload || depth > 6) return null;
  if (typeof payload === 'string') {
    const text = payload.trim();
    if (text.startsWith('data:image/')) return text;
    const md = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(text);
    if (md) return md[1];
    if (looksLikeImageUrl(text)) return text;
    const embedded = /data:image\/[a-zA-Z+]+;base64,[A-Za-z0-9+/=]+/.exec(text);
    if (embedded) return embedded[0];
    return null;
  }
  if (Array.isArray(payload)) return collectFromArray(payload, depth);

  const direct = fromPartLike(payload);
  if (direct) return direct;

  // 0) 任务型接口：resultUrls / result_urls
  const resultUrls = payload.resultUrls ?? payload.result_urls;
  if (Array.isArray(resultUrls)) {
    for (const u of resultUrls) {
      if (typeof u === 'string' && looksLikeImageUrl(u)) return u;
    }
  }
  // 1) OpenAI images: data[0].url / b64_json
  if (Array.isArray(payload.data)) {
    const hit = collectFromArray(payload.data, depth);
    if (hit) return hit;
  }
  // 2) 异步任务结果: result.images[0].url[0] / images[0].url
  const resultImages = payload.result?.images ?? payload.images;
  if (Array.isArray(resultImages)) {
    for (const item of resultImages) {
      const url = item?.url;
      if (typeof url === 'string' && url) return url;
      if (Array.isArray(url) && typeof url[0] === 'string') return url[0];
      const hit = fromPartLike(item);
      if (hit) return hit;
    }
  }
  // 3) Chat Completions 多模态
  if (Array.isArray(payload.choices)) {
    for (const choice of payload.choices) {
      const message = choice?.message ?? choice?.delta ?? {};
      const images = message?.images;
      if (Array.isArray(images)) {
        const hit = collectFromArray(images, depth);
        if (hit) return hit;
      }
      if (message?.image) {
        const hit = fromPartLike(message.image) || extractImageResult(message.image, depth + 1);
        if (hit) return hit;
      }
      const content = message?.content;
      if (typeof content === 'string') {
        const hit = extractImageResult(content, depth + 1);
        if (hit) return hit;
      } else if (Array.isArray(content)) {
        const hit = collectFromArray(content, depth);
        if (hit) return hit;
      }
    }
  }
  // 4) Gemini candidates
  if (Array.isArray(payload.candidates)) {
    for (const cand of payload.candidates) {
      const parts = cand?.content?.parts;
      if (Array.isArray(parts)) {
        const hit = collectFromArray(parts, depth);
        if (hit) return hit;
      }
    }
  }
  // 5) 通用深度扫描（最后一层兜底）
  if (depth < 3) {
    for (const value of Object.values(payload)) {
      if (!value || typeof value !== 'object') continue;
      const hit = extractImageResult(value, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

/** 从响应中提取异步任务 ID */
export function extractTaskId(payload: any): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [
    payload.jobId,
    payload.job_id,
    payload.data?.jobId,
    payload.data?.job_id,
    payload.task_id,
    payload.data?.[0]?.task_id,
    payload.data?.task_id,
    payload.taskId,
  ];
  for (const id of candidates) {
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  const status = String(payload.data?.[0]?.status || payload.status || '').toLowerCase();
  if ((status === 'submitted' || status === 'pending' || status === 'queued') && typeof payload.id === 'string' && payload.id) {
    return payload.id;
  }
  return null;
}
