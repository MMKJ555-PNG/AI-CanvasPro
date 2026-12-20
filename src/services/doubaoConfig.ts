/**
 * 豆包内置视频通道的配置（模型 / 参数 / 生成开关 / 模型标识覆盖）
 * ------------------------------------------------------------------
 * 与 API 平台的视频模型选择器完全解耦：面板只管 API 模型，豆包这一套走独立弹窗。
 *
 * 【模型标识的事实来源】豆包画布视频卡片的模型来自
 * `alice/slot/action_bar_v3/get_item_conf` 下发的 `option_key`，该值直接作为
 * `operation.use_model` 提交（实测抓包，见参考工程「凌天-豆包批量工具」§八 对照表）：
 *
 *   界面名称              use_model              说明
 *   Seedance 2.5          seedance_v2.5          旗舰画质 · 5 倍消耗 · 订阅
 *   Seedance 2.5 Flash    seedance_v2.5_flash    旗舰高性价比 · 2 倍消耗 · 订阅
 *   Seedance 2.0          seedance_v2.0_std      进阶画面 · 2 倍消耗 · 订阅
 *   Seedance 2.0 Fast     seedance_v2.0          快速出片
 *   Seedance 2.0 Mini     seedance_v2.0_mini     日常生成（默认）
 *
 * 注意最容易写错的一点：**Seedance 2.0 是 `seedance_v2.0_std`，`seedance_v2.0` 是 2.0 Fast。**
 */

export const DOUBAO_CUSTOM_MODEL = '__custom__';

/** 豆包画布只认这 6 个精确比例，另外可以传 auto 交给豆包自己判断 */
export const DOUBAO_RATIOS = ['auto', '16:9', '4:3', '1:1', '3:4', '9:16', '21:9'] as const;

export interface DoubaoVideoModel {
  /** 稳定键 = use_model 默认值 */
  key: string;
  label: string;
  /** 时长区间（秒） */
  minDuration: number;
  maxDuration: number;
  /** 该模型支持的清晰度 */
  resolutions: string[];
  /** 是否需要订阅会员 */
  vip: boolean;
  hint?: string;
}

export const DOUBAO_VIDEO_MODELS: DoubaoVideoModel[] = [
  {
    key: 'seedance_v2.5',
    label: 'Seedance 2.5',
    minDuration: 4,
    maxDuration: 30,
    resolutions: ['720p', '1080p'],
    vip: true,
    hint: '旗舰画质 · 5 倍消耗',
  },
  {
    key: 'seedance_v2.5_flash',
    label: 'Seedance 2.5 Flash',
    minDuration: 4,
    maxDuration: 30,
    resolutions: ['720p'],
    vip: true,
    hint: '旗舰高性价比 · 2 倍消耗',
  },
  {
    key: 'seedance_v2.0_std',
    label: 'Seedance 2.0',
    minDuration: 4,
    maxDuration: 15,
    resolutions: ['720p', '1080p'],
    vip: true,
    hint: '进阶画面 · 2 倍消耗',
  },
  {
    key: 'seedance_v2.0',
    label: 'Seedance 2.0 Fast',
    minDuration: 4,
    maxDuration: 15,
    resolutions: ['720p', '1080p'],
    vip: false,
    hint: '快速出片（早期版本走的就是这个通道）',
  },
  {
    key: 'seedance_v2.0_mini',
    label: 'Seedance 2.0 Mini',
    minDuration: 4,
    maxDuration: 15,
    resolutions: ['720p'],
    vip: false,
    hint: '日常生成（豆包默认）',
  },
];

/** 清晰度可选值（模型会再过滤一次） */
export const DOUBAO_RESOLUTIONS = ['1080p', '720p', '480p'] as const;

export interface DoubaoConfig {
  /** 是否启用豆包内置通道（开 = 生成视频走豆包，不看上面的 API 视频模型） */
  enabled: boolean;
  /** 多开账号：当前用于生成的账号 id（'' = 不用账号，走游客/cookie） */
  accountId: string;
  /** 选中的模型 key（= use_model 默认值）；DOUBAO_CUSTOM_MODEL 时用 customModel */
  modelKey: string;
  /** 自定义 use_model */
  customModel: string;
  /** 画面比例：auto / 16:9 / 4:3 / 1:1 / 3:4 / 9:16 / 21:9 */
  ratio: string;
  /** 时长（秒） */
  duration: number;
  /** 清晰度：'' = 不传该字段 */
  resolution: string;
  /** 单条任务最多带多少张参考图 */
  maxImages: number;
  /** 单条任务轮询上限（秒） */
  timeoutSec: number;
  /** 模型标识覆盖：modelKey → use_model（豆包改名时用） */
  modelOverrides: Record<string, string>;
}

export const DEFAULT_DOUBAO_CONFIG: DoubaoConfig = {
  enabled: false,
  accountId: '',
  modelKey: 'seedance_v2.0',
  customModel: '',
  ratio: '9:16',
  duration: 5,
  // 免费额度一般只给 720p；1080p 很可能按订阅权益判定（选它容易触发 code=3）
  resolution: '720p',
  maxImages: 20,
  timeoutSec: 900,
  modelOverrides: {},
};

const STORAGE_KEY = 'doubao_config_v3';
const LEGACY_KEYS = ['doubao_config_v2', 'doubao_config_v1'];

/** v2 的 key 是 'seedance-2.0-fast' 这类连字符键，统一映射回 use_model */
const LEGACY_MODEL_KEYS: Record<string, string> = {
  'seedance-2.5': 'seedance_v2.5',
  'seedance-2.5-flash': 'seedance_v2.5_flash',
  'seedance-2.0': 'seedance_v2.0_std',
  'seedance-2.0-fast': 'seedance_v2.0',
  'seedance-2.0-mini': 'seedance_v2.0_mini',
};

