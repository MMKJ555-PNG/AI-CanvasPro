/**
 * 文本 / 推理模型「推理强度」参数档案
 *
 * 不同平台表达推理强度的字段不一样（reasoning_effort、reasoning.effort、
 * thinking.budget_tokens、thinkingConfig.thinkingBudget、enable_thinking…），
 * 这里统一成 5 个协议 + 6 个强度档位（含最大 max），生成时按协议写入请求体。
 */

export type ReasoningLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'max';

export type ReasoningProtocol =
  | 'reasoning_effort'       // OpenAI 兼容标准值：minimal/low/medium/high（max 档自动映射为 high）
  | 'reasoning_effort_raw'   // OpenAI 兼容原样值：max 也原样发送
  | 'reasoning_object'       // OpenRouter：reasoning: { effort: "low" }
  | 'anthropic_thinking'     // Claude：thinking: { type: "enabled", budget_tokens: N }
  | 'gemini_thinking'        // Gemini 原生：thinkingConfig: { thinkingBudget: N }
  | 'gemini_openai_compat'   // Gemini 官方 OpenAI 兼容：reasoning_effort + extra_body.google.thinking_config
  | 'qwen_thinking';         // Qwen / 混元等：enable_thinking: true + thinking_budget: N

/** OpenAI 兼容 reasoning_effort 的标准取值（max 不在标准枚举内，映射为 high） */
const STANDARD_EFFORT_BY_LEVEL: Record<Exclude<ReasoningLevel, 'off'>, 'minimal' | 'low' | 'medium' | 'high'> = {
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'high',
};

export interface ReasoningLevelOption {
  value: ReasoningLevel;
  label: string;
  description: string;
}

export const REASONING_LEVELS: ReasoningLevelOption[] = [
  { value: 'off', label: '不设置', description: '不发送任何推理强度参数（保持各模型默认行为）' },
  { value: 'minimal', label: 'minimal 极低', description: '最少推理，响应最快' },
  { value: 'low', label: 'low 低', description: '轻量推理，速度快' },
  { value: 'medium', label: 'medium 中', description: '平衡推理深度与响应速度' },
  { value: 'high', label: 'high 高', description: '深度推理，质量优先' },
  { value: 'max', label: 'max 最大', description: '最大推理强度（部分平台使用 max / 最大预算）' },
];

/** 预算类协议各档位对应的 token 预算（off 走不到这里） */
const BUDGET_BY_LEVEL: Record<Exclude<ReasoningLevel, 'off'>, number> = {
  minimal: 1024,
  low: 2048,
  medium: 8192,
  high: 16384,
  max: 32768,
};

export interface ReasoningProtocolOption {
  value: ReasoningProtocol;
  label: string;
  params: string;
  example: string;
}

export const REASONING_PROTOCOLS: ReasoningProtocolOption[] = [
  {
    value: 'reasoning_effort',
    label: 'reasoning_effort 标准值（OpenAI / Gemini 兼容 / 多数聚合平台）',
    params: 'reasoning_effort=minimal|low|medium|high，max 档发送 max',
    example: '{ "reasoning_effort": "high" }',
  },
  {
    value: 'reasoning_effort_raw',
    label: 'reasoning_effort 原样值（支持 max 的网关）',
    params: 'reasoning_effort=<原样档位，可为 max>',
    example: '{ "reasoning_effort": "max" }',
  },
  {
    value: 'reasoning_object',
    label: 'reasoning.effort（OpenRouter 等聚合平台）',
    params: 'reasoning.effort=<档位>',
    example: '{ "reasoning": { "effort": "high" } }',
  },
  {
    value: 'anthropic_thinking',
    label: 'thinking.budget_tokens（Claude 系列）',
    params: 'thinking.enabled + thinking.budget_tokens=<token>',
    example: '{ "thinking": { "type": "enabled", "budget_tokens": 16384 } }',
  },
  {
    value: 'gemini_thinking',
    label: 'thinkingConfig.thinkingBudget（Gemini 原生网关）',
    params: 'thinkingConfig.thinkingBudget=<token>',
    example: '{ "thinkingConfig": { "thinkingBudget": 16384 } }',
  },
  {
    value: 'gemini_openai_compat',
    label: 'Gemini OpenAI 兼容（reasoning_effort + extra_body.thinking_config）',
    params: 'reasoning_effort=<标准档> + extra_body.google.thinking_config.thinking_budget=<token>',
    example: '{ "reasoning_effort": "high", "extra_body": { "google": { "thinking_config": { "thinking_budget": 16384 } } } }',
  },
  {
    value: 'qwen_thinking',
    label: 'enable_thinking（Qwen / 国产推理模型）',
    params: 'enable_thinking=true + thinking_budget=<token>',
    example: '{ "enable_thinking": true, "thinking_budget": 16384 }',
  },
];

export function getReasoningLevelLabel(level: ReasoningLevel): string {
  return REASONING_LEVELS.find(l => l.value === level)?.label || level;
}

export function getProtocolLabel(protocol: ReasoningProtocol): string {
  return REASONING_PROTOCOLS.find(p => p.value === protocol)?.label || protocol;
}

export function getProtocolExample(protocol: ReasoningProtocol, level: ReasoningLevel): string {
  const option = REASONING_PROTOCOLS.find(p => p.value === protocol);
  if (!option) return '';
  const token = level === 'off' ? 0 : BUDGET_BY_LEVEL[level];
  return option.example.replace('"high"', `"${level}"`).replace('16384', String(token));
}

export interface ReasoningSettings {
  level: ReasoningLevel;
  /** auto = 按模型族自动选择协议 */
  protocol: ReasoningProtocol | 'auto';
  updatedAt: number;
}

const GLOBAL_KEY = 'text_reasoning_global';
const MODEL_KEY_PREFIX = 'text_reasoning_model::';
/** 推理强度设置变化事件（供已打开页面提示/刷新） */
export const REASONING_SETTINGS_EVENT = 'dsh:text-reasoning-changed';

const safeGet = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};
const safeSet = (key: string, value: string): void => {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
};

const isLevel = (v: unknown): v is ReasoningLevel =>
  typeof v === 'string' && (REASONING_LEVELS as Array<{ value: ReasoningLevel }>).some(l => l.value === v);
const isProtocol = (v: unknown): v is ReasoningProtocol =>
  typeof v === 'string' && (REASONING_PROTOCOLS as Array<{ value: ReasoningProtocol }>).some(p => p.value === v);

export function getGlobalReasoningSettings(): ReasoningSettings {
  return readSettings(GLOBAL_KEY) || { level: 'off', protocol: 'auto', updatedAt: 0 };
}

export function saveGlobalReasoningSettings(settings: ReasoningSettings): void {
  safeSet(GLOBAL_KEY, JSON.stringify(settings));
  try { window.dispatchEvent(new CustomEvent(REASONING_SETTINGS_EVENT, { detail: settings })); } catch { /* ignore */ }
}

function readSettings(key: string): ReasoningSettings | null {
  const raw = safeGet(key);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as ReasoningSettings;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      level: isLevel(parsed.level) ? parsed.level : 'off',
      protocol: parsed.protocol === 'auto' || isProtocol(parsed.protocol) ? parsed.protocol : 'auto',
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    };
  } catch {
    return null;
  }
}

export function getModelReasoningSettings(providerId: string | undefined, model: string): ReasoningSettings | null {
  return readSettings(MODEL_KEY_PREFIX + (providerId || 'default') + '::' + model);
}

export function saveModelReasoningSettings(providerId: string | undefined, model: string, settings: ReasoningSettings): void {
  safeSet(MODEL_KEY_PREFIX + (providerId || 'default') + '::' + model, JSON.stringify(settings));
}

export function clearModelReasoningSettings(providerId: string | undefined, model: string): void {
  try { localStorage.removeItem(MODEL_KEY_PREFIX + (providerId || 'default') + '::' + model); } catch { /* ignore */ }
}

/** 按模型 ID 自动选择推理强度协议 */
export function detectReasoningProtocol(modelId: string): ReasoningProtocol {
  const id = (modelId || '').toLowerCase();
  if (id.includes('claude') || id.includes('anthropic')) return 'anthropic_thinking';
  // 本软件所有文本请求都走 OpenAI 兼容的 /v1/chat/completions，
  // Gemini 模型在该协议下由 reasoning_effort 控制推理强度（原生 thinkingConfig 会被网关忽略）
  if (id.includes('gemini')) return 'reasoning_effort';
  if (id.includes('qwen') || id.includes('qwq') || id.includes('glm') || id.includes('kimi')
    || id.includes('deepseek-r1') || id.includes('reasoner') || id.includes('hunyuan') || id.includes('doubao')) {
    return 'qwen_thinking';
  }
  return 'reasoning_effort';
}