const clampNumber = (value: unknown, fallback: number, min: number, max: number): number => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

export const findDoubaoModel = (modelKey: string): DoubaoVideoModel | undefined => (
  DOUBAO_VIDEO_MODELS.find((item) => item.key === modelKey)
);

/** 选中的模型（自定义时返回 null） */
export const currentDoubaoModel = (config: DoubaoConfig): DoubaoVideoModel | null => (
  config.modelKey === DOUBAO_CUSTOM_MODEL ? null : (findDoubaoModel(config.modelKey) || null)
);

/** 真正提交的 operation.use_model */
export const resolveDoubaoModelId = (config: DoubaoConfig = getDoubaoConfig()): string => {
  if (config.modelKey === DOUBAO_CUSTOM_MODEL) return config.customModel.trim();
  const override = config.modelOverrides?.[config.modelKey];
  if (override && override.trim()) return override.trim();
  return config.modelKey;
};

/** use_model（或模型 key）→ 界面名称 */
export const doubaoModelLabel = (idOrKey: string): string => {
  if (!idOrKey) return '豆包视频';
  const hit = DOUBAO_VIDEO_MODELS.find((item) => item.key === idOrKey);
  return hit ? hit.label : idOrKey;
};

/** 参数合法化：时长按模型区间夹紧，清晰度不支持就落到该模型可用值 */
export const normalizeDoubaoParams = (config: DoubaoConfig): DoubaoConfig => {
  const model = currentDoubaoModel(config);
  if (!model) {
    return { ...config, duration: clampNumber(config.duration, DEFAULT_DOUBAO_CONFIG.duration, 1, 60) };
  }
  const duration = clampNumber(config.duration, model.minDuration, model.minDuration, model.maxDuration);
  const resolution = model.resolutions.includes(config.resolution)
    ? config.resolution
    : (model.resolutions[0] || '');
  return { ...config, duration, resolution };
};

export const getDoubaoConfig = (): DoubaoConfig => {
  try {
    let raw = localStorage.getItem(STORAGE_KEY);
    let fromLegacy = false;
    if (!raw) {
      for (const key of LEGACY_KEYS) {
        const legacy = localStorage.getItem(key);
        if (legacy) { raw = legacy; fromLegacy = true; break; }
      }
    }
    if (!raw) return { ...DEFAULT_DOUBAO_CONFIG };
    const parsed = JSON.parse(raw) as Partial<DoubaoConfig> & { model?: string; resolutionKey?: string };
    let modelKey = String(parsed.modelKey || '');
    if (fromLegacy) {
      // v2：连字符 key；v1：直接是 use_model
      modelKey = LEGACY_MODEL_KEYS[modelKey] || modelKey;
      if (!findDoubaoModel(modelKey)) {
        const byUseModel = String(parsed.model || '');
        modelKey = findDoubaoModel(byUseModel) ? byUseModel : DEFAULT_DOUBAO_CONFIG.modelKey;
      }
    }
    if (!findDoubaoModel(modelKey) && modelKey !== DOUBAO_CUSTOM_MODEL) {
      modelKey = DEFAULT_DOUBAO_CONFIG.modelKey;
    }
    const merged: DoubaoConfig = {
      enabled: Boolean(parsed.enabled),
      accountId: String(parsed.accountId || ''),
      modelKey,
      customModel: String(parsed.customModel || ''),
      ratio: String(parsed.ratio || DEFAULT_DOUBAO_CONFIG.ratio),
      duration: clampNumber(parsed.duration, DEFAULT_DOUBAO_CONFIG.duration, 1, 60),
      resolution: parsed.resolution === undefined ? DEFAULT_DOUBAO_CONFIG.resolution : String(parsed.resolution),
      maxImages: clampNumber(parsed.maxImages, DEFAULT_DOUBAO_CONFIG.maxImages, 0, 20),
      timeoutSec: clampNumber(parsed.timeoutSec, DEFAULT_DOUBAO_CONFIG.timeoutSec, 60, 3600),
      modelOverrides: (parsed.modelOverrides && typeof parsed.modelOverrides === 'object')
        ? Object.fromEntries(Object.entries(parsed.modelOverrides).map(([k, v]) => [k, String(v ?? '')]))
        : {},
    };
    return normalizeDoubaoParams(merged);
  } catch {
    return { ...DEFAULT_DOUBAO_CONFIG };
  }
};

export const saveDoubaoConfig = (patch: Partial<DoubaoConfig>): DoubaoConfig => {
  const next = normalizeDoubaoParams({ ...getDoubaoConfig(), ...patch });
  next.maxImages = clampNumber(next.maxImages, DEFAULT_DOUBAO_CONFIG.maxImages, 0, 20);
  next.timeoutSec = clampNumber(next.timeoutSec, DEFAULT_DOUBAO_CONFIG.timeoutSec, 60, 3600);
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  return next;
};

/** 比例 → 画布节点宽高（auto 按竖屏兜底；豆包会按 video_param.ratio 自行调整） */
export const doubaoCanvasSize = (ratio: string): { width: number; height: number } => {
  switch (ratio) {
    case '16:9': return { width: 2560, height: 1440 };
    case '1:1': return { width: 2048, height: 2048 };
    case '4:3': return { width: 2304, height: 1728 };
    case '3:4': return { width: 1728, height: 2304 };
    case '21:9': return { width: 2560, height: 1080 };
    case '9:16':
    case 'auto':
    default: return { width: 1440, height: 2560 };
  }
};

export const DOUBAO_CONFIG_STORAGE_KEY = STORAGE_KEY;