/* ============================================================
   模型推理能力自动识别
   ------------------------------------------------------------
   拉取模型时即根据模型 ID 推导其推理能力与默认档位，写入能力档案。
   生成时无需任何手动「测试/校准」：能推理的模型自动带思考参数，
   不支持的模型绝不发送推理字段，避免网关 400。
   ============================================================ */

export interface TextModelCapability {
  /** 是否支持思考 / 推理强度控制 */
  reasoning: boolean;
  /** 自动选择的协议 */
  protocol: ReasoningProtocol;
  /** 该模型可用的强度档位 */
  levels: ReasoningLevel[];
  /** 默认档位（自动模式下使用；off 表示不发送） */
  defaultLevel: ReasoningLevel;
  /** 建议的最大输出 token（防止设置过高被拒） */
  maxOutputTokens: number;
}

const CAP_ALL_LEVELS: ReasoningLevel[] = ['off', 'minimal', 'low', 'medium', 'high'];

const makeCap = (partial: Partial<TextModelCapability>): TextModelCapability => ({
  reasoning: false,
  protocol: 'reasoning_effort',
  levels: ['off'],
  defaultLevel: 'off',
  maxOutputTokens: 4096,
  ...partial,
});

/** 由模型 ID 推导推理能力（纯函数、幂等，拉取/保存时写入能力档案） */
export function detectTextModelCapability(modelId: string): TextModelCapability {
  const id = (modelId || '').toLowerCase().trim();
  if (!id) return makeCap({});

  // 明确非对话类（向量/重排/审核/语音/纯视觉），不发送推理参数
  if (/(embedding|rerank|moderation|whisper|tts|transcribe|speech)/.test(id)) {
    return makeCap({});
  }
  if (/(^|[-_/])(dall-e|dalle|gpt-image|imagen|flux|stable-diffusion|sdxl|seedream)([-_/]|$)/.test(id)) {
    return makeCap({});
  }

  // Claude / Anthropic：思考预算型
  if (/(claude|anthropic|opus|sonnet|haiku)/.test(id)) {
    return makeCap({
      reasoning: true,
      protocol: 'anthropic_thinking',
      levels: ['off', 'low', 'medium', 'high'],
      defaultLevel: 'medium',
      maxOutputTokens: 8192,
    });
  }

  // Gemini：OpenAI 兼容下用 reasoning_effort
  if (/gemini/.test(id)) {
    return makeCap({
      reasoning: true,
      protocol: 'reasoning_effort',
      levels: CAP_ALL_LEVELS,
      defaultLevel: 'medium',
      maxOutputTokens: 8192,
    });
  }

  // 强推理国产模型（R1 / Reasoner）
  if (/(deepseek[-_ ]?r1|deepseek[-_ ]?reasoner|reasoner|qwq)/.test(id)) {
    return makeCap({
      reasoning: true,
      protocol: 'qwen_thinking',
      levels: ['off', 'low', 'medium', 'high', 'max'],
      defaultLevel: 'high',
      maxOutputTokens: 8192,
    });
  }

  // 支持 enable_thinking 的国产模型族
  if (/(qwen|glm|chatglm|kimi|moonshot|hunyuan|doubao|seed[-_]?oss|minimax|step[-_]?r|ernie|baichuan)/.test(id)) {
    return makeCap({
      reasoning: true,
      protocol: 'qwen_thinking',
      levels: ['off', 'low', 'medium', 'high'],
      defaultLevel: 'medium',
      maxOutputTokens: 8192,
    });
  }

  // OpenAI o 系列 / GPT-5 及带 thinking 字样的模型：reasoning_effort
  if (/(^|[-_/])(o1|o3|o4|o5)([-_/]|$)|gpt[-_ ]?5|gpt[-_ ]?6|thinking|reasoning/.test(id)) {
    return makeCap({
      reasoning: true,
      protocol: 'reasoning_effort',
      levels: CAP_ALL_LEVELS,
      defaultLevel: 'medium',
      maxOutputTokens: 8192,
    });
  }

  // 普通对话模型：不发送推理字段
  return makeCap({});
}

/* ---------- 全局「思考推理」强度：用户在设置弹窗中显式选择，全局生效 ---------- */

/** 全局推理强度（存于全局设置；updatedAt>0 表示用户已显式选择） */
export function getGlobalReasoningLevel(): ReasoningLevel {
  return getGlobalReasoningSettings().level;
}

/** 保存全局思考推理强度（作用于所有文本模型；protocol 仍按每个模型自动适配） */
export function saveGlobalReasoningLevel(level: ReasoningLevel): void {
  saveGlobalReasoningSettings({ level, protocol: 'auto', updatedAt: Date.now() });
}

/* ---------- 运行时自动降级：某模型拒绝推理字段后永久停用 ---------- */

const UNSUPPORTED_KEY = 'text_reasoning_unsupported';

function readUnsupported(): Set<string> {
  try {
    const raw = safeGet(UNSUPPORTED_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** 记录某模型不接受推理参数（请求被拒绝后自动调用） */
export function markReasoningUnsupported(model: string): void {
  if (!model) return;
  const set = readUnsupported();
  if (set.has(model)) return;
  set.add(model);
  safeSet(UNSUPPORTED_KEY, JSON.stringify([...set]));
}

export function isReasoningUnsupported(model: string): boolean {
  return !!model && readUnsupported().has(model);
}

/** 清除某模型的「不支持」标记（用户可在设置里恢复自动思考） */
export function clearReasoningUnsupported(model?: string): void {
  if (!model) { try { localStorage.removeItem(UNSUPPORTED_KEY); } catch { /* ignore */ } return; }
  const set = readUnsupported();
  set.delete(model);
  safeSet(UNSUPPORTED_KEY, JSON.stringify([...set]));
}

/** 解析某模型最终生效的推理设置：模型专属 > 全局显式选择 > 自动能力识别 */
export function resolveReasoningSettings(providerId: string | undefined, model: string): {
  settings: ReasoningSettings;
  protocol: ReasoningProtocol;
  source: 'model' | 'global' | 'auto';
} {
  // 运行时已标记「不支持推理」的模型直接关闭，避免反复被拒
  if (model && isReasoningUnsupported(model)) {
    return { settings: { level: 'off', protocol: 'auto', updatedAt: 0 }, protocol: detectReasoningProtocol(model), source: 'auto' };
  }

  let modelSettings = model ? getModelReasoningSettings(providerId, model) : null;
  // 未传 providerId 时，扫描该模型的任意平台专属配置（保证设置页保存的强度能生效）
  if (!modelSettings && model && typeof localStorage !== 'undefined') {
    try {
      const suffix = '::' + model;
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i) || '';
        if (key.startsWith(MODEL_KEY_PREFIX) && key.endsWith(suffix)) {
          modelSettings = readSettings(key);
          if (modelSettings) break;
        }
      }
    } catch { /* ignore */ }
  }
  if (modelSettings) {
    const protocol = modelSettings.protocol === 'auto' ? detectReasoningProtocol(model) : modelSettings.protocol;
    return { settings: modelSettings, protocol, source: 'model' };
  }

  // 用户在设置弹窗中显式选择的全局强度：对所有文本模型统一生效
  const globalSettings = getGlobalReasoningSettings();
  if (globalSettings.updatedAt > 0) {
    // 健壮性：明确不支持推理的普通对话模型，即便设置了全局强度也不发送（发送会 400）
    const cap = detectTextModelCapability(model);
    const level: ReasoningLevel = globalSettings.level === 'off' || !cap.reasoning ? 'off' : globalSettings.level;
    const protocol = globalSettings.protocol === 'auto' ? detectReasoningProtocol(model) : globalSettings.protocol;
    return { settings: { ...globalSettings, level }, protocol, source: 'global' };
  }

  // 尚未选择：按模型 ID 推导默认强度（普通对话模型默认不发送）
  const cap = detectTextModelCapability(model);
  const level: ReasoningLevel = cap.reasoning ? cap.defaultLevel : 'off';
  return {
    settings: { level, protocol: 'auto', updatedAt: 0 },
    protocol: cap.protocol,
    source: 'auto',
  };
}

/** 依据协议 + 档位生成要合并进请求体的字段 */
export function buildReasoningParams(
  model: string,
  providerId?: string,
  override?: { level?: ReasoningLevel; protocol?: ReasoningProtocol | 'auto' },
): Record<string, unknown> {
  const resolved = resolveReasoningSettings(providerId, model);
  const level = override?.level || resolved.settings.level;
  const protocol = override?.protocol && override.protocol !== 'auto'
    ? override.protocol
    : resolved.protocol;
  if (!level || level === 'off') return {};
  const budget = BUDGET_BY_LEVEL[level as Exclude<ReasoningLevel, 'off'>] || 8192;

  // max 档：优先让支持 max 的网关真正收到 max；标准协议仍以 high 为下限
  const standardEffort = STANDARD_EFFORT_BY_LEVEL[level as Exclude<ReasoningLevel, 'off'>] || 'high';
  const effortForMax = level === 'max' ? 'max' : standardEffort;
  const outputEffort = level === 'max' ? 'max' : (level === 'minimal' ? 'low' : level);

  /**
   * Claude 是否要求 adaptive thinking：
   * 默认按 adaptive 处理（opus-5、sonnet-4.5、haiku-4.5 等新模型全都要求），
   * 仅明确属于 3.x / 4.0 / 4.1 的老模型继续使用 thinking.enabled。
   */
  const needsAdaptiveThinking = (() => {
    const id = (model || '').toLowerCase();
    if (!/(claude|anthropic|opus|sonnet|haiku)/.test(id)) return false;
    const legacy = /(claude[- ]?3|opus[- ]?3|sonnet[- ]?3|haiku[- ]?3|[- ]4[.\-]0\b|[- ]4[.\-]1\b|4[- ]?0[- ]?(opus|sonnet|haiku))/;
    return !legacy.test(id);
  })();

  switch (protocol) {
    case 'reasoning_object':
      return { reasoning: { effort: standardEffort } };
    case 'anthropic_thinking':
      // Claude 新模型（opus/sonnet/haiku 4.5+）只接受 adaptive thinking
      if (needsAdaptiveThinking) {
        return {
          thinking: { type: 'adaptive' },
          output_config: { effort: outputEffort },
        };
      }
      // 旧模型：扩展思考预算 + 兼容网关常用的 reasoning_effort
      return {
        thinking: { type: 'enabled', budget_tokens: budget },
        reasoning_effort: effortForMax,
        thinking_budget: budget,
      };
    case 'gemini_thinking':
      return { thinkingConfig: { thinkingBudget: budget } };
    case 'gemini_openai_compat':
      return {
        reasoning_effort: standardEffort,
        extra_body: { google: { thinking_config: { thinking_budget: budget, include_thoughts: true } } },
      };
    case 'qwen_thinking':
      return { enable_thinking: true, thinking_budget: budget };
    case 'reasoning_effort_raw':
      return { reasoning_effort: level };
    case 'reasoning_effort':
    default:
      return { reasoning_effort: effortForMax };
  }
}

/** 供 UI 预览：某档位在该协议下实际发送的取值（用于解释 max → high 的映射） */
export function describeSentValue(protocol: ReasoningProtocol, level: ReasoningLevel): string {
  if (level === 'off') return '不发送';
  if (protocol === 'reasoning_effort') {
    if (level === 'max') return 'max';
    return STANDARD_EFFORT_BY_LEVEL[level as Exclude<ReasoningLevel, 'off'>] || 'high';
  }
  if (protocol === 'reasoning_effort_raw') return level;
  const budget = BUDGET_BY_LEVEL[level as Exclude<ReasoningLevel, 'off'>] || 8192;
  return `${budget} tokens`;
}

/** 供 UI 预览：当前模型会发送的推理参数 */
export function previewReasoningParams(model: string, level: ReasoningLevel, protocol: ReasoningProtocol | 'auto'): {
  protocol: ReasoningProtocol;
  params: Record<string, unknown>;
} {
  const resolvedProtocol = protocol === 'auto' ? detectReasoningProtocol(model) : protocol;
  const params = buildReasoningParams(model, undefined, { level, protocol: resolvedProtocol });
  return { protocol: resolvedProtocol, params };
}
