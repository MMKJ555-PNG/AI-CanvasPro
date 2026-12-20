import * as React from 'react';
import { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Spin, Empty, Modal, Input, Tooltip, Popover, Checkbox } from 'antd';
import { Select } from '../components/common/GlassSelect';
import WorkspaceSceneList from '../components/workspace/WorkspaceSceneList';
import { Button, GlassChoiceGroup, GlassControl, Switch, Slider, LensTabs } from '../components/common/LiquidGlass';
import { appMessage as message } from '../utils/antdApp';
import {
  UserOutlined, PictureOutlined, ArrowLeftOutlined, PlayCircleOutlined,
  PlusOutlined, DeleteOutlined, ThunderboltOutlined, BulbOutlined, UploadOutlined,
  EyeOutlined, FileTextOutlined,
  ApiOutlined, VideoCameraOutlined, UpOutlined, DownOutlined, DownloadOutlined, CloseCircleOutlined,
  SunOutlined, MoonOutlined, SoundOutlined, SafetyCertificateOutlined,
  SettingOutlined, FontSizeOutlined, FolderOpenOutlined,
  RightOutlined, InfoCircleOutlined, AppstoreAddOutlined,
} from '@ant-design/icons';
import { useParams, useNavigate } from 'react-router-dom';
import { mergeSceneText, mergeSceneSection, parseSceneSections } from '../utils/sceneTextMerge';
import { useRecoilState, useSetRecoilState } from 'recoil';
import { currentProjectState, characterListState } from '../store/projectStore';
import { useThemeMode } from '../store/themeStore';
import { getProject, saveProject, getAllCharacters, getAllStyles, getAllPromptTemplates } from '../services/database';
import { migrateOldMediaData, getMedia } from '../services/mediaService';
import { blobToBase64, imageSourceToBlob } from '../utils/imageUtils';
import {
  describeSaveResult,
  getWorkspaceDownloadMeta,
  openWorkspaceDownloadDir,
  pickWorkspaceDownloadDir,
  resetWorkspaceDownloadDir,
  saveImageToWorkspace,
  saveToWorkspace,
  setWorkspaceDownloadAutoOpen,
  type WorkspaceDownloadMeta,
} from '../services/downloadCenter';
import CharacterSelectCard from '../components/workspace/CharacterSelectCard';
import VoiceManagerModal from '../components/workspace/VoiceManagerModal';
import DeclarationModal from '../components/workspace/DeclarationModal';
import PreviewStage from '../components/workspace/PreviewStage';
import PreviewTaskRail, { type PreviewTaskItem } from '../components/workspace/PreviewTaskRail';
import MaterialLibraryPanel from '../components/workspace/MaterialLibraryPanel';
import BatchGenerateModal from '../components/workspace/BatchGenerateModal';
import { GenerationQueue, type GenerationQueueState } from '../services/generationQueue';
import { DOUBAO_FAST_MODEL_ID } from '../services/doubaoFastVideo';
import { generateCanvasVideo, toPlayableSrc, MAX_CANVAS_IMAGES, logDoubaoDiag } from '../services/doubaoCanvasVideo';
import {
  type DoubaoConfig, getDoubaoConfig, resolveDoubaoModelId, doubaoModelLabel,
} from '../services/doubaoConfig';
import DoubaoConfigModal from '../components/workspace/DoubaoConfigModal';
import { toPlayableVideoSrc } from '../services/videoCache';
import { listDoubaoAccounts, syncAccountsFromDisk } from '../services/doubaoAccounts';
import { getSceneAccount, getSceneAccountMap, setSceneAccount } from '../services/doubaoSceneAccounts';
import { Project, Scene, Style, GenerationMode, Character, PromptTemplate, ApiProvider, VoiceCard } from '../types';
import { matchVoiceCards, sanitizeVoiceCards, ensureVoicePromptsInResult, countEnabledVoiceCards } from '../utils/voicePrompt';
import { IMAGE_PARAMS_APPLIED_EVENT, getActiveImageParams, toWorkspaceRatio } from '../services/imageParamProfiles';
import {
  buildModelGroups, countModels, findProviderForModel, parseModelValue, toSelectedModelValue,
} from '../utils/modelCatalog';
import {
  prependDeclaration, hasInjectedDeclaration, AI_GENERATION_DECLARATION, DECLARATION_CUSTOM_STORAGE_KEY,
} from '../utils/declarationPrompt';
import { aiService } from '../services/aiService';
import { loadApiProviders } from '../services/secureStorage';
import styles from './Workspace.module.css';

export type GridMode = 4 | 6 | 9;
type PreviewMode = 'image' | 'video';
const previewOptions = [{ value: 'image', label: '图片' }, { value: 'video', label: '视频' }];
type PromptSource = 'system' | 'user';

interface TaskHistoryItem {
  stage?: string;
  detail?: string;
  /** 该任务是否带参考素材（决定预览流程是否显示「上传素材」步骤） */
  withImages?: boolean;
  id: string; type: 'image' | 'video'; url: string; sceneId: string;
  createdAt: string; prompt: string; model?: string; status?: 'generating' | 'completed' | 'failed';
  progress?: number;
  error?: string;
}

interface PromptRuntimeState {
  sceneId: string | null;
  mode: PreviewMode;
  value: string;
  source: PromptSource;
}

interface PreviewDisplayState {
  sceneId: string | null;
  mode: PreviewMode;
  kind: 'image' | 'video' | 'empty';
  src?: string;
}

const TEMPLATE_TYPE_LABELS: Record<string, string> = { image: '图片模板', video: '视频模板', director: '导演模板', storyboard: '故事板模板', voice: '音色模板' };
const TEMPLATE_TYPE_ICONS: Record<string, React.ReactNode> = { image: <PictureOutlined />, video: <PlayCircleOutlined />, director: <BulbOutlined />, storyboard: <FileTextOutlined />, voice: <SoundOutlined /> };
const IMAGE_RATIOS = ['1:1 方形', '3:2 标准', '4:3 经典', '16:9 宽屏', '9:16 竖屏', '2:3 肖像', '3:4', '21:9 超宽'];
const VIDEO_DURATIONS_ALL = [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,20,30,60];
const VIDEO_QUALITIES_ALL = ['480p 标清','540p','720p 高清','1080p 全高清'];
const VIDEO_MODEL_PRESETS: Record<string, { durations: number[]; qualities: string[] }> = {
  'doubao-seedance-2.0': { durations: [5,6,7,8,9,10,11,12,13,14,15], qualities: ['480p','720p','1080p'] },
  'viduq3': { durations: [5,8,10,16], qualities: ['540p','720p 高清','1080p 全高清'] },
  'veo-3': { durations: [5,8,10], qualities: ['720p 高清','1080p 全高清'] },
  'veo-2': { durations: [5,8], qualities: ['720p 高清','1080p 全高清'] },
  'sora-2': { durations: [5,10,15], qualities: ['480p 标清','720p 高清','1080p 全高清'] },
  'kling': { durations: [5,10], qualities: ['720p 高清','1080p 全高清'] },
  'grok-video-3': { durations: [5,8,10], qualities: ['720P','1080P'] },
};
const VIDEO_QUALITY_OPTIONS = Array.from(new Set([
  ...VIDEO_QUALITIES_ALL,
  ...Object.values(VIDEO_MODEL_PRESETS).flatMap(preset => preset.qualities),
]));
const IMAGE_SIZE_OPTIONS = [
  { label: '1K 标准', value: '1K' },
  { label: '2K 高清', value: '2K' },
  { label: '4K 超清', value: '4K' },
];
const IMAGE_QUALITY_LEVEL_OPTIONS = [
  { label: 'auto 自动', value: 'auto' },
  { label: 'low 低质量', value: 'low' },
  { label: 'medium 标准', value: 'medium' },
  { label: 'high 高质量', value: 'high' },
];
const getVideoPreset = (modelId: string | undefined) => {
  if (!modelId) return { durations: [5,8,10], qualities: ['720p 高清','1080p 全高清'] };
  for (const [key, preset] of Object.entries(VIDEO_MODEL_PRESETS)) if (modelId.toLowerCase().includes(key)) return preset;
  return { durations: [5,8,10], qualities: ['720p 高清','1080p 全高清'] };
};
/** 比例胶囊里的小示意框尺寸：按比例缩放到 18px 以内，保证一排胶囊对齐 */
const ratioPreviewSize = (ratio: string) => {
  const [w, h] = ratio.split(':').map(value => Number(value) || 1);
  const scale = 18 / Math.max(w, h);
  return { width: Math.max(6, Math.round(w * scale)), height: Math.max(6, Math.round(h * scale)) };
};

// 视频地址统一成字符串数组：兼容历史数据里 videos 被写成对象/字符串的情况
const normalizeVideoUrls = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }
  if (typeof value === 'string' && value.trim()) return [value.trim()];
  return [];
};

// 豆包内置通道已从「API 视频模型选择器」里解绑：它有自己的配置弹窗（DoubaoConfigModal），
// 这里只保留「已保存的平台列表」，不再往 providers 里塞内置平台。
const normalizeProviders = (list: ApiProvider[]): ApiProvider[] => list.filter(p => p.enabled !== false);

interface WorkspacePlatformModelSelection {
  imageModel?: string;
  videoModel?: string;
  textModel?: string;
}

interface WorkspacePersistedStateData {
  selectedStyleId?: string;
  generationMode: GenerationMode;
  selectedImageTemplateId?: string;
  selectedVideoTemplateId?: string;
  selectedDirectorTemplateId?: string;
  selectedStoryboardTemplateId?: string;
  selectedVoiceTemplateId?: string;
  selPlatformId?: string;
  selImageModel?: string;
  selVideoModel?: string;
  selTextModel?: string;
  /** 模型 → 所属平台（用于跨平台选择后精确还原） */
  modelProviderMap?: Record<string, string>;
  imageRatio: string;
  videoDuration: number;
  videoQuality: string;
  imageQuality: string;
  imageQualityLevel: string;
  platformSelections: Record<string, WorkspacePlatformModelSelection>;
}

interface WorkspacePersistedStateEnvelope {
  version: number;
  updatedAt: number;
  data: WorkspacePersistedStateData;
}

const WORKSPACE_PERSIST_KEY = 'workspace_right_panel_state';
const WORKSPACE_PERSIST_VERSION = 2;
const DEFAULT_WORKSPACE_PERSISTED_STATE: WorkspacePersistedStateData = {
  generationMode: 'image-to-video',
  imageRatio: '16:9 宽屏',
  videoDuration: 5,
  videoQuality: '1080p 全高清',
  imageQuality: '2K',
  imageQualityLevel: 'auto',
  platformSelections: {},
};
const LEGACY_WORKSPACE_KEYS = [
  'workspace_selected_style',
  'workspace_generation_mode',
  'workspace_image_template',
  'workspace_video_template_id',
  'workspace_director_template_id',
  'ws_platform_id',
  'ws_prev_platform',
  'ws_image_model',
  'ws_video_model',
  'ws_text_model',
  'ws_image_ratio',
  'ws_video_duration',
  'ws_video_quality',
];

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const safeLocalStorageGet = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    console.warn(`[workspace-persist] failed to read localStorage key "${key}"`, error);
    return null;
  }
};

const safeLocalStorageRemove = (key: string) => {
  try {
    localStorage.removeItem(key);
  } catch (error) {
    console.warn(`[workspace-persist] failed to remove localStorage key "${key}"`, error);
  }
};

const safeLocalStorageSet = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`[workspace-persist] failed to write localStorage key "${key}"`, error);
  }
};

const sanitizeOptionalString = (value: unknown): string | undefined => (
  typeof value === 'string' && value.trim() ? value : undefined
);

const sanitizeGenerationMode = (value: unknown): GenerationMode => (
  value === 'text-to-video' || value === 'image-to-video' ? value : DEFAULT_WORKSPACE_PERSISTED_STATE.generationMode
);

const sanitizeImageRatio = (value: unknown): string => (
  typeof value === 'string' && IMAGE_RATIOS.includes(value) ? value : DEFAULT_WORKSPACE_PERSISTED_STATE.imageRatio
);

const sanitizeVideoDuration = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  return VIDEO_DURATIONS_ALL.includes(parsed) ? parsed : DEFAULT_WORKSPACE_PERSISTED_STATE.videoDuration;
};

const sanitizeVideoQuality = (value: unknown): string => (
  typeof value === 'string' && VIDEO_QUALITY_OPTIONS.includes(value) ? value : DEFAULT_WORKSPACE_PERSISTED_STATE.videoQuality
);

const sanitizeImageQuality = (value: unknown): string => (
  typeof value === 'string' && IMAGE_SIZE_OPTIONS.map(o => o.value).includes(value) ? value : DEFAULT_WORKSPACE_PERSISTED_STATE.imageQuality
);

const sanitizeImageQualityLevel = (value: unknown): string => (
  typeof value === 'string' && IMAGE_QUALITY_LEVEL_OPTIONS.map(o => o.value).includes(value) ? value : DEFAULT_WORKSPACE_PERSISTED_STATE.imageQualityLevel!
);

/** 模型 → 平台映射清洗 */
const sanitizeModelProviderMap = (value: unknown): Record<string, string> => {
  if (!isRecord(value)) return {};
  const next: Record<string, string> = {};
  Object.entries(value).forEach(([modelId, providerId]) => {
    if (typeof modelId !== 'string' || !modelId) return;
    if (typeof providerId !== 'string' || !providerId) return;
    next[modelId] = providerId;
  });
  return next;
};

const sanitizePlatformSelections = (value: unknown): Record<string, WorkspacePlatformModelSelection> => {
  if (!isRecord(value)) return {};
  const next: Record<string, WorkspacePlatformModelSelection> = {};
  Object.entries(value).forEach(([platformId, selection]) => {
    if (!platformId || !isRecord(selection)) return;
    next[platformId] = {
      imageModel: sanitizeOptionalString(selection.imageModel),
      videoModel: sanitizeOptionalString(selection.videoModel),
      textModel: sanitizeOptionalString(selection.textModel),
    };
  });
  return next;
};

type WorkspacePersistedStateInput = Partial<Record<keyof WorkspacePersistedStateData, unknown>>;

const normalizeWorkspacePersistedState = (value: WorkspacePersistedStateInput | undefined): WorkspacePersistedStateData => ({
  selectedStyleId: sanitizeOptionalString(value?.selectedStyleId),
  generationMode: sanitizeGenerationMode(value?.generationMode),
  selectedImageTemplateId: sanitizeOptionalString(value?.selectedImageTemplateId),
  selectedVideoTemplateId: sanitizeOptionalString(value?.selectedVideoTemplateId),
  selectedDirectorTemplateId: sanitizeOptionalString(value?.selectedDirectorTemplateId),
  selectedStoryboardTemplateId: sanitizeOptionalString(value?.selectedStoryboardTemplateId),
  selectedVoiceTemplateId: sanitizeOptionalString(value?.selectedVoiceTemplateId),
  selPlatformId: sanitizeOptionalString(value?.selPlatformId),
  selImageModel: sanitizeOptionalString(value?.selImageModel),
  selVideoModel: sanitizeOptionalString(value?.selVideoModel),
  selTextModel: sanitizeOptionalString(value?.selTextModel),
  modelProviderMap: sanitizeModelProviderMap(value?.modelProviderMap),
  imageRatio: sanitizeImageRatio(value?.imageRatio),
  videoDuration: sanitizeVideoDuration(value?.videoDuration),
  videoQuality: sanitizeVideoQuality(value?.videoQuality),
  imageQuality: sanitizeImageQuality(value?.imageQuality),
  imageQualityLevel: sanitizeImageQualityLevel(value?.imageQualityLevel),
  platformSelections: sanitizePlatformSelections(value?.platformSelections),
});

const readLegacyPlatformSelections = (): Record<string, WorkspacePlatformModelSelection> => {
  const next: Record<string, WorkspacePlatformModelSelection> = {};
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key) continue;
      const match = key.match(/^ws_(img|vid|txt)_(.+)$/);
      if (!match) continue;
      const [, type, platformId] = match;
      const value = sanitizeOptionalString(localStorage.getItem(key));
      if (!value) continue;
      next[platformId] = next[platformId] || {};
      if (type === 'img') next[platformId].imageModel = value;
      if (type === 'vid') next[platformId].videoModel = value;
      if (type === 'txt') next[platformId].textModel = value;
    }
  } catch (error) {
    console.warn('[workspace-persist] failed to scan legacy platform selections', error);
  }
  return next;
};

const readLegacyWorkspacePersistedState = (): WorkspacePersistedStateData => {
  const next = normalizeWorkspacePersistedState({
    selectedStyleId: safeLocalStorageGet('workspace_selected_style') || undefined,
    generationMode: safeLocalStorageGet('workspace_generation_mode') || undefined,
    selectedImageTemplateId: safeLocalStorageGet('workspace_image_template') || undefined,
    selectedVideoTemplateId: safeLocalStorageGet('workspace_video_template_id') || undefined,
    selectedDirectorTemplateId: safeLocalStorageGet('workspace_director_template_id') || undefined,
    selectedVoiceTemplateId: safeLocalStorageGet('workspace_voice_template_id') || undefined,
    selPlatformId: safeLocalStorageGet('ws_platform_id') || undefined,
    selImageModel: safeLocalStorageGet('ws_image_model') || undefined,
    selVideoModel: safeLocalStorageGet('ws_video_model') || undefined,
    selTextModel: safeLocalStorageGet('ws_text_model') || undefined,
    imageRatio: safeLocalStorageGet('ws_image_ratio') || undefined,
    videoDuration: safeLocalStorageGet('ws_video_duration') || undefined,
    videoQuality: safeLocalStorageGet('ws_video_quality') || undefined,
    platformSelections: readLegacyPlatformSelections(),
  });
  if (next.selPlatformId) {
    next.platformSelections[next.selPlatformId] = {
      imageModel: next.selImageModel,
      videoModel: next.selVideoModel,
      textModel: next.selTextModel,
    };
  }
  return next;
};

const migrateWorkspacePersistedState = (raw: unknown): WorkspacePersistedStateData | null => {
  if (!isRecord(raw)) return null;
  if ('data' in raw && isRecord(raw.data)) {
    const version = typeof raw.version === 'number' ? raw.version : 0;
    if (version <= WORKSPACE_PERSIST_VERSION) {
      return normalizeWorkspacePersistedState(raw.data as WorkspacePersistedStateInput);
    }
  }
  return normalizeWorkspacePersistedState(raw as WorkspacePersistedStateInput);
};

const loadWorkspacePersistedState = (): WorkspacePersistedStateData => {
  const saved = safeLocalStorageGet(WORKSPACE_PERSIST_KEY);
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      const migrated = migrateWorkspacePersistedState(parsed);
      if (migrated) return migrated;
    } catch (error) {
      console.warn('[workspace-persist] failed to parse persisted workspace state', error);
    }
  }
  return readLegacyWorkspacePersistedState();
};

const clearLegacyWorkspacePersistedKeys = () => {
  LEGACY_WORKSPACE_KEYS.forEach(safeLocalStorageRemove);
  try {
    const keysToDelete: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && /^ws_(img|vid|txt)_.+$/.test(key)) keysToDelete.push(key);
    }
    keysToDelete.forEach(safeLocalStorageRemove);
  } catch (error) {
    console.warn('[workspace-persist] failed to clear legacy workspace keys', error);
  }
};

const saveWorkspacePersistedState = (state: WorkspacePersistedStateData): boolean => {
  const payload: WorkspacePersistedStateEnvelope = {
    version: WORKSPACE_PERSIST_VERSION,
    updatedAt: Date.now(),
    data: normalizeWorkspacePersistedState(state),
  };
  try {
    localStorage.setItem(WORKSPACE_PERSIST_KEY, JSON.stringify(payload));
    clearLegacyWorkspacePersistedKeys();
    return true;
  } catch (error) {
    console.warn('[workspace-persist] failed to save workspace state', error);
    return false;
  }
};


/**
 * 取某个分镜用于视频生成的提示词（不依赖「当前选中的分镜」）
 * 优先级与单分镜生成保持一致：视频提示词 → 即梦提示词 → 通用提示词
 */
const sceneVideoPromptOf = (scene: Scene | null | undefined): string => {
  if (!scene) return '';
  return String(scene.videoPrompt || scene.jiMengPrompt || scene.prompt || '').trim();
};

/**
 * 取某个分镜的全部参考素材（首帧 + 提示词上方上传图 + 参考图），去重后截到 20 张。
 * 关键：只看传入的分镜对象，绝不读 activeScene —— 批量生成时切分镜也不会串素材。
 */
const collectSceneVideoSources = (scene: Scene | null | undefined): string[] => {
  if (!scene) return [];
  const firstFrame = scene.useKeyFrameAsVideoFirstFrame ? scene.images?.keyFrame : undefined;
  const seen = new Set<string>();
  const list: string[] = [];
  [firstFrame, ...(scene.uploadedImages || []), ...(scene.videoReferenceImages || [])].forEach((item) => {
    const value = String(item || '').trim();
    if (!value || seen.has(value)) return;
    seen.add(value);
    list.push(value);
  });
  return list.slice(0, MAX_CANVAS_IMAGES);
};

const Workspace: React.FC = () => {
  const { projectId } = useParams<{ projectId: string }>();
  const navigate = useNavigate();
  const [project, setProject] = useRecoilState(currentProjectState);
  const setCharacters = useSetRecoilState(characterListState);
  const [currentTheme, toggleTheme] = useThemeMode();
  const initialWorkspacePersistedState = useMemo(() => loadWorkspacePersistedState(), []);
  const [loading, setLoading] = useState(true);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [templatesLoaded, setTemplatesLoaded] = useState(false);
  const projectRef = useRef<Project | null>(null);
  const lastWrite = useRef<{ project: Project; result: Promise<boolean> } | null>(null);
  const workspacePersistRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [styleList, setStyleList] = useState<Style[]>([]);
  const [selectedStyleId, setSelectedStyleId] = useState<string | undefined>(() => initialWorkspacePersistedState.selectedStyleId);
  const { generationMode } = initialWorkspacePersistedState;
  const [promptTemplates, setPromptTemplates] = useState<PromptTemplate[]>([]);
  const [selectedImageTemplateId, setSelectedImageTemplateId] = useState<string | undefined>(() => initialWorkspacePersistedState.selectedImageTemplateId);
  const [selectedVideoTemplateId, setSelectedVideoTemplateId] = useState<string | undefined>(() => initialWorkspacePersistedState.selectedVideoTemplateId);
  const [selectedDirectorTemplateId, setSelectedDirectorTemplateId] = useState<string | undefined>(() => initialWorkspacePersistedState.selectedDirectorTemplateId);
  const [selectedStoryboardTemplateId, setSelectedStoryboardTemplateId] = useState<string | undefined>(() => initialWorkspacePersistedState.selectedStoryboardTemplateId);
  const [selectedVoiceTemplateId, setSelectedVoiceTemplateId] = useState<string | undefined>(() => initialWorkspacePersistedState.selectedVoiceTemplateId);

  const [characterModalVisible, setCharacterModalVisible] = useState(false);
  const [characters, setCharactersLocal] = useState<Character[]>([]);
  const [selectedCharacterIds, setSelectedCharacterIds] = useState<string[]>([]);
  const [voiceModalVisible, setVoiceModalVisible] = useState(false);
  const [declarationModalOpen, setDeclarationModalOpen] = useState(false);
  // 自定义声明内容：右键「添加声明」编辑，保存在本地，下次左键直接使用
  const [customDeclaration, setCustomDeclaration] = useState<string>(() => safeLocalStorageGet(DECLARATION_CUSTOM_STORAGE_KEY) || '');

  const [activeSceneId, setActiveSceneId] = useState<string | null>(null);
  const [previewMode, setPreviewMode] = useState<PreviewMode>('image');
  const activeSceneIdRef = useRef<string | null>(null);
  const previewModeRef = useRef<PreviewMode>('image');
  const [promptText, setPromptText] = useState('');
  const promptRef = useRef(promptText);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  // 输入框排版（字体 / 字号 / 字间距 / 行距）
  const [typoOpen, setTypoOpen] = useState(false);
  const [typo, setTypo] = useState<{ font: string; size: number; letter: number; line: number }>(() => {
    try {
      const raw = localStorage.getItem('ws_typo_settings');
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        const FONT_VALUES = [
          '',
          "'寒蝉全圆体', 'Chill Round Gothic', 'ChillRoundGothic', 'YouYuan', 'Microsoft YaHei', sans-serif",
          "'苹方-圆', 'PingFang SC Rounded', 'PingFang SC', 'Microsoft YaHei', sans-serif",
          "DengXian, 'Microsoft YaHei', sans-serif",
          "Georgia, 'Times New Roman', serif",
        ];
        return {
          font: FONT_VALUES.includes(String(parsed.font || '')) ? String(parsed.font || '') : '',
          size: Number(parsed.size) || 13,
          letter: Number.isFinite(Number(parsed.letter)) ? Number(parsed.letter) : 0,
          line: Number(parsed.line) || 1.7,
        };
      }
    } catch { /* ignore */ }
    return { font: '', size: 13, letter: 0, line: 1.7 };
  });
  const updateTypo = useCallback((patch: Partial<typeof typo>) => {
    setTypo(prev => {
      const next = { ...prev, ...patch };
      try { localStorage.setItem('ws_typo_settings', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const setPrompt = (v: string) => { promptRef.current = v; setPromptText(v); };
  const [promptExpanded, setPromptExpanded] = useState(() => safeLocalStorageGet('ws_prompt_expanded') === 'true');
  // 生成任务并发：每个任务一张卡片，activeTaskId 决定预览区显示哪一张
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  // 素材库弹窗（输入框左上角「素材」按钮 → 向上弹出）
  const [materialPanelOpen, setMaterialPanelOpen] = useState(false);
  // 批量生成：队列 + 弹窗状态
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<GenerationQueueState | null>(null);
  const batchQueueRef = useRef<GenerationQueue | null>(null);
  /** 指向最新的 savePrompt（批量开始前把输入框里的提示词落盘，避免用到旧文案） */
  const savePromptRunnerRef = useRef<((immediate?: boolean) => void) | null>(null);
  const [inferLoading, setInferLoading] = useState(false);
  const [directorLoading, setDirectorLoading] = useState(false);
  const [storyboardLoading, setStoryboardLoading] = useState(false);
  const [directorPreviewOpen, setDirectorPreviewOpen] = useState(false);
  const [directorResult, setDirectorResult] = useState('');
  const [controlModalOpen, setControlModalOpen] = useState(false);
  // 工作台下载设置：每个工作台独立保存自己的下载位置
  const [downloadSettingsOpen, setDownloadSettingsOpen] = useState(false);
  const [downloadMeta, setDownloadMeta] = useState<WorkspaceDownloadMeta | null>(null);
  const [downloadMetaLoading, setDownloadMetaLoading] = useState(false);
  const [downloadPicking, setDownloadPicking] = useState(false);
  const [templateSelectOpen, setTemplateSelectOpen] = useState(false);
  const [addConfirmOpen, setAddConfirmOpen] = useState(false);
  const [imageFullPreviewOpen, setImageFullPreviewOpen] = useState(false);
  const [referenceManagerOpen, setReferenceManagerOpen] = useState(false);
  const [referencePreviewImage, setReferencePreviewImage] = useState<string | null>(null);
  const [referenceDeleteTarget, setReferenceDeleteTarget] = useState<{ sceneId: string; index: number } | null>(null);
  const [referenceSaving, setReferenceSaving] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [promptStatus, setPromptStatus] = useState<'idle' | 'editing' | 'saving' | 'saved' | 'ai_preview' | 'error'>('idle');
  const savePromptRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const promptRuntimeRef = useRef<PromptRuntimeState>({ sceneId: null, mode: 'image', value: '', source: 'system' });

  // 模型关联
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [selPlatformId, setSelPlatformId] = useState<string | undefined>(() => initialWorkspacePersistedState.selPlatformId);
  const [platformSelections, setPlatformSelections] = useState<Record<string, WorkspacePlatformModelSelection>>(() => initialWorkspacePersistedState.platformSelections);
  // 豆包内置通道：登录态 / 模型 / 参数都在独立弹窗里管理，不再混进 API 模型选择器
  const [modelSettingsOpen, setModelSettingsOpen] = useState(false);
  const [doubaoModalOpen, setDoubaoModalOpen] = useState(false);
  const [doubaoConfig, setDoubaoConfigState] = useState<DoubaoConfig>(() => getDoubaoConfig());
  const doubaoEnabled = doubaoConfig.enabled;
  // 多开账号：任务卡右上角的选择器用（账号改动后靠 tick 触发重渲染）
  const [doubaoAccounts, setDoubaoAccounts] = useState(() => listDoubaoAccounts());
  const [sceneAccountTick, setSceneAccountTick] = useState(0);
  const selectedAccount = useMemo(() => activeSceneId && doubaoAccounts.length
    ? getSceneAccount(activeSceneId) || undefined : undefined, [activeSceneId, doubaoAccounts, sceneAccountTick]);
  useEffect(() => {
    setDoubaoAccounts(listDoubaoAccounts());
    // 打包版首次运行：把磁盘上已有的账号 profile 补回列表
    void syncAccountsFromDisk().then((list) => setDoubaoAccounts(list)).catch(() => undefined);
  }, [doubaoModalOpen]);
  const handleSceneAccountChange = useCallback((sceneId: string, accountId: string) => {
    setSceneAccount(sceneId, accountId);
    setSceneAccountTick((prev) => prev + 1);
    const name = accountId
      ? (listDoubaoAccounts().find((item) => item.id === accountId)?.name || accountId)
      : '默认账号';
    message.success(`该分镜后续生成使用：${name}`);
  }, []);
  const [selImageModel, setSelImageModel] = useState<string | undefined>(() => initialWorkspacePersistedState.selImageModel);
  const [selVideoModel, setSelVideoModel] = useState<string | undefined>(() => initialWorkspacePersistedState.selVideoModel);
  const [selTextModel, setSelTextModel] = useState<string | undefined>(() => initialWorkspacePersistedState.selTextModel);
  // 模型 → 所属平台（跨平台选择：推理/图像/视频可分别来自不同平台）
  const [modelProviderMap, setModelProviderMap] = useState<Record<string, string>>(() => initialWorkspacePersistedState.modelProviderMap || {});
  const [imageRatio, setImageRatio] = useState<string>(() => initialWorkspacePersistedState.imageRatio);
  const [videoDuration, setVideoDuration] = useState<number>(() => initialWorkspacePersistedState.videoDuration);
  const [videoQuality, setVideoQuality] = useState<string>(() => initialWorkspacePersistedState.videoQuality);
  const [imageQuality, setImageQuality] = useState<string>(() => initialWorkspacePersistedState.imageQuality);
  const [imageQualityLevel, setImageQualityLevel] = useState<string>(() => initialWorkspacePersistedState.imageQualityLevel!);
  const inferInFlightRef = useRef(false);
  const directorInFlightRef = useRef(false);
  const storyboardInFlightRef = useRef(false);
  const inferAbortControllerRef = useRef<AbortController | null>(null);
  const directorAbortControllerRef = useRef<AbortController | null>(null);
  const storyboardAbortControllerRef = useRef<AbortController | null>(null);

  // 三大类模型：全部启用平台的模型按平台分组，跨平台直接选择，无需先切换平台
  const imageModelGroups = useMemo(() => buildModelGroups(providers, ['image']), [providers]);
  const videoModelGroups = useMemo(() => buildModelGroups(providers, ['video']), [providers]);
  const textModelGroups = useMemo(() => buildModelGroups(providers, ['text']), [providers]);
  const imageModelCount = useMemo(() => countModels(providers, ['image']), [providers]);
  const videoModelCount = useMemo(() => countModels(providers, ['video']), [providers]);
  const textModelCount = useMemo(() => countModels(providers, ['text']), [providers]);

  // 预览任务只在本次会话中有效。
  const [taskHistory, setTaskHistory] = useState<TaskHistoryItem[]>([]);
  const hasTasks = taskHistory.length > 0;

  /** 选择模型：写入模型 ID 并记住所属平台 */
  const handleSelectModel = useCallback((
    nextValue: string | undefined,
    setter: (modelId: string | undefined) => void,
  ) => {
    const { providerId, modelId } = parseModelValue(nextValue);
    setter(modelId);
    if (providerId && modelId) {
      setModelProviderMap(prev => (prev[modelId] === providerId ? prev : { ...prev, [modelId]: providerId }));
    }
  }, []);
  const getScenePromptField = useCallback((mode: PreviewMode) => (
    mode === 'image' ? 'imagePrompt' : 'videoPrompt'
  ), []);
  useEffect(() => {
    activeSceneIdRef.current = activeSceneId;
  }, [activeSceneId]);
  useEffect(() => {
    previewModeRef.current = previewMode;
  }, [previewMode]);

  // 设置页「应用到生成」：把确认过的比例 / 画质 / 图像模型精确同步到工作台画面参数
  const applyImageParamsProfile = useCallback((detail: {
    aspectRatio?: string; imageSize?: string; quality?: string; model?: string; providerId?: string;
  } | null | undefined) => {
    if (!detail) return;
    if (detail.aspectRatio) setImageRatio(toWorkspaceRatio(detail.aspectRatio));
    if (detail.imageSize) setImageQuality(detail.imageSize);
    if (detail.quality) setImageQualityLevel(detail.quality);
    if (detail.model) setSelImageModel(detail.model);
    if (detail.providerId) setSelPlatformId(detail.providerId);
  }, []);
  useEffect(() => {
    // 挂载时补同步：SPA 内模块缓存导致持久化状态不会重新读取，这里按应用时间戳比对
    const active = getActiveImageParams();
    if (active) {
      const seen = Number(safeLocalStorageGet('ws_image_params_seen') || 0);
      if (active.updatedAt > seen) {
        applyImageParamsProfile(active);
        safeLocalStorageSet('ws_image_params_seen', String(active.updatedAt));
      }
    }
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      applyImageParamsProfile(detail);
      if (detail?.updatedAt) safeLocalStorageSet('ws_image_params_seen', String(detail.updatedAt));
      message.success('已应用图像参数：' + [detail?.aspectRatio, detail?.imageSize].filter(Boolean).join(' · '));
    };
    window.addEventListener(IMAGE_PARAMS_APPLIED_EVENT, handler as EventListener);
    return () => window.removeEventListener(IMAGE_PARAMS_APPLIED_EVENT, handler as EventListener);
  }, [applyImageParamsProfile]);

  const applyPromptRuntimeState = useCallback((value: string, source: PromptSource, sceneId?: string | null, mode?: PreviewMode) => {
    const nextSceneId = sceneId ?? activeSceneIdRef.current;
    const nextMode = mode ?? previewModeRef.current;
    promptRuntimeRef.current = { sceneId: nextSceneId, mode: nextMode, value, source };
    promptRef.current = value;
    setPromptText(prev => prev === value ? prev : value);
    return value;
  }, []);
  const getLatestPromptValue = useCallback(() => {
    const runtime = promptRuntimeRef.current;
    if (runtime.sceneId === activeSceneId && runtime.mode === previewMode) {
      return runtime.value;
    }
    const domValue = promptTextareaRef.current?.value;
    const latest = typeof domValue === 'string' ? domValue : promptRef.current;
    promptRuntimeRef.current = { sceneId: activeSceneId, mode: previewMode, value: latest ?? '', source: 'user' };
    if (latest !== promptRef.current) {
      promptRef.current = latest ?? '';
    }
    return latest ?? '';
  }, [activeSceneId, previewMode]);
  const syncLatestPromptToState = useCallback((source: PromptSource = 'user') => {
    const latest = getLatestPromptValue();
    return applyPromptRuntimeState(latest, source);
  }, [getLatestPromptValue, applyPromptRuntimeState]);
  const clearPendingPromptSave = useCallback(() => {
    if (savePromptRef.current) {
      clearTimeout(savePromptRef.current);
      savePromptRef.current = null;
    }
  }, []);
  const getPromptStatusText = useCallback(() => {
    switch (promptStatus) {
      case 'editing':
        return '编辑中';
      case 'saving':
        return '保存中';
      case 'saved':
        return '已自动保存';
      case 'ai_preview':
        return 'AI结果待确认';
      case 'error':
        return '保存失败';
      default:
        return '已就绪';
    }
  }, [promptStatus]);
  const getPromptStatusClassName = useCallback(() => {
    switch (promptStatus) {
      case 'editing':
        return styles.promptStatusEditing;
      case 'saving':
        return styles.promptStatusSaving;
      case 'saved':
        return styles.promptStatusSaved;
      case 'ai_preview':
        return styles.promptStatusAi;
      case 'error':
        return styles.promptStatusError;
      default:
        return styles.promptStatusIdle;
    }
  }, [promptStatus]);
  const validateGeneratedPromptResult = useCallback((text: string, sourceLabel: '推理' | 'AI导演') => {
    const normalized = (text || '').replace(/\r\n/g, '\n').trim();
    if (!normalized) return { valid: false, normalized: '', error: `${sourceLabel}未返回有效内容` };
    if (!/[A-Za-z0-9\u4e00-\u9fa5]/.test(normalized)) return { valid: false, normalized, error: `${sourceLabel}结果内容异常，请重试` };
    if (/^(抱歉|对不起|无法|不能|error|请求失败|生成失败)/i.test(normalized)) {
      return { valid: false, normalized, error: `${sourceLabel}返回了异常内容，请重试` };
    }
    return { valid: true, normalized };
  }, []);
  const resolveModelConfig = (modelId?: string) => {
    if (!modelId) return { error: '请先在右侧「模型设置」中选择模型' };
    // 跨平台：按模型记录/查找所属平台，推理与图像可来自不同平台
    const p = findProviderForModel(providers, modelId, modelProviderMap[modelId]);
    if (!p) return { error: `模型 "${modelId}" 未关联API平台，请在设置中添加该模型` };
    return { providerId: p.id, apiUrl: p.apiUrl, apiKey: p.apiKey, model: modelId };
  };
  const clearWorkspacePersistTimer = useCallback(() => {
    if (workspacePersistRef.current) {
      clearTimeout(workspacePersistRef.current);
      workspacePersistRef.current = null;
    }
  }, []);
  const workspacePersistedState = useMemo<WorkspacePersistedStateData>(() => normalizeWorkspacePersistedState({
    selectedStyleId,
    generationMode,
    selectedImageTemplateId,
    selectedVideoTemplateId,
    selectedDirectorTemplateId,
    selectedStoryboardTemplateId,
    selectedVoiceTemplateId,
    selPlatformId,
    selImageModel,
    selVideoModel,
    selTextModel,
    modelProviderMap,
    imageRatio,
    videoDuration,
    videoQuality,
    imageQuality,
    imageQualityLevel,
    platformSelections,
  }), [
    selectedStyleId,
    generationMode,
    selectedImageTemplateId,
    selectedVideoTemplateId,
    selectedDirectorTemplateId,
    selectedStoryboardTemplateId,
    selectedVoiceTemplateId,
    selPlatformId,
    selImageModel,
    selVideoModel,
    selTextModel,
    modelProviderMap,
    imageRatio,
    videoDuration,
    videoQuality,
    imageQuality,
    imageQualityLevel,
    platformSelections,
  ]);
  const latestWorkspacePersistedStateRef = useRef(workspacePersistedState);
  useEffect(() => {
    latestWorkspacePersistedStateRef.current = workspacePersistedState;
  }, [workspacePersistedState]);
  const flushWorkspacePersistedState = useCallback(() => {
    clearWorkspacePersistTimer();
    saveWorkspacePersistedState(latestWorkspacePersistedStateRef.current);
  }, [clearWorkspacePersistTimer]);
  // ==================== 工作台下载（每个工作台独立目录） ====================

  const workspaceDownloadId = projectId || project?.id || '';
  const workspaceDownloadName = project?.id === workspaceDownloadId ? project.name : '工作台';

  const loadDownloadMeta = async (): Promise<void> => {
    if (!workspaceDownloadId) {
      setDownloadMeta(null);
      return;
    }
    setDownloadMetaLoading(true);
    try {
      const meta = await getWorkspaceDownloadMeta(workspaceDownloadId, workspaceDownloadName);
      setDownloadMeta(meta);
    } catch (error) {
      console.warn('[workspace] 读取工作台下载设置失败', error);
    } finally {
      setDownloadMetaLoading(false);
    }
  };

  useEffect(() => {
    if (!project?.id || project.id !== projectId) return;
    void loadDownloadMeta();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, project?.id, project?.name]);

  const openDownloadSettings = () => {
    setDownloadSettingsOpen(true);
    void loadDownloadMeta();
  };

  const handlePickDownloadDir = async () => {
    if (!workspaceDownloadId) {
      message.warning('工作台信息缺失，无法设置下载位置');
      return;
    }
    setDownloadPicking(true);
    try {
      const result = await pickWorkspaceDownloadDir(
        workspaceDownloadId,
        workspaceDownloadName,
        downloadMeta?.mode === 'native' ? downloadMeta.dir : '',
      );
      if (result.canceled) return;
      if (!result.ok) {
        message.warning(result.error || '未选择下载文件夹');
        return;
      }
      await loadDownloadMeta();
      message.success(`当前工作台下载位置已更新：${result.dir}`);
    } catch (error: any) {
      message.error(error?.message || '选择下载文件夹失败');
    } finally {
      setDownloadPicking(false);
    }
  };

  const handleOpenDownloadDir = async () => {
    try {
      const opened = await openWorkspaceDownloadDir(workspaceDownloadId, workspaceDownloadName);
      if (!opened) message.warning('当前环境无法直接打开文件夹，请手动前往下载位置');
    } catch (error: any) {
      message.error(error?.message || '打开下载文件夹失败');
    }
  };

  const handleResetDownloadDir = async () => {
    if (!workspaceDownloadId) return;
    try {
      await resetWorkspaceDownloadDir(workspaceDownloadId);
      await loadDownloadMeta();
      message.success('已恢复为当前工作台的默认下载位置');
    } catch (error: any) {
      message.error(error?.message || '恢复默认下载位置失败');
    }
  };

  const handleToggleDownloadAutoOpen = (checked: boolean) => {
    if (!workspaceDownloadId) return;
    setWorkspaceDownloadAutoOpen(workspaceDownloadId, checked);
    setDownloadMeta(prev => (prev ? { ...prev, autoOpen: checked } : prev));
    message.success(checked ? '保存后将自动打开下载文件夹' : '已关闭自动打开下载文件夹');
  };

  // 下载分镜预览图（兼容 Base64/URL，保存到当前工作台的独立下载目录）
  const downloadPreviewImage = async (imageSource: string) => {
    const key = 'preview-download';
    message.loading({ content: '正在保存图片...', key });
    try {
      const cur = projectRef.current;
      const idx = cur ? cur.script.findIndex(s => s.id === activeSceneIdRef.current) : -1;
      const sceneNum = idx >= 0 ? idx + 1 : '';
      const name = `${cur?.name || '分镜'}${sceneNum}_${Date.now()}`;
      const result = await saveImageToWorkspace(
        workspaceDownloadId,
        workspaceDownloadName,
        imageSource,
        name,
      );
      message.success({ content: describeSaveResult(result), key });
    } catch (e: any) {
      message.error({ content: e?.message || '保存失败', key });
    }
  };

  useEffect(() => {
    let cancelled = false;
    getAllPromptTemplates()
      .then(d => { if (!cancelled) setPromptTemplates(d); })
      .catch(() => {})
      .finally(() => { if (!cancelled) setTemplatesLoaded(true); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    projectRef.current = project;
  }, [project]);

  const activeIdx = useMemo(() => project?.script.findIndex(s => s.id === activeSceneId) ?? -1, [project?.script, activeSceneId]);
  const activeScene = project?.script[activeIdx] ?? null;
  const previewImg = activeScene?.images?.keyFrame;
  const previewVid = useMemo(() => normalizeVideoUrls(activeScene?.videos).slice(-1)[0], [activeScene?.videos]);
  const desiredPreview = useMemo<PreviewDisplayState>(() => {
    if (!activeScene) return { sceneId: null, mode: previewMode, kind: 'empty' };
    if (previewMode === 'image') {
      return previewImg
        ? { sceneId: activeScene.id, mode: previewMode, kind: 'image', src: previewImg }
        : { sceneId: activeScene.id, mode: previewMode, kind: 'empty' };
    }
    return previewVid
      ? { sceneId: activeScene.id, mode: previewMode, kind: 'video', src: previewVid }
      : { sceneId: activeScene.id, mode: previewMode, kind: 'empty' };
  }, [activeScene, previewMode, previewImg, previewVid]);
  // 提示词上方上传的图像 + 视频参考图 +（可选）当前分镜首帧：共同构成图生视频素材
  const uploadedImages = useMemo(() => activeScene?.uploadedImages || [], [activeScene]);
  const videoReferenceImages = useMemo(() => activeScene?.videoReferenceImages || [], [activeScene]);
  const videoFirstFrame = useMemo(() => (
    activeScene?.useKeyFrameAsVideoFirstFrame ? activeScene?.images?.keyFrame : undefined
  ), [activeScene]);
  // 去重后的图生视频输入：首帧优先，其次上传素材，最后参考图
  const imageToVideoInputs = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    [videoFirstFrame, ...uploadedImages, ...videoReferenceImages].forEach(item => {
      const value = String(item || '').trim();
      if (!value || seen.has(value)) return;
      seen.add(value);
      list.push(value);
    });
    return list;
  }, [videoFirstFrame, uploadedImages, videoReferenceImages]);
  const autoGenerationMode: GenerationMode = imageToVideoInputs.length > 0 ? 'image-to-video' : 'text-to-video';
  // 当前分镜的全部生成任务（图像 + 视频并发），右侧任务卡与预览区都基于它
  const currentHistory = useMemo(
    () => taskHistory.filter(t => t.sceneId === activeSceneId),
    [taskHistory, activeSceneId],
  );
  /** 任务栏数据：当前分镜的全部任务 + 其它分镜「正在生成」的任务（切分镜不会让运行中的任务消失） */
  const railTasks = useMemo(
    () => taskHistory.filter(t => t.sceneId === activeSceneId || t.status === 'generating'),
    [taskHistory, activeSceneId],
  );
  const sceneTitles = useMemo(() => {
    const map: Record<string, string> = {};
    if (!hasTasks) return map;
    (project?.script || []).forEach((scene, index) => {
      map[scene.id] = scene.sceneName || `分镜 ${index + 1}`;
    });
    return map;
  }, [project?.script, hasTasks]);
  const activeTask = useMemo(
    () => currentHistory.find(t => t.id === activeTaskId) || currentHistory[0] || null,
    [currentHistory, activeTaskId],
  );
  // 预览区内容：优先当前任务卡（含生成中的阶段/文案），否则回落到分镜已保存的画面
  const previewSource = useMemo<{
    kind: 'image' | 'video';
    src?: string;
    generating?: boolean;
    progress?: number;
    taskType?: 'image' | 'video';
    stage?: string;
    detail?: string;
    withImages?: boolean;
    startedAt?: string;
    error?: string;
  }>(() => {
    if (activeTask) {
      if (activeTask.status === 'generating') {
        return {
          kind: activeTask.type,
          generating: true,
          progress: activeTask.progress,
          taskType: activeTask.type,
          stage: activeTask.stage,
          detail: activeTask.detail,
          withImages: activeTask.type === 'video'
            ? Boolean(activeTask.withImages ?? imageToVideoInputs.length)
            : false,
          startedAt: activeTask.createdAt,
        };
      }
      if (activeTask.url) return { kind: activeTask.type, src: activeTask.url, taskType: activeTask.type };
      if (activeTask.status === 'failed') {
        return {
          kind: activeTask.type,
          taskType: activeTask.type,
          error: activeTask.error || (activeTask.type === 'video' ? '视频生成失败' : '图片生成失败'),
        };
      }
    }
    return {
      kind: previewMode,
      src: desiredPreview.kind === 'empty' ? undefined : desiredPreview.src,
      taskType: previewMode,
    };
  }, [activeTask, desiredPreview, previewMode, imageToVideoInputs.length]);
  const runningTaskCount = useMemo(
    () => currentHistory.filter(t => t.status === 'generating').length,
    [currentHistory],
  );

  const isAbortError = (error: unknown) => {
    const messageText = typeof error === 'object' && error && 'message' in error ? String((error as { message?: string }).message || '') : '';
    const nameText = typeof error === 'object' && error && 'name' in error ? String((error as { name?: string }).name || '') : '';
    return nameText === 'AbortError' || /abort/i.test(messageText);
  };
  const cancelInfer = () => { inferAbortControllerRef.current?.abort(); };
  const cancelDirector = () => { directorAbortControllerRef.current?.abort(); };
  const cancelStoryboard = () => { storyboardAbortControllerRef.current?.abort(); };
  const selectedStyle = useMemo(() => styleList.find(s => s.id === selectedStyleId), [styleList, selectedStyleId]);
  const templatesByType = useMemo(() => ({
    image: promptTemplates.filter(t => t.type === 'image'),
    video: promptTemplates.filter(t => t.type === 'video'),
    director: promptTemplates.filter(t => t.type === 'director'),
    storyboard: promptTemplates.filter(t => t.type === 'storyboard'),
    voice: promptTemplates.filter(t => t.type === 'voice'),
  }), [promptTemplates]);
  const selectedImageTemplate = useMemo(() => (
    selectedImageTemplateId ? templatesByType.image.find(t => t.id === selectedImageTemplateId) : undefined
  ), [templatesByType.image, selectedImageTemplateId]);
  const selectedVideoTemplate = useMemo(() => (
    selectedVideoTemplateId ? templatesByType.video.find(t => t.id === selectedVideoTemplateId) : undefined
  ), [templatesByType.video, selectedVideoTemplateId]);
  const selectedDirectorTemplate = useMemo(() => (
    selectedDirectorTemplateId ? templatesByType.director.find(t => t.id === selectedDirectorTemplateId) : undefined
  ), [templatesByType.director, selectedDirectorTemplateId]);
  const selectedStoryboardTemplate = useMemo(() => (
    selectedStoryboardTemplateId ? templatesByType.storyboard.find(t => t.id === selectedStoryboardTemplateId) : undefined
  ), [templatesByType.storyboard, selectedStoryboardTemplateId]);
  const selectedVoiceTemplate = useMemo(() => (
    selectedVoiceTemplateId ? templatesByType.voice.find(t => t.id === selectedVoiceTemplateId) : undefined
  ), [templatesByType.voice, selectedVoiceTemplateId]);
  const toTemplateRef = (template?: Pick<PromptTemplate, 'id' | 'type'>) => (
    template ? { id: template.id, type: template.type } : undefined
  );
  const promptCharCount = useMemo(() => Array.from(promptText || '').length, [promptText]);

  // ==================== 音色卡片（本项目生效，视频推理时按角色名称自动匹配） ====================
  const projectVoiceCards = useMemo(() => sanitizeVoiceCards(project?.voiceCards), [project?.voiceCards]);
  // 匹配源：当前分镜输入框内容（推理时的“分镜视频提示词剧情内容”）
  const voiceMatchText = useMemo(() => (
    (promptText || '').trim()
    || (activeScene?.videoPrompt || '').trim()
    || (activeScene?.prompt || '').trim()
  ), [promptText, activeScene?.id, activeScene?.videoPrompt, activeScene?.prompt]);
  // 上场（enabled !== false）的卡片数量，用于顶栏角标与提示
  const enabledVoiceCardCount = useMemo(
    () => countEnabledVoiceCards(projectVoiceCards),
    [projectVoiceCards],
  );

  // 当前生效的声明内容：自定义过就用自定义，否则用默认声明
  const effectiveDeclaration = useMemo(
    () => (customDeclaration.trim() ? customDeclaration : AI_GENERATION_DECLARATION),
    [customDeclaration],
  );
  // 仅视频模式参与匹配，图片模式不注入音色（下场卡片不参与匹配）
  const matchedVoicePrompts = useMemo(() => (
    previewMode === 'video' ? matchVoiceCards(voiceMatchText, projectVoiceCards) : []
  ), [previewMode, voiceMatchText, projectVoiceCards]);

  const getSelectedTemplateId = (type: string) => type === 'image' ? selectedImageTemplateId : type === 'video' ? selectedVideoTemplateId : type === 'storyboard' ? selectedStoryboardTemplateId : type === 'voice' ? selectedVoiceTemplateId : selectedDirectorTemplateId;
  const setSelectedTemplateId = (type: string, id: string | undefined) => { if (type === 'image') setSelectedImageTemplateId(id); else if (type === 'video') setSelectedVideoTemplateId(id); else if (type === 'storyboard') setSelectedStoryboardTemplateId(id); else if (type === 'voice') setSelectedVoiceTemplateId(id); else setSelectedDirectorTemplateId(id); };
  const getRequiredLibraryTemplate = useCallback((type: 'image' | 'video' | 'director') => {
    if (type === 'image') return selectedImageTemplate;
    if (type === 'video') return selectedVideoTemplate;
    return selectedDirectorTemplate;
  }, [selectedImageTemplate, selectedVideoTemplate, selectedDirectorTemplate]);

  const isDark = currentTheme === 'dark';
  const handleBack = async () => {
    if (activeScene && !(await persistPromptSnapshot()).persisted) return;
    setProject(null);
    navigate('/projects');
  };
  const buildScenePrompt = useCallback((s: Scene | undefined, preferMode?: PreviewMode): string => {
    if (!s) return '';
    const existing = preferMode === 'image' ? s.imagePrompt : preferMode === 'video' ? s.videoPrompt : undefined;
    if (existing?.trim()) return existing;
    // 也尝试从另一个模式的提示词获取
    const alt = preferMode === 'image' ? s.videoPrompt : preferMode === 'video' ? s.imagePrompt : undefined;
    if (alt?.trim()) return alt;
    if (s.prompt?.trim()) return s.prompt;
    if (s.description?.trim()) return s.description;
    return '';
  }, []);

  const addTaskToHistory = useCallback((item: TaskHistoryItem) => {
    setTaskHistory(prev => [item, ...prev]);
  }, []);
  const updateTask = useCallback((id: string, patch: Partial<TaskHistoryItem>) => {
    setTaskHistory(prev => {
      const index = prev.findIndex(task => task.id === id);
      if (index < 0) return prev;
      const next = prev.slice();
      next[index] = { ...prev[index], ...patch };
      return next;
    });
  }, []);

  useEffect(() => {
    if (!projectId) { navigate('/projects'); return; }
    let cancelled = false;
    setLoading(true);
    safeLocalStorageRemove(`ws_tasks_${projectId}`);
    setTaskHistory([]);
    void (async () => {
      try {
        if (!safeLocalStorageGet('media_migration_v1')) {
          try {
            await migrateOldMediaData();
            safeLocalStorageSet('media_migration_v1', 'done');
          } catch { /* 下次启动重试 */ }
        }
        if (cancelled) return;
        // 角色和风格记录已带参考图。缺图时由 getMedia 按需加载，不再复制整个媒体库。
        const [loaded, characters, styles, apiProviders] = await Promise.all([
          getProject(projectId), getAllCharacters(), getAllStyles(), loadApiProviders().catch(() => []),
        ]);
        if (cancelled) return;
        if (!loaded) { message.error('项目不存在'); navigate('/projects'); return; }
        projectRef.current = loaded;
        lastWrite.current = { project: loaded, result: Promise.resolve(true) };
        setProject(loaded);
        setCharacters(characters);
        setCharactersLocal(characters);
        setStyleList(styles);
        setProviders(normalizeProviders(apiProviders));
        setProvidersLoaded(true);
        const savedId = safeLocalStorageGet(`ws_active_${projectId}`);
        const scene = loaded.script.find(item => item.id === savedId) ?? loaded.script[0];
        if (scene) {
          const mode = safeLocalStorageGet(`ws_pmode_${scene.id}`) === 'video' ? 'video' : 'image';
          setActiveSceneId(scene.id);
          setPreviewMode(mode);
          applyPromptRuntimeState(buildScenePrompt(scene, mode), 'system', scene.id, mode);
        }
      } catch {
        if (!cancelled) { message.error('加载失败'); navigate('/projects'); }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      clearPendingPromptSave();
      clearWorkspacePersistTimer();
      lastWrite.current = null;
      setProject(null);
    };
  }, [projectId, buildScenePrompt, applyPromptRuntimeState, clearPendingPromptSave, clearWorkspacePersistTimer, navigate, setProject, setCharacters]);

  useEffect(() => {
    if (!selPlatformId) return;
    setPlatformSelections(prev => {
      const current = prev[selPlatformId];
      const nextSelection: WorkspacePlatformModelSelection = {
        imageModel: selImageModel,
        videoModel: selVideoModel,
        textModel: selTextModel,
      };
      if (
        current?.imageModel === nextSelection.imageModel &&
        current?.videoModel === nextSelection.videoModel &&
        current?.textModel === nextSelection.textModel
      ) {
        return prev;
      }
      return { ...prev, [selPlatformId]: nextSelection };
    });
  }, [selPlatformId, selImageModel, selVideoModel, selTextModel]);
  useEffect(() => {
    if (loading) return;
    if (selectedStyleId && !styleList.some(s => s.id === selectedStyleId)) setSelectedStyleId(undefined);
  }, [loading, styleList, selectedStyleId]);
  useEffect(() => {
    if (!templatesLoaded) return;
    if (selectedImageTemplateId && !selectedImageTemplate) setSelectedImageTemplateId(undefined);
  }, [templatesLoaded, selectedImageTemplateId, selectedImageTemplate]);
  useEffect(() => {
    if (!templatesLoaded) return;
    if (selectedVideoTemplateId && !selectedVideoTemplate) setSelectedVideoTemplateId(undefined);
  }, [templatesLoaded, selectedVideoTemplateId, selectedVideoTemplate]);
  useEffect(() => {
    if (!templatesLoaded) return;
    if (selectedDirectorTemplateId && !selectedDirectorTemplate) setSelectedDirectorTemplateId(undefined);
  }, [templatesLoaded, selectedDirectorTemplateId, selectedDirectorTemplate]);
  useEffect(() => {
    if (!templatesLoaded) return;
    if (selectedStoryboardTemplateId && !selectedStoryboardTemplate) setSelectedStoryboardTemplateId(undefined);
  }, [templatesLoaded, selectedStoryboardTemplateId, selectedStoryboardTemplate]);
  useEffect(() => {
    if (!templatesLoaded) return;
    if (selectedVoiceTemplateId && !selectedVoiceTemplate) setSelectedVoiceTemplateId(undefined);
  }, [templatesLoaded, selectedVoiceTemplateId, selectedVoiceTemplate]);
  useEffect(() => {
    if (!providersLoaded) return;
    const providerMap = new Map(providers.map(provider => [provider.id, provider]));
    setPlatformSelections(prev => {
      let changed = false;
      const next: Record<string, WorkspacePlatformModelSelection> = {};
      Object.entries(prev).forEach(([platformId, selection]) => {
        const provider = providerMap.get(platformId);
        if (!provider) {
          changed = true;
          return;
        }
        const validModelIds = new Set(provider.models.map(model => model.id));
        const sanitizedSelection: WorkspacePlatformModelSelection = {
          imageModel: selection.imageModel && validModelIds.has(selection.imageModel) ? selection.imageModel : undefined,
          videoModel: selection.videoModel && validModelIds.has(selection.videoModel) ? selection.videoModel : undefined,
          textModel: selection.textModel && validModelIds.has(selection.textModel) ? selection.textModel : undefined,
        };
        if (
          sanitizedSelection.imageModel !== selection.imageModel ||
          sanitizedSelection.videoModel !== selection.videoModel ||
          sanitizedSelection.textModel !== selection.textModel
        ) {
          changed = true;
        }
        next[platformId] = sanitizedSelection;
      });
      return changed ? next : prev;
    });
    if (selPlatformId && !providerMap.has(selPlatformId)) {
      setSelPlatformId(undefined);
    }
    // 跨平台校验：模型在任意已启用平台中存在即可
    if (selImageModel && !findProviderForModel(providers, selImageModel, modelProviderMap[selImageModel])) setSelImageModel(undefined);
    if (selVideoModel && !findProviderForModel(providers, selVideoModel, modelProviderMap[selVideoModel])) setSelVideoModel(undefined);
    if (selTextModel && !findProviderForModel(providers, selTextModel, modelProviderMap[selTextModel])) setSelTextModel(undefined);
  }, [providersLoaded, providers, selPlatformId, selImageModel, selVideoModel, selTextModel, modelProviderMap]);
  useEffect(() => {
    clearWorkspacePersistTimer();
    workspacePersistRef.current = setTimeout(() => {
      workspacePersistRef.current = null;
      saveWorkspacePersistedState(latestWorkspacePersistedStateRef.current);
    }, 300);
    return clearWorkspacePersistTimer;
  }, [workspacePersistedState, clearWorkspacePersistTimer]);
  useEffect(() => {
    const handleBeforeUnload = () => {
      flushWorkspacePersistedState();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [flushWorkspacePersistedState]);
  useEffect(() => () => { flushWorkspacePersistedState(); }, [flushWorkspacePersistedState]);

  // idb 的 put 在事务提交后才完成。复用同一版本的保存结果，失败时允许重试。
  const handleUpdateProject = useCallback((project: Project, rollback?: Project) => {
    const next = { ...project, updatedAt: new Date() };
    projectRef.current = next;
    setProject(next);
    const result = saveProject(next).then(() => true, () => {
      if (lastWrite.current?.project === next) {
        lastWrite.current = null;
        // 仅撤销失败的分镜结构操作。保留编辑中的草稿，避免覆盖后续并发提交。
        if (rollback && projectRef.current === next) {
          projectRef.current = rollback;
          setProject(current => current === next ? rollback : current);
        }
      }
      return false;
    });
    lastWrite.current = { project: next, result };
    return result;
  }, [setProject]);
  // 只清理上次会话遗留的 blob: 临时地址（重启后必然失效）；asset/http/data 一律保留
  useEffect(() => {
    if (!projectId || !project) return;
    let cleaned = '';
    try { cleaned = sessionStorage.getItem('ws_preview_temp_cleaned') || ''; } catch { /* ignore */ }
    if (cleaned === '1') return;
    try { sessionStorage.setItem('ws_preview_temp_cleaned', '1'); } catch { /* ignore */ }
    const isDeadBlob = (value?: string) => Boolean(value && value.startsWith('blob:'));
    let changed = false;
    const script = project.script.map(scene => {
      const next: Scene = { ...scene };
      if (isDeadBlob(scene.images?.keyFrame)) {
        next.images = { ...scene.images, keyFrame: undefined };
        changed = true;
      }
      if (scene.videos !== undefined) {
        const videoList = normalizeVideoUrls(scene.videos);
        const kept = videoList.filter(item => !isDeadBlob(item));
        if (kept.length !== videoList.length || !Array.isArray(scene.videos)) {
          next.videos = kept;
          changed = true;
        }
      }
      if ((scene.uploadedImages || []).some(isDeadBlob)) {
        next.uploadedImages = (scene.uploadedImages || []).filter(item => !isDeadBlob(item));
        changed = true;
      }
      if ((scene.videoReferenceImages || []).some(isDeadBlob)) {
        next.videoReferenceImages = (scene.videoReferenceImages || []).filter(item => !isDeadBlob(item));
        changed = true;
      }
      return next;
    });
    if (changed) void handleUpdateProject({ ...project, script });
  }, [projectId, project?.id]);
  // 音色卡片变更：写入当前项目（仅本项目生效）
  const handleVoiceCardsChange = useCallback(async (next: VoiceCard[]) => {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    await handleUpdateProject({ ...currentProject, voiceCards: next });
  }, [handleUpdateProject]);

  const handleUpdateScene = useCallback(async (sid: string, updates: Partial<Scene>) => {
    const current = projectRef.current;
    if (!current) return false;
    const index = current.script.findIndex(scene => scene.id === sid);
    if (index < 0) return false;
    const scene = current.script[index];
    // 输入框失焦和切换分镜经常在同一次点击中连续提交同一份提示词。
    if (lastWrite.current?.project === current &&
        (Object.keys(updates) as (keyof Scene)[]).every(key => Object.is(scene[key], updates[key]))) {
      return lastWrite.current.result;
    }
    const script = current.script.slice();
    script[index] = { ...scene, ...updates };
    return handleUpdateProject({ ...current, script });
  }, [handleUpdateProject]);

  /**
   * 追加一条成片到分镜（并发安全）：
   * 先基于 projectRef 的最新值同步合并，再落盘，避免多个视频同时完成时互相覆盖。
   */
  const appendSceneVideo = useCallback(async (sid: string, url: string) => {
    if (!url) return false;
    const current = projectRef.current?.script.find(s => s.id === sid);
    const list = normalizeVideoUrls(current?.videos);
    const next = [...list.filter(item => item !== url), url];
    return handleUpdateScene(sid, { videos: next, videoStatus: 'completed', status: 'completed' });
  }, [handleUpdateScene]);

  // 老数据兼容：分镜里若还存着豆包 CDN 的 http 直链，预览时自动转成本地缓存地址（可播放、重启不失效）
  useEffect(() => {
    if (!activeScene || previewMode !== 'video') return undefined;
    const stored = normalizeVideoUrls(activeScene.videos).slice(-1)[0];
    if (!stored || !/^https?:\/\//i.test(stored)) return undefined;
    let cancelled = false;
    void (async () => {
      const playable = await toPlayableVideoSrc(stored);
      if (cancelled || !playable || playable === stored) return;
      const current = projectRef.current?.script.find(s => s.id === activeScene.id);
      const list = normalizeVideoUrls(current?.videos).map(item => (item === stored ? playable : item));
      await handleUpdateScene(activeScene.id, { videos: list });
    })();
    return () => { cancelled = true; };
  }, [activeScene?.id, activeScene?.videos, previewMode, handleUpdateScene]);

  const activateScene = useCallback((scene: Scene, mode?: PreviewMode) => {
    const nextMode = mode ?? (safeLocalStorageGet(`ws_pmode_${scene.id}`) === 'video' ? 'video' : 'image');
    setActiveSceneId(scene.id);
    setPreviewMode(nextMode);
    const text = nextMode === 'image' ? scene.imagePrompt : scene.videoPrompt;
    applyPromptRuntimeState(text || buildScenePrompt(scene), 'system', scene.id, nextMode);
    setPromptStatus('idle');
    safeLocalStorageSet(`ws_active_${projectId}`, scene.id);
    if (mode) safeLocalStorageSet(`ws_pmode_${scene.id}`, mode);
  }, [projectId, applyPromptRuntimeState, buildScenePrompt]);
  const handleMergeScene = useCallback(async (sid: string, direction: 'up' | 'down') => {
    const currentProject = projectRef.current;
    if (!currentProject) return;
    const script = currentProject.script || [];
    const index = script.findIndex(s => s.id === sid);
    if (index < 0) return;
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= script.length) {
      message.warning(direction === 'up' ? '已经是第一个分镜，无法向上整合' : '已经是最后一个分镜，无法向下整合');
      return;
    }
    const source = script[index];
    const target = script[targetIndex];
    const str = (v: unknown) => (v == null ? '' : String(v).trim());
    const mergedPrompt = mergeSceneText(str(target.prompt) || str(target.description), str(source.prompt) || str(source.description));
    const sections = parseSceneSections(mergedPrompt).sections;

    const merged: Scene = {
      ...target,
      // 提示词按 场景/角色/动作/对话 分类合并，保证内容落在对应分类后面
      prompt: mergedPrompt,
      imagePrompt: mergeSceneText(str(target.imagePrompt), str(source.imagePrompt)),
      videoPrompt: mergeSceneText(str(target.videoPrompt), str(source.videoPrompt)),
      description: sections['场景'] || mergeSceneSection(str(target.description), str(source.description), '场景'),
      dialogue: sections['对话'] || mergeSceneSection(str(target.dialogue), str(source.dialogue), '对话'),
      narration: sections['旁白'] || mergeSceneSection(str(target.narration), str(source.narration), '旁白'),
      actionDescription: sections['动作'] || mergeSceneSection(str(target.actionDescription), str(source.actionDescription), '动作'),
      character: sections['角色'] || mergeSceneSection(str(target.character), str(source.character), '角色'),
      // 目标没有画面时，继承被整合分镜的画面
      images: (target.images && Object.keys(target.images).length > 0) ? target.images : (source.images || target.images),
      videos: normalizeVideoUrls(target.videos).length > 0
        ? normalizeVideoUrls(target.videos)
        : normalizeVideoUrls(source.videos),
      videoReferenceImages: (target.videoReferenceImages && target.videoReferenceImages.length > 0)
        ? target.videoReferenceImages
        : (source.videoReferenceImages || target.videoReferenceImages),
      selectedCharacterIds: Array.from(new Set([...(target.selectedCharacterIds || []), ...(source.selectedCharacterIds || [])])),
    };

    const nextScript = script.filter((_, i) => i !== index).map((item, order) => {
      const scene = item === target ? merged : item;
      return scene.order === order ? scene : { ...scene, order };
    });

    if (!await handleUpdateProject({ ...currentProject, script: nextScript }, currentProject)) {
      message.error('分镜整合保存失败');
      return;
    }
    if (activeSceneIdRef.current === sid || activeSceneIdRef.current === target.id) {
      activateScene(merged);
    }
    message.success('已将分镜 ' + (index + 1) + ' 整合到分镜 ' + (targetIndex + 1));
  }, [handleUpdateProject, activateScene]);

  /**
   * 添加声明：把声明文案一字不改置顶插入当前分镜输入框，
   * 并在声明末尾补「回车 + 空行」间隙（末尾先回车再空格），原有提示词内容保持不变。
   * @param declarationOverride 右键弹窗中自定义的内容；不传时使用当前生效的声明
   */
  const handleInsertDeclaration = useCallback(async (declarationOverride?: string) => {
    const declaration = (declarationOverride ?? effectiveDeclaration).trim();
    if (!declaration) { message.warning('声明内容为空，请先输入内容'); return false; }
    const scene = projectRef.current?.script.find(s => s.id === activeSceneIdRef.current);
    if (!scene) { message.warning('请先选择一个分镜'); return false; }
    const current = getLatestPromptValue() || '';
    if (hasInjectedDeclaration(current, declaration)) {
      message.info('当前分镜提示词已包含该声明，无需重复添加');
      return false;
    }
    const next = prependDeclaration(current, declaration);
    applyPromptRuntimeState(next, 'user');
    setPromptStatus('editing');
    const saved = await handleUpdateScene(scene.id, { [getScenePromptField(previewModeRef.current)]: next } as any);
    if (!saved) { setPromptStatus('error'); message.error('声明已插入，但保存失败，请重试'); return false; }
    setPromptStatus('saved');
    message.success('声明已置顶插入当前分镜提示词');
    return true;
  }, [effectiveDeclaration, getLatestPromptValue, applyPromptRuntimeState, handleUpdateScene, getScenePromptField]);

  /** 保存自定义声明并立即插入当前分镜 */
  const handleSubmitDeclaration = useCallback((text: string) => {
    const normalized = text.trim();
    setDeclarationModalOpen(false);
    if (!normalized) { message.warning('声明内容不能为空'); return; }
    if (normalized === AI_GENERATION_DECLARATION.trim()) {
      setCustomDeclaration('');
      safeLocalStorageRemove(DECLARATION_CUSTOM_STORAGE_KEY);
    } else {
      setCustomDeclaration(normalized);
      safeLocalStorageSet(DECLARATION_CUSTOM_STORAGE_KEY, normalized);
    }
    void handleInsertDeclaration(normalized);
  }, [handleInsertDeclaration]);

  const handleUploadReferenceImages = useCallback(() => {
    if (!activeSceneIdRef.current || referenceSaving) return;
    const sceneId = activeSceneIdRef.current;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.onchange = async () => {
      const files = Array.from(input.files || []).filter(file => file.type.startsWith('image/'));
      if (files.length === 0) return;
      setReferenceSaving(true);
      try {
        const converted = await Promise.allSettled(files.map(blobToBase64));
        const images = converted
          .filter((result): result is PromiseFulfilledResult<string> => result.status === 'fulfilled')
          .map(result => result.value);
        if (images.length === 0) {
          message.error('参考图上传失败');
          return;
        }
        const targetScene = projectRef.current?.script.find(scene => scene.id === sceneId);
        if (!targetScene) {
          message.error('目标分镜不存在');
          return;
        }
        const previous = targetScene.videoReferenceImages || [];
        const merged = [...previous, ...images];
        const overflow = Math.max(0, merged.length - MAX_CANVAS_IMAGES);
        const next = overflow > 0 ? merged.slice(0, MAX_CANVAS_IMAGES) : merged;
        const saved = await handleUpdateScene(sceneId, { videoReferenceImages: next });
        if (!saved) {
          await handleUpdateScene(sceneId, { videoReferenceImages: previous });
          message.error('参考图保存失败，请重试');
          return;
        }
        if (overflow > 0) {
          message.warning(`每个分镜最多 ${MAX_CANVAS_IMAGES} 张参考图，已忽略多出的 ${overflow} 张`);
          return;
        }
        const failedCount = converted.length - images.length;
        if (failedCount > 0) {
          message.warning(`已上传 ${images.length} 张，${failedCount} 张读取失败`);
        } else {
          message.success(`已上传 ${images.length} 张参考图`);
        }
      } finally {
        setReferenceSaving(false);
      }
    };
    input.click();
  }, [handleUpdateScene, referenceSaving]);

  const handleDeleteReferenceImage = useCallback(async () => {
    if (!referenceDeleteTarget || referenceSaving) return;
    const { sceneId, index } = referenceDeleteTarget;
    const targetScene = projectRef.current?.script.find(scene => scene.id === sceneId);
    if (!targetScene) {
      message.error('目标分镜不存在');
      return;
    }
    const previous = targetScene.videoReferenceImages || [];
    if (index < 0 || index >= previous.length) {
      setReferenceDeleteTarget(null);
      return;
    }
    const next = previous.filter((_, imageIndex) => imageIndex !== index);
    setReferenceSaving(true);
    try {
      const saved = await handleUpdateScene(sceneId, { videoReferenceImages: next });
      if (!saved) {
        await handleUpdateScene(sceneId, { videoReferenceImages: previous });
        message.error('参考图删除失败，请重试');
        return;
      }
      setReferenceDeleteTarget(null);
      message.success('参考图已删除');
    } finally {
      setReferenceSaving(false);
    }
  }, [handleUpdateScene, referenceDeleteTarget, referenceSaving]);

  const persistPromptSnapshot = useCallback(async (
    sceneArg?: Scene | null,
    modeArg?: PreviewMode,
    overridePrompt?: string,
    options?: { silent?: boolean; suppressStatus?: boolean },
  ) => {
    const targetScene = sceneArg ?? activeScene;
    if (!targetScene) return { value: '', persisted: false };
    clearPendingPromptSave();
    const targetMode = modeArg ?? previewMode;
    const nextValue = overridePrompt ?? syncLatestPromptToState('user');
    if (!options?.suppressStatus) {
      setPromptStatus(nextValue ? 'saving' : 'idle');
    }
    const persisted = await handleUpdateScene(targetScene.id, { [getScenePromptField(targetMode)]: nextValue || undefined });
    if (persisted) {
      if (!options?.suppressStatus) {
        setPromptStatus(nextValue ? 'saved' : 'idle');
      }
    } else {
      if (!options?.suppressStatus) {
        setPromptStatus('error');
      }
      if (!options?.silent) message.error('分镜提示词保存失败，请重试');
    }
    return { value: nextValue, persisted };
  }, [activeScene, previewMode, handleUpdateScene, syncLatestPromptToState, clearPendingPromptSave, getScenePromptField]);
  const doAddScene = async () => {
    if (!activeSceneId || !(await persistPromptSnapshot()).persisted) return;
    const current = projectRef.current;
    if (!current) return;
    const index = current.script.findIndex(scene => scene.id === activeSceneId);
    if (index < 0) return;
    const scene: Scene = {
      id: crypto.randomUUID(), order: index + 1, description: '', prompt: '',
      generationMode: 'text-to-image', images: {}, videos: [], status: 'pending',
    };
    const script = [...current.script.slice(0, index + 1), scene,
      ...current.script.slice(index + 1).map((item, i) => ({ ...item, order: index + 2 + i }))];
    if (!await handleUpdateProject({ ...current, script }, current)) { message.error('添加分镜保存失败'); return; }
    activateScene(scene, previewMode);
    setAddConfirmOpen(false);
  };
  const doDeleteScene = async () => {
    if (!activeSceneId || !(await persistPromptSnapshot()).persisted) return;
    const current = projectRef.current;
    if (!current) return;
    if (current.script.length <= 1) { message.warning('至少保留一个分镜'); return; }
    const script = current.script.filter(s => s.id !== activeSceneId)
      .map((scene, order) => scene.order === order ? scene : { ...scene, order });
    if (!await handleUpdateProject({ ...current, script }, current)) { message.error('删除分镜保存失败'); return; }
    activateScene(script[0]);
    setDeleteConfirmOpen(false);
  };
  const selectScene = useCallback(async (id: string, mode?: PreviewMode) => {
    if (id === activeSceneId && (!mode || mode === previewMode)) return true;
    if (activeScene && !(await persistPromptSnapshot(undefined, undefined, undefined, { suppressStatus: true })).persisted) return false;
    const scene = projectRef.current?.script.find(item => item.id === id);
    if (!scene) return false;
    activateScene(scene, mode);
    return true;
  }, [activeSceneId, activeScene, previewMode, persistPromptSnapshot, activateScene]);

  const switchPreviewMode = useCallback((mode: string) => {
    if (activeSceneId && (mode === 'image' || mode === 'video')) void selectScene(activeSceneId, mode);
  }, [activeSceneId, selectScene]);

  // ==================== 推理 (文本优化，绑定当前模式模板) ====================
  const handleInfer = async () => {
    if (!activeScene || !project) return;
    if (inferInFlightRef.current) return;
    inferInFlightRef.current = true;
    setInferLoading(true);
    const abortController = new AbortController();
    let originalPrompt = '';
    inferAbortControllerRef.current = abortController;
    try {
      const template = getRequiredLibraryTemplate(previewMode);
      if (!template) {
        message.warning(`请先从提示词库选择有效的${previewMode === 'image' ? '图片' : '视频'}提示词模板，未选择时已阻止生成`);
        return;
      }
      clearPendingPromptSave();
      const { value: curPrompt, persisted } = await persistPromptSnapshot(activeScene, previewMode);
      if (!persisted) return;
      const prompt = (curPrompt?.trim?.() || '')
        || (activeScene.imagePrompt?.trim?.() || '')
        || (activeScene.videoPrompt?.trim?.() || '')
        || (activeScene.prompt?.trim?.() || '');
      if (!prompt) { message.warning('请输入提示词'); return; }
      const mc = resolveModelConfig(selTextModel);
      if ((mc as any).error) { message.error((mc as any).error); setInferLoading(false); return; }
      console.log('[推理] 模型:', selTextModel, 'mode:', previewMode, 'prompt:', (curPrompt||'').slice(0,60));
      const inferScene = { ...activeScene, prompt };
      originalPrompt = prompt;
      // 音色卡片匹配：仅视频推理生效，按角色名称匹配当前分镜剧情提示词
      const matchedVoices = previewMode === 'video'
        ? matchVoiceCards(prompt, projectVoiceCards)
        : [];
      let accumulated = '';
      const result = await aiService.generatePrompt(
        inferScene, previewMode, undefined, undefined,
        (chunk) => {
          accumulated = chunk;
          setPrompt(chunk);
        },
        selectedStyle ? { name: selectedStyle.name, description: selectedStyle.description } : undefined,
        undefined,
        toTemplateRef(template),
        (mc as any)?.providerId,
        selTextModel,
        previewMode === 'video' ? inferScene.videoReferenceImages : undefined,
        matchedVoices,
        abortController.signal,
      );
      const rawPrompt = accumulated || result;
      // 音色兜底固定：确保命中的音色提示词一字不改地出现在最终提示词中
      const finalPrompt = matchedVoices.length > 0
        ? ensureVoicePromptsInResult(rawPrompt, matchedVoices)
        : rawPrompt;
      const validation = validateGeneratedPromptResult(finalPrompt, '推理');
      if (!validation.valid) { setPromptStatus('error'); message.error(validation.error); return; }
      applyPromptRuntimeState(validation.normalized, 'system', activeScene.id, previewMode);
      setPromptStatus('saving');
      const saved = await handleUpdateScene(activeScene.id, { [previewMode === 'image' ? 'imagePrompt' : 'videoPrompt']: validation.normalized } as any);
      if (!saved) { setPromptStatus('error'); message.error('推理结果保存失败，请重试'); return; }
      setPromptStatus('saved');
      message.success(matchedVoices.length > 0
        ? `推理完成 · 已固定 ${matchedVoices.length} 条角色音色`
        : '推理完成');
    } catch (e: any) {
      if (isAbortError(e)) {
        applyPromptRuntimeState(originalPrompt, 'user', activeScene.id, previewMode);
        setPromptStatus('idle');
        message.info('已取消推理');
      } else {
        setPromptStatus('error');
        message.error(e.message || '推理失败');
      }
    } finally {
      inferAbortControllerRef.current = null;
      inferInFlightRef.current = false;
      setInferLoading(false);
    }
  };

  // ==================== AI导演 (流式+绑定导演模板) ====================
  const handleDirector = async () => {
    if (!activeScene || !project) return;
    if (directorInFlightRef.current) return;
    directorInFlightRef.current = true;
    setDirectorLoading(true); setDirectorResult('');
    const abortController = new AbortController();
    directorAbortControllerRef.current = abortController;
    try {
      if (!selectedDirectorTemplate) {
        message.warning('请先从提示词库选择有效的导演模板，未选择时已阻止生成');
        return;
      }
      clearPendingPromptSave();
      const { value: curPrompt, persisted } = await persistPromptSnapshot(activeScene, previewMode);
      if (!persisted) return;
      const mc = resolveModelConfig(selTextModel);
      if ((mc as any).error) { message.error((mc as any).error); setDirectorLoading(false); return; }
      let accumulated = '';
      console.log('[AI导演] 模型:', selTextModel, 'mode:', previewMode);
      const prompt = (curPrompt?.trim?.() || '')
        || (activeScene.imagePrompt?.trim?.() || '')
        || (activeScene.videoPrompt?.trim?.() || '')
        || (activeScene.prompt?.trim?.() || '');
      if (!prompt) { message.warning('请输入提示词'); return; }
      const result = await aiService.optimizePromptAsDirector(
        prompt,
        previewMode,
        {
          actionDescription: activeScene.actionDescription,
          dialogue: activeScene.dialogue,
          character: activeScene.character,
          sceneDescription: activeScene.description,
        },
        () => {},
        (text) => {
          accumulated = text; setDirectorResult(text);
        },
        toTemplateRef(selectedDirectorTemplate),
        (mc as any)?.providerId,
        selTextModel,
        abortController.signal,
      );
      const finalDirectorResult = accumulated || result.optimized || '';
      const validation = validateGeneratedPromptResult(finalDirectorResult, 'AI导演');
      if (!validation.valid) { setPromptStatus('error'); setDirectorResult(''); message.error(validation.error); return; }
      setDirectorResult(validation.normalized);
      setPromptStatus('ai_preview');
      setDirectorPreviewOpen(true);
      message.success('AI导演优化完成');
    } catch (e: any) {
      if (isAbortError(e)) {
        setDirectorResult('');
        setPromptStatus('idle');
        message.info('已取消AI导演');
      } else {
        setPromptStatus('error');
        message.error(e.message || 'AI导演失败');
      }
    } finally {
      directorAbortControllerRef.current = null;
      directorInFlightRef.current = false;
      setDirectorLoading(false);
    }
  };
  const applyDirectorResult = async () => {
    if (!activeScene) return;
    const validation = validateGeneratedPromptResult(directorResult, 'AI导演');
    if (!validation.valid) { setPromptStatus('error'); message.error(validation.error); return; }
    applyPromptRuntimeState(validation.normalized, 'system', activeScene.id, previewMode);
    setPromptStatus('saving');
    const saved = await handleUpdateScene(activeScene.id, { [previewMode === 'image' ? 'imagePrompt' : 'videoPrompt']: validation.normalized } as any);
    if (!saved) { setPromptStatus('error'); message.error('AI导演结果保存失败，请重试'); return; }
    setPromptStatus('saved');
    setDirectorPreviewOpen(false);
  };

  // ==================== 故事板推理 (generatePrompt，固定写入图片提示词) ====================
  const handleStoryboard = async () => {
    if (!activeScene || !project) return;
    if (storyboardInFlightRef.current) return;
    storyboardInFlightRef.current = true;
    setStoryboardLoading(true);
    const abortController = new AbortController();
    let originalPrompt = '';
    storyboardAbortControllerRef.current = abortController;
    try {
      if (!selectedStoryboardTemplate) {
        message.warning('请先从提示词库选择有效的故事板模板，未选择时已阻止生成');
        return;
      }
      clearPendingPromptSave();
      const { value: curPrompt, persisted } = await persistPromptSnapshot(activeScene, previewMode);
      if (!persisted) return;
      const prompt = (curPrompt?.trim?.() || '')
        || (activeScene.imagePrompt?.trim?.() || '')
        || (activeScene.videoPrompt?.trim?.() || '')
        || (activeScene.prompt?.trim?.() || '');
      if (!prompt) { message.warning('请输入提示词'); return; }
      const mc = resolveModelConfig(selTextModel);
      if ((mc as any).error) { message.error((mc as any).error); setStoryboardLoading(false); return; }
      const inferScene = { ...activeScene, prompt };
      originalPrompt = prompt;
      let accumulated = '';
      const result = await aiService.generatePrompt(
        inferScene, previewMode, undefined, undefined,
        (chunk) => {
          accumulated = chunk;
          setPrompt(chunk);
        },
        selectedStyle ? { name: selectedStyle.name, description: selectedStyle.description } : undefined,
        undefined,
        toTemplateRef(selectedStoryboardTemplate),
        (mc as any)?.providerId,
        selTextModel,
        undefined,
        undefined,
        abortController.signal,
      );
      const finalPrompt = accumulated || result;
      const validation = validateGeneratedPromptResult(finalPrompt, '推理');
      if (!validation.valid) { setPromptStatus('error'); message.error(validation.error); return; }
      applyPromptRuntimeState(validation.normalized, 'system', activeScene.id, previewMode);
      setPromptStatus('saving');
      const saved = await handleUpdateScene(activeScene.id, { [previewMode === 'image' ? 'imagePrompt' : 'videoPrompt']: validation.normalized } as any);
      if (!saved) { setPromptStatus('error'); message.error('故事板推理结果保存失败，请重试'); return; }
      setPromptStatus('saved');
      message.success('故事板推理完成');
    } catch (e: any) {
      if (isAbortError(e)) {
        applyPromptRuntimeState(originalPrompt, 'user', activeScene.id, previewMode);
        setPromptStatus('idle');
        message.info('已取消故事板推理');
      } else {
        setPromptStatus('error');
        message.error(e.message || '故事板推理失败');
      }
    } finally {
      storyboardAbortControllerRef.current = null;
      storyboardInFlightRef.current = false;
      setStoryboardLoading(false);
    }
  };

  // ==================== 视频任务轮询 ====================
  // historyTaskId 用于更新任务卡；remoteTaskId 是视频平台返回的任务号，二者分离以支持并发
  const pollVideoTask = async (historyTaskId: string, remoteTaskId: string, isVeo: boolean, sceneId: string, providerId?: string, model?: string) => {
    console.log(`[轮询] 开始: ${historyTaskId} -> ${remoteTaskId}, provider: ${providerId}`);
    const maxAttempts = 60;
    for (let i = 0; i < maxAttempts; i++) {
      await new Promise(r => setTimeout(r, 10000));
      try {
        const status = await aiService.checkVideoStatus(remoteTaskId, isVeo, providerId, model);
        console.log(`[轮询] #${i+1}:`, status);
        if (status.status === 'completed' && status.videoUrl) {
          updateTask(historyTaskId, { stage: 'done', progress: 96, detail: '正在缓存成片到本地' });
          const playable = await toPlayableVideoSrc(status.videoUrl);
          void appendSceneVideo(sceneId, playable);
          updateTask(historyTaskId, { url: playable, status: 'completed', progress: 100, stage: 'done', detail: '成片已就绪' });
          message.success('视频生成完成！');
          return;
        } else if (status.status === 'failed') {
          void handleUpdateScene(sceneId, { videoStatus: 'completed' } as any);
          updateTask(historyTaskId, { status: 'failed', error: status.failReason || '视频生成失败', stage: 'done' });
          message.error('视频生成失败: ' + (status.failReason || '未知错误'));
          return;
        }
        // 生成中：把进度推进到 10%~90%，让任务卡片与预览流程有反馈
        updateTask(historyTaskId, {
          progress: Math.min(90, 10 + i * 3),
          stage: 'polling',
          detail: `视频模型正在生成（已等待 ${(i + 1) * 10}s）`,
        });
      } catch (e) { console.warn(`[轮询] #${i+1}出错:`, e); }
    }
    updateTask(historyTaskId, { status: 'failed', error: '生成超时', stage: 'done' });
    message.warning('视频生成超时，请稍后手动刷新查看结果');
  };

  /**
   * 豆包无限2.0 Fast：后台游客环境 + 画布接口（免登录、免 Key、不弹窗）
   *
   * 重要：素材与提示词全部来自传入的分镜快照，不再读「当前选中分镜」，
   * 因此批量生成时用户怎么切分镜，都不会把别的分镜的图或提示词串进来，
   * 也不会因为切分镜导致上传中断。
   */
  const handleGenerateDoubaoFast = async (
    prompt: string,
    sceneSnapshot: Scene,
    options?: { images?: string[]; activate?: boolean; silent?: boolean },
  ) => {
    const activate = options?.activate !== false;
    const silent = Boolean(options?.silent);
    // 参数全部来自「豆包配置」弹窗：模型 / 比例 / 时长 / 清晰度 / 参考图上限 / 超时
    const cfg = getDoubaoConfig();
    const modelId = resolveDoubaoModelId(cfg) || 'seedance_v2.0';
    const modelLabel = doubaoModelLabel(modelId);
    // 账号：该分镜单独绑定 > 全局默认（任务卡右上角选择器写入的就是分镜绑定）
    // 账号必须显式指定：分镜绑定 > （没有就报错，不再退化到默认账号/游客）
    const sceneAccountId = getSceneAccount(sceneSnapshot.id);
    if (!sceneAccountId) {
      throw new Error('该分镜还没有选择豆包账号：请在预览区顶部「账号」里选一个账号再生成');
    }
    const accountLabel = listDoubaoAccounts().find((item) => item.id === sceneAccountId)?.name || sceneAccountId;
    const ratio = cfg.ratio || '9:16';
    const duration = Number(cfg.duration) || 5;
    const imageLimit = Math.max(0, Math.min(MAX_CANVAS_IMAGES, Number(cfg.maxImages)));
    const referenceSources = (options?.images ?? collectSceneVideoSources(sceneSnapshot)).slice(0, imageLimit);
    const taskId = crypto.randomUUID();
    addTaskToHistory({
      id: taskId, type: 'video', url: '', sceneId: sceneSnapshot.id,
      createdAt: new Date().toISOString(), prompt, model: DOUBAO_FAST_MODEL_ID,
      status: 'generating', progress: 3, stage: 'boot',
      detail: `正在启动豆包环境（${accountLabel} · ${modelLabel} · ${ratio} · ${duration}s）`,
      withImages: referenceSources.length > 0,
    });
    if (activate) setActiveTaskId(taskId);
    void handleUpdateScene(sceneSnapshot.id, { videoPrompt: prompt || undefined, videoStatus: 'generating' });
    try {
      // 图生视频素材：首帧 / 上传素材 / 参考图 → 统一转成 data URL 交给画布直传
      const canvasImages: Array<{ dataUrl: string; name: string }> = [];
      for (let index = 0; index < referenceSources.length; index += 1) {
        try {
          const blob = await imageSourceToBlob(referenceSources[index]);
          canvasImages.push({ dataUrl: await blobToBase64(blob), name: `ref-${index + 1}.png` });
        } catch (error) {
          console.warn('[豆包视频] 参考图读取失败，已跳过', index, error);
        }
      }
      if (referenceSources.length > 0) {
        updateTask(taskId, {
          stage: 'upload',
          progress: Math.max(6, Math.round((canvasImages.length / referenceSources.length) * 12)),
          detail: `正在上传 ${canvasImages.length} 张参考素材`,
        });
      }
      const videoUrl = await generateCanvasVideo(
        {
          prompt,
          ratio,
          duration,
          images: canvasImages,
          model: modelId,
          resolution: cfg.resolution,
          maxImages: imageLimit,
          timeoutMs: Math.max(60, Number(cfg.timeoutSec) || 900) * 1000,
          // 多开账号：选了账号就用该账号的持久化 profile（登录态在目录里），否则走游客/cookie
          accountId: sceneAccountId || undefined,
        },
        (p) => updateTask(taskId, { progress: p.percent, detail: p.detail, stage: p.stage }),
      );
      updateTask(taskId, { detail: '正在缓存无水印原片到本地', stage: 'done', progress: 96 });
      const playable = await toPlayableSrc(videoUrl);
      updateTask(taskId, { url: playable, status: 'completed', progress: 100, detail: '无水印原片已就绪', stage: 'done' });
      void appendSceneVideo(sceneSnapshot.id, playable);
      if (!silent) message.success(`豆包生成完成（${modelLabel} · 无水印原片）`);
    } catch (e: any) {
      const text = e?.message || '豆包画布生成失败';
      logDoubaoDiag('工作台层失败：' + String(text).slice(0, 500));
      updateTask(taskId, { status: 'failed', error: text, detail: text, stage: 'done' });
      if (!silent) message.error(text);
      throw e;
    }
  };

  // ==================== 批量生成（全部分镜 × 每个分镜 N 个任务） ====================
  /** 弹窗里展示的统计：分镜总数 / 有提示词 / 缺提示词 / 参考素材总数 */
  const batchSceneStats = useMemo(() => {
    const scenes = batchOpen ? project?.script || [] : [];
    let ready = 0;
    let images = 0;
    scenes.forEach(scene => {
      if (sceneVideoPromptOf(scene)) ready += 1;
      images += collectSceneVideoSources(scene).length;
    });
    return { total: scenes.length, ready, skipped: scenes.length - ready, images };
  }, [batchOpen, project?.script]);

  const stopBatchGenerate = useCallback(() => {
    batchQueueRef.current?.stop();
    message.info('已停止排队：正在运行的任务会跑完，排队中的任务已取消');
  }, []);

  /**
   * 开始批量生成：
   *  · 每个分镜都会派发 perScene 个任务，全部进入并发受限的队列
   *  · 作业执行时才去读该分镜最新数据，素材/提示词全部来自该分镜本身
   *  · 与当前选中的分镜完全解耦 —— 生成过程中随便切分镜、改别的分镜都不影响
   */
  const startBatchGenerate = useCallback((perScene: number, concurrency: number, skipEmpty: boolean) => {
    // savePrompt 同步更新 projectRef，队列读取刚刚提交的版本。
    savePromptRunnerRef.current?.(true);
    const current = projectRef.current;
    if (!current) return;
    const scenes = current.script.filter(scene => (skipEmpty ? Boolean(sceneVideoPromptOf(scene)) : true));
    if (scenes.length === 0) {
      message.warning('没有可批量生成的分镜：请先填写视频提示词');
      return;
    }
    // 批量生成走的是豆包内置通道：没启用就先提示，别让队列空跑
    if (!getDoubaoConfig().enabled) {
      message.warning('批量生成当前走豆包内置通道：请先在顶栏「豆包配置」里启用豆包');
      return;
    }
    // 账号必须显式选择：没选账号的分镜直接跳过（不再用默认账号兜底）
    const accounts = getSceneAccountMap();
    const runnableScenes = scenes.filter(scene => Boolean(accounts[scene.id]));
    const unassigned = scenes.length - runnableScenes.length;
    if (unassigned > 0) {
      message.warning(`有 ${unassigned} 个分镜还没选择豆包账号，这些分镜会被跳过`);
    }
    if (runnableScenes.length === 0) {
      message.warning('没有分镜选择了豆包账号：请在分镜顶部「账号」里先选账号');
      return;
    }
    const tasksPerScene = Math.max(1, Math.min(10, Math.round(perScene) || 1));
    const total = runnableScenes.length * tasksPerScene;

    setBatchProgress({
      total, done: 0, succeeded: 0, failed: 0,
      running: 0, waiting: total, stopped: false, finished: false,
    });

    const queue = new GenerationQueue({
      limit: Math.max(1, Math.min(4, Math.round(concurrency) || 1)),
      onUpdate: state => setBatchProgress(state),
      onFinish: state => {
        setBatchRunning(false);
        batchQueueRef.current = null;
        if (state.succeeded > 0 && state.failed === 0) {
          message.success(`批量生成完成：${state.succeeded} 个视频任务全部提交成功`);
        } else if (state.succeeded > 0) {
          message.warning(`批量生成结束：成功 ${state.succeeded} 个，失败 ${state.failed} 个（失败任务可在对应分镜的任务卡上重试）`);
        } else {
          message.error(`批量生成失败：${state.failed} 个任务全部失败，请检查网络或豆包环境`);
        }
      },
    });
    batchQueueRef.current = queue;
    setBatchRunning(true);
    setBatchOpen(true);

    runnableScenes.forEach(scene => {
      for (let index = 0; index < tasksPerScene; index += 1) {
        queue.push({
          id: `${scene.id}-${index + 1}`,
          label: `${scene.sceneName || scene.id} · 任务 ${index + 1}`,
          run: async () => {
            // 执行瞬间重新取该分镜，拿到最新提示词与素材
            const latest = projectRef.current?.script.find(item => item.id === scene.id);
            if (!latest) return false;
            const prompt = sceneVideoPromptOf(latest);
            if (!prompt) return false;
            const images = collectSceneVideoSources(latest);
            try {
              await handleGenerateDoubaoFast(prompt, latest, { images, activate: false, silent: true });
              return true;
            } catch (error) {
              console.warn('[批量生成] 单个任务失败：', scene.id, index + 1, error);
              return false;
            }
          },
        });
      }
    });
  }, [activeScene, handleGenerateDoubaoFast]);
  // ==================== 生成（图像 / 视频可并发，每个任务一张卡） ====================
  const handleGenerate = async () => {
    if (!activeScene || !project) return;
    const mode = previewMode;
    const sceneSnapshot = activeScene;
    clearPendingPromptSave();
    const { value: latestPrompt, persisted } = await persistPromptSnapshot(sceneSnapshot, mode);
    if (!persisted) return;

    const selIds = sceneSnapshot.selectedCharacterIds || [];
    const sceneChars = characters.filter(c => selIds.includes(c.id));
    // 参考图: 优先保留HTTP URL, 仅当完全缺失时才从media store恢复
    for (const ch of sceneChars) {
      const isHttp = ch.referenceImage?.startsWith('http');
      if (!isHttp && (!ch.referenceImage || ch.referenceImage.startsWith('blob:'))) {
        try { const media = await getMedia('character', ch.id); if (media) ch.referenceImage = media; } catch { /* ignore */ }
      }
    }
    const characterRefs = sceneChars.length > 0
      ? sceneChars.map(c => ({ id: c.id, name: c.name, voiceType: c.voiceType || '', referenceImage: c.referenceImage || '' })) as any
      : undefined;

    if (mode === 'image') {
      const prompt = latestPrompt || sceneSnapshot.imagePrompt || sceneSnapshot.prompt || '';
      if (!prompt) { message.warning('请输入提示词'); return; }
      const mc = resolveModelConfig(selImageModel);
      if ((mc as any).error) { message.error((mc as any).error); return; }
      const taskId = crypto.randomUUID();
      addTaskToHistory({
        id: taskId, type: 'image', url: '', sceneId: sceneSnapshot.id,
        createdAt: new Date().toISOString(), prompt, model: selImageModel,
        status: 'generating', progress: 24, stage: 'polling', detail: '图片模型正在绘制画面',
      });
      setActiveTaskId(taskId);
      try {
        const result = await aiService.generateImage(
          { ...sceneSnapshot, prompt },
          characterRefs,
          { style: selectedStyle, generationMode: autoGenerationMode, model: selImageModel, aspectRatio: imageRatio.split(' ')[0], imageSize: imageQuality, quality: (selImageModel || '').includes('gpt-image-2') ? imageQualityLevel : undefined, providerId: (mc as any).providerId }
        );
        updateTask(taskId, { url: result, status: 'completed', progress: 100, stage: 'done', detail: '分镜画面已返回' });
        void handleUpdateScene(sceneSnapshot.id, { images: { ...sceneSnapshot.images, keyFrame: result }, imagePrompt: prompt || undefined, status: 'completed', imageStatus: 'completed' });
        message.success('图片生成完成');
      } catch (e: any) {
        updateTask(taskId, { status: 'failed', error: e?.message || '图片生成失败', stage: 'done' });
        message.error(e?.message || '图片生成失败');
      }
      return;
    }

    const prompt = latestPrompt || sceneSnapshot.videoPrompt || sceneSnapshot.jiMengPrompt || sceneSnapshot.prompt || '';
    if (!prompt) { message.warning('请输入视频提示词'); return; }
    // 豆包内置通道（在「豆包配置」弹窗里开启）：直接走画布出片，不再依赖上面的 API 视频模型
    if (doubaoEnabled) {
      await handleGenerateDoubaoFast(prompt, sceneSnapshot);
      return;
    }
    if (!selVideoModel) {
      message.warning('请先在参数设置里选择视频模型，或打开顶栏「豆包配置」启用豆包内置通道');
      return;
    }
    const mc = resolveModelConfig(selVideoModel);
    if ((mc as any).error) { message.error((mc as any).error); return; }
    // 有图生视频素材 → 用首张作首帧参考；没有 → 文生视频
    const referenceImage = imageToVideoInputs[0];
    const videoScene = {
      ...sceneSnapshot,
      prompt,
      useImageAsReference: !!referenceImage,
      images: referenceImage ? { ...sceneSnapshot.images, keyFrame: referenceImage } : sceneSnapshot.images,
    };
    // 先建任务卡：提交阶段就进入预览框的流程动画（并发时每张卡独立）
    const historyTaskId = crypto.randomUUID();
    addTaskToHistory({
      id: historyTaskId, type: 'video', url: '', sceneId: sceneSnapshot.id,
      createdAt: new Date().toISOString(), prompt, model: selVideoModel,
      status: 'generating', progress: 6, stage: 'submit', detail: '正在提交任务给视频模型',
      withImages: imageToVideoInputs.length > 0,
    });
    setActiveTaskId(historyTaskId);
    void handleUpdateScene(sceneSnapshot.id, { videoPrompt: prompt || undefined, videoStatus: 'generating' });
    try {
      const vidResult = await aiService.generateVideo(
        videoScene,
        characterRefs,
        {
          model: selVideoModel,
          providerId: (mc as any).providerId,
          duration: videoDuration,
          resolution: videoQuality,
          aspectRatio: imageRatio,
          generationMode: autoGenerationMode,
          referenceImages: imageToVideoInputs,
        } as any
      );
      updateTask(historyTaskId, { stage: 'polling', progress: 12, detail: '已提交，视频模型排队生成中' });
      message.success('已提交视频任务，正在后台生成...');
      void pollVideoTask(historyTaskId, vidResult.taskId, vidResult.isVeoTask, sceneSnapshot.id, (mc as any).providerId, selVideoModel);
    } catch (e: any) {
      const text = e?.message || '视频生成失败';
      updateTask(historyTaskId, { status: 'failed', error: text, stage: 'done', detail: text });
      message.error(text);
    }
  };

  // ==================== 提示词上方：素材库（按序号应用） ====================
  /**
   * 把素材库中按序号选好的图像写入当前分镜。
   * 顺序即生成顺序：数组下标决定提示词上方卡片从左往右的位次。
   */
  const handleApplyMaterialOrder = useCallback(async (images: string[], options?: { replace?: boolean }) => {
    const scene = projectRef.current?.script.find(s => s.id === activeSceneIdRef.current);
    if (!scene) { message.warning('请先选择一个分镜'); return false; }
    if (images.length === 0) return false;
    const replace = Boolean(options?.replace);
    const previous = scene.uploadedImages || [];
    const next: string[] = replace ? [] : [...previous];
    images.forEach(item => {
      const value = String(item || '').trim();
      if (value && !next.includes(value)) next.push(value);
    });
    // 上限 20 张：超出部分不写入，避免画布素材被静默截断
    let overflow = 0;
    if (next.length > MAX_CANVAS_IMAGES) {
      overflow = next.length - MAX_CANVAS_IMAGES;
      next.length = MAX_CANVAS_IMAGES;
    }
    const added = next.length - (replace ? 0 : previous.length);
    const saved = await handleUpdateScene(scene.id, { uploadedImages: next.length > 0 ? next : undefined });
    if (!saved) { message.error('素材保存失败，请重试'); return false; }
    if (overflow > 0) {
      message.warning(`每个分镜最多 ${MAX_CANVAS_IMAGES} 张素材，已忽略多出的 ${overflow} 张`);
    }
    if (replace) {
      message.success(`已按序号替换为 ${next.length} 张素材`);
    } else {
      message.success(
        added > 0
          ? `已按序号应用 ${added} 张素材，当前分镜共 ${next.length} 张`
          : `这些素材已在分镜中，顺序未变（共 ${next.length} 张）`,
      );
    }
    return true;
  }, [handleUpdateScene]);

  const handleRemoveSceneImage = useCallback(async (index: number) => {
    const scene = projectRef.current?.script.find(s => s.id === activeSceneIdRef.current);
    if (!scene) return;
    const previous = scene.uploadedImages || [];
    if (index < 0 || index >= previous.length) return;
    const next = previous.filter((_, i) => i !== index);
    const saved = await handleUpdateScene(scene.id, { uploadedImages: next.length > 0 ? next : undefined });
    if (!saved) { message.error('删除失败，请重试'); return; }
    message.success(next.length > 0 ? '已移除该图像' : '已移除全部图像');
  }, [handleUpdateScene]);

  // ==================== 预览区：删除 / 保存当前卡片 ====================
  const handleDeleteActivePreview = useCallback(async () => {
    if (!activeScene) return;
    if (activeTask) {
      const task = activeTask;
      const next = taskHistory.filter(t => t.id !== task.id);
      setTaskHistory(next);
      setActiveTaskId(null);
      if (task.url) {
        if (task.type === 'image' && activeScene.images?.keyFrame === task.url) {
          await handleUpdateScene(activeScene.id, { images: { ...activeScene.images, keyFrame: undefined } });
        } else if (task.type === 'video') {
          const videos = normalizeVideoUrls(activeScene.videos).filter(v => v !== task.url);
          await handleUpdateScene(activeScene.id, { videos });
        }
      }
      message.success('已删除当前卡片');
      return;
    }
    if (previewMode === 'image' && activeScene.images?.keyFrame) {
      await handleUpdateScene(activeScene.id, { images: { ...activeScene.images, keyFrame: undefined } });
      message.success('已删除当前图片');
      return;
    }
    if (previewMode === 'video' && normalizeVideoUrls(activeScene.videos).length > 0) {
      await handleUpdateScene(activeScene.id, { videos: [] });
      message.success('已删除当前视频');
      return;
    }
    message.info('当前没有可删除的内容');
  }, [activeScene, activeTask, taskHistory, previewMode, handleUpdateScene]);

  const handleSaveActivePreview = useCallback(async () => {
    const src = previewSource.src;
    if (!src) { message.warning('当前没有可保存的画面'); return; }
    const cur = projectRef.current;
    const idx = cur ? cur.script.findIndex(s => s.id === activeSceneIdRef.current) : -1;
    const sceneNum = idx >= 0 ? idx + 1 : '';
    const baseName = `${cur?.name || '分镜'}${sceneNum}_${Date.now()}`;
    if (previewSource.kind === 'image') {
      message.loading({ content: '正在保存图片...', key: 'preview-save' });
      try {
        const result = await saveImageToWorkspace(
          workspaceDownloadId,
          workspaceDownloadName,
          src,
          baseName,
        );
        message.success({ content: describeSaveResult(result), key: 'preview-save' });
      } catch (e: any) {
        message.error({ content: e?.message || '保存失败', key: 'preview-save' });
      }
      return;
    }
    message.loading({ content: '正在保存视频...', key: 'preview-save' });
    try {
      const result = await saveToWorkspace(
        workspaceDownloadId,
        workspaceDownloadName,
        `${baseName}.mp4`,
        { url: src },
      );
      message.success({ content: describeSaveResult(result), key: 'preview-save' });
    } catch (e: any) {
      message.error({ content: e?.message || '保存失败', key: 'preview-save' });
    }
  }, [previewSource, workspaceDownloadId, workspaceDownloadName]);
  const savePrompt = useCallback((immediate?: boolean) => {
    if (!activeScene) return;
    const cur = promptRuntimeRef.current.sceneId === activeScene.id && promptRuntimeRef.current.mode === previewMode
      ? promptRuntimeRef.current.value
      : promptRef.current;
    const save = async () => {
      setPromptStatus('saving');
      const saved = await handleUpdateScene(activeScene.id, { [getScenePromptField(previewMode)]: cur || undefined });
      setPromptStatus(saved ? 'saved' : 'error');
    };
    if (immediate) { clearPendingPromptSave(); void save(); return; }
    clearPendingPromptSave();
    savePromptRef.current = setTimeout(() => { void save(); }, 800);
  }, [activeScene, previewMode, handleUpdateScene, clearPendingPromptSave, getScenePromptField]);
  // 让批量流程随时能调最新版 savePrompt（放在定义之后，避免 TDZ）
  useEffect(() => {
    savePromptRunnerRef.current = savePrompt;
  }, [savePrompt]);
  useEffect(() => () => {
    inferAbortControllerRef.current?.abort();
    directorAbortControllerRef.current?.abort();
    clearPendingPromptSave();
  }, [clearPendingPromptSave]);

  // ==================== 提示词展开/收起 ====================
  const togglePromptExpand = () => {
    setPromptExpanded(prev => {
      const next = !prev;
      safeLocalStorageSet('ws_prompt_expanded', String(next));
      return next;
    });
  };

  const openImagePreview = useCallback(() => setImageFullPreviewOpen(true), []);
  const selectPreviewTask = useCallback(async (task: PreviewTaskItem) => {
    const sceneId = task.sceneId || activeSceneId;
    if (sceneId && await selectScene(sceneId, task.type)) setActiveTaskId(task.id);
  }, [activeSceneId, selectScene]);

  // ==================== RENDER ====================
  if (loading) return <div className={styles.loadingContainer}><Spin size="large" /></div>;
  if (!project) return null;

  // 图片画质 / 质量等级只有 gpt-image-2 支持，统一成一个判断供弹窗使用
  const supportsImageQuality = (selImageModel || '').includes('gpt-image-2');

  return (
    <div className={styles.workspace}>
      <div className={styles.topBar}>
        <div className={styles.topBarLeft}>
          <Button type="text" icon={<ArrowLeftOutlined />} onClick={handleBack} className={styles.backBtn}>返回</Button>
          <div className={styles.topBarMeta}>
            <span className={styles.topBarTitle} title={project.name}>{project.name}</span>
            <span className={styles.topBarCount}>{project.script.length} 个分镜</span>
          </div>
        </div>
        <div className={styles.topBarTools}>
          <Button type="primary" icon={<PlayCircleOutlined />} onClick={handleGenerate} size="small" className={styles.topPrimaryAction}>
            {previewMode === 'image' ? '生成图片' : '生成视频'}
            {runningTaskCount > 0 ? ` · ${runningTaskCount}` : ''}
          </Button>
          <div className={styles.topBarRight}>
            <GlassControl aria-pressed={doubaoEnabled}
              className={`${styles.topIconBtn}${doubaoEnabled ? ` ${styles.topIconBtnActive}` : ''}`}
              onClick={() => setDoubaoModalOpen(true)}
              title={doubaoEnabled
                ? `豆包配置：已启用 · ${doubaoModelLabel(resolveDoubaoModelId(doubaoConfig))}`
                : '豆包配置：模型 / 参数 / 登录态'}
            >
              <VideoCameraOutlined />
            </GlassControl>
            <GlassControl className={styles.topIconBtn} onClick={toggleTheme} title={isDark ? '切换亮色模式' : '切换暗色模式'}>
              {isDark ? <SunOutlined /> : <MoonOutlined />}
            </GlassControl>
            <GlassControl
              className={styles.topIconBtn}
              onClick={openDownloadSettings}
              title={downloadMeta?.dir ? `当前工作台下载位置：${downloadMeta.dir}` : '设置当前工作台的下载位置'}
            >
              <FolderOpenOutlined />
            </GlassControl>
            <GlassControl className={styles.topIconBtn} onClick={() => setControlModalOpen(true)} title="参数设置">
              <SettingOutlined />
            </GlassControl>
          </div>
        </div>
      </div>

      <div className={styles.mainArea}>
        <div className={styles.leftCol}>
          <div className={styles.leftColHead}>
            <div className={styles.leftColTitle}>分镜</div>
            <div className={styles.leftColActions}>
              <Tooltip title={batchRunning
                ? `批量生成进行中：${batchProgress?.done ?? 0}/${batchProgress?.total ?? 0}（点击查看进度）`
                : '批量生成：给所有分镜同时派发视频任务'}>
                <Button
                  type="text"
                  size="small"
                  icon={<AppstoreAddOutlined />}
                  loading={batchRunning}
                  onClick={() => setBatchOpen(true)}
                  className={`${styles.leftActionBtn} ${batchRunning ? styles.leftActionBtnActive : ''}`}
                />
              </Tooltip>
              <Button type="text" size="small" icon={<PlusOutlined />} onClick={() => setAddConfirmOpen(true)} className={styles.leftActionBtn} title="添加分镜" />
              <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => setDeleteConfirmOpen(true)} disabled={project.script.length <= 1} className={styles.leftActionBtn} title="删除当前分镜" />
            </div>
          </div>
          <WorkspaceSceneList key={project.id} projectId={project.id} scenes={project.script}
            activeId={activeSceneId} mode={previewMode} prompt={promptText}
            onSelect={selectScene} onMerge={handleMergeScene} />
        </div>

        <div className={styles.centerCol}>
          <div className={styles.centerTopBar}>
            <div className={styles.centerTopActions}>
              <GlassControl className={styles.triggerCard} onClick={() => { if (project && project.script.length > 0) { const ids = new Set<string>(); project.script.forEach(s => (s.availableCharacterIds || []).forEach(id => ids.add(id))); setSelectedCharacterIds(Array.from(ids)); } setCharacterModalVisible(true); }}><UserOutlined className={styles.triggerCardIcon} /><span>角色</span></GlassControl>
              {/* 当前分镜的豆包账号：必须显式选择（没有"默认账号"兜底） */}
              {doubaoAccounts.length > 0 ? (
                <div className={styles.triggerCard} title="当前分镜使用的豆包账号（选择后会一直记住，必须选择才能生成）">
                  <VideoCameraOutlined className={styles.triggerCardIcon} />
                  <Select
                    label="分镜账号"
                    size="small"
                    className={styles.sceneAccountChip}
                    value={selectedAccount}
                    placeholder="选择账号"
                    options={doubaoAccounts.map((item) => ({
                      label: `${item.name}${item.lastLoginAt ? '' : '（未登录）'}`,
                      value: item.id,
                    }))}
                    onChange={(value) => {
                      if (!activeSceneId) return;
                      handleSceneAccountChange(activeSceneId, String(value || ''));
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                </div>
              ) : (
                <GlassControl className={styles.triggerCard} onClick={() => setDoubaoModalOpen(true)}>
                  <VideoCameraOutlined className={styles.triggerCardIcon} />
                  <span>添加账号</span>
                </GlassControl>
              )}
              <GlassControl aria-pressed={matchedVoicePrompts.length > 0}
                className={`${styles.triggerCard} ${matchedVoicePrompts.length > 0 ? styles.triggerCardActive : ''}`}
                onClick={() => setVoiceModalVisible(true)}
                title={`音色卡片：${enabledVoiceCardCount} 张上场 / 共 ${projectVoiceCards.length} 张，视频推理时按角色名称自动匹配`}
              >
                <SoundOutlined className={styles.triggerCardIcon} />
                <span>音色</span>
                {projectVoiceCards.length > 0 && <span className={styles.triggerCount}>{enabledVoiceCardCount}</span>}
              </GlassControl>
              <GlassControl
                className={styles.triggerCard}
                onClick={() => { void handleInsertDeclaration(); }}
                onContextMenu={(e) => { e.preventDefault(); setDeclarationModalOpen(true); }}
                title={`添加声明：左键直接插入${customDeclaration.trim() ? '（自定义内容）' : ''}，右键自定义插入内容`}
              >
                <SafetyCertificateOutlined className={styles.triggerCardIcon} />
                <span>添加声明</span>
                {customDeclaration.trim() && <span className={styles.triggerDot} />}
              </GlassControl>
              <Popover
                open={typoOpen}
                onOpenChange={setTypoOpen}
                trigger="click"
                placement="bottomLeft"
                arrow={false}
                overlayClassName={styles.typoPopover}
                content={
                  <div className={styles.typoPanel}>
                    <div className={styles.typoHead}>
                      <span className={styles.typoTitle}>输入框排版</span>
                      <button
                        type="button"
                        className={styles.typoReset}
                        onClick={() => updateTypo({ font: '', size: 13, letter: 0, line: 1.7 })}
                      >恢复默认</button>
                    </div>
                    <div className={styles.typoField}>
                      <span className={styles.typoLabel}>字体风格</span>
                      <Select
                        label="字体风格" previewFont popupWidth={240}
                        size="small"
                        value={typo.font}
                        onChange={(v) => updateTypo({ font: v })}
                        className={styles.typoSelect}
                        options={[
                          { value: '', label: '系统默认' },
                          { value: "'寒蝉全圆体', 'Chill Round Gothic', 'ChillRoundGothic', 'YouYuan', 'Microsoft YaHei', sans-serif", label: '寒蝉全圆体' },
                          { value: "'苹方-圆', 'PingFang SC Rounded', 'PingFang SC', 'Microsoft YaHei', sans-serif", label: '苹方-圆' },
                          { value: "DengXian, 'Microsoft YaHei', sans-serif", label: '等线' },
                          { value: "Georgia, 'Times New Roman', serif", label: 'Georgia 衬线' },
                        ]}
                      />
                    </div>
                    <div className={styles.typoField}>
                      <span className={styles.typoLabel}>文字大小 <em>{typo.size}px</em></span>
                      <Slider label="字号" min={11} max={22} step={1} value={typo.size} onChange={(v) => updateTypo({ size: v })} />
                    </div>
                    <div className={styles.typoField}>
                      <span className={styles.typoLabel}>字间距 <em>{typo.letter.toFixed(1)}px</em></span>
                      <Slider label="字间距" min={-0.5} max={4} step={0.1} value={typo.letter} onChange={(v) => updateTypo({ letter: v })} />
                    </div>
                    <div className={styles.typoField}>
                      <span className={styles.typoLabel}>行间距 <em>{typo.line.toFixed(2)}</em></span>
                      <Slider label="行间距" min={1.2} max={2.6} step={0.05} value={typo.line} onChange={(v) => updateTypo({ line: v })} />
                    </div>
                    <div className={styles.typoPreview} style={{ fontFamily: typo.font || undefined, fontSize: typo.size, letterSpacing: typo.letter, lineHeight: typo.line }}>
                      示例：雨夜的老街，霓虹倒在积水里。
                    </div>
                  </div>
                }
              >
                <GlassControl aria-pressed={typoOpen}
                  className={`${styles.triggerCard} ${typoOpen ? styles.triggerCardActive : ''}`}
                  title="调整下方输入框的字体、字号、字间距与行距"
                >
                  <FontSizeOutlined className={styles.triggerCardIcon} />
                  <span>排版</span>
                </GlassControl>
              </Popover>
            </div>
            <div className={styles.centerModeWrap}>
              <LensTabs label="生成类型" value={previewMode} onChange={switchPreviewMode} options={previewOptions} />
            </div>
          </div>

          <div className={`${styles.previewArea} ${activeScene ? styles.previewActive : ''}`} style={{ flex: promptExpanded ? '0 0 0' : 1, overflow: 'hidden', transition: 'flex 0.35s cubic-bezier(0.22,1,0.36,1)' }}>
            <div className={styles.previewBody}>
              <div className={styles.previewCanvasWrap} data-glass-skip="">
                <div className={styles.previewTopActions}>
                  <button
                    type="button"
                    className={`${styles.previewActionBtn} ${styles.previewActionDanger}`}
                    onClick={() => void handleDeleteActivePreview()}
                    disabled={!previewSource.src && !activeTask}
                    title="删除当前卡片内容"
                  >
                    <DeleteOutlined />
                    <span>删除</span>
                  </button>
                  <button
                    type="button"
                    className={styles.previewActionBtn}
                    onClick={() => void handleSaveActivePreview()}
                    disabled={!previewSource.src}
                    title={downloadMeta?.dir ? `保存到当前工作台下载目录：${downloadMeta.dir}` : '保存到当前工作台下载目录'}
                  >
                    <DownloadOutlined />
                    <span>保存</span>
                  </button>
                </div>
                <PreviewStage
                  kind={previewSource.kind}
                  src={previewSource.src}
                  generating={previewSource.generating}
                  progress={previewSource.progress}
                  taskType={previewSource.taskType}
                  stage={previewSource.stage}
                  detail={previewSource.detail}
                  withImages={previewSource.withImages}
                  startedAt={previewSource.startedAt}
                  error={previewSource.error}
                  onImageClick={previewSource.kind === 'image' && previewSource.src ? openImagePreview : undefined}
                />
              </div>
              <PreviewTaskRail
                tasks={railTasks}
                activeId={activeTask?.id}
                runningCount={runningTaskCount}
                currentSceneId={activeSceneId || undefined}
                sceneTitles={sceneTitles}
                onSelect={selectPreviewTask}
              />
            </div>
          </div>
          <div className={`${styles.promptArea} ${promptExpanded ? styles.promptExpanded : ''}`}>
            <div className={styles.promptAreaHead}>
              <span className={styles.promptHeadTitle}>提示词</span>
              {/* 缩略图按生成顺序横向滚动，素材库入口始终可见。 */}
              <div className={styles.promptUploader}>
                {uploadedImages.length > 0 && (
                  <div
                    key={activeSceneId}
                    className={styles.promptUploadList}
                    onWheel={event => {
                      if (event.ctrlKey || event.shiftKey || event.deltaX) return;
                      const list = event.currentTarget;
                      if (list.scrollWidth > list.clientWidth) list.scrollLeft += event.deltaY;
                    }}
                  >
                    {uploadedImages.map((img, index) => (
                      <div key={`${index}-${img.length}-${img.slice(-16)}`} className={styles.promptUploadThumb} title={`第 ${index + 1} 张素材（顺序即生成顺序，点击查看大图）`}>
                        <img src={img} alt="" onClick={() => setReferencePreviewImage(img)} />
                        <span className={styles.promptUploadIndex}>{index + 1}</span>
                        <button
                          type="button"
                          className={styles.promptUploadRemove}
                          onClick={(event) => { event.stopPropagation(); void handleRemoveSceneImage(index); }}
                          title="移除这张图像"
                        >
                          <CloseCircleOutlined />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <Popover
                  open={materialPanelOpen}
                  onOpenChange={setMaterialPanelOpen}
                  trigger="click"
                  placement="top"
                  arrow={false}
                  destroyOnHidden
                  rootClassName={styles.materialPopover}
                  content={(
                    <MaterialLibraryPanel
                      sceneReady={Boolean(activeScene)}
                      appliedCount={uploadedImages.length}
                      onApply={handleApplyMaterialOrder}
                      onClose={() => setMaterialPanelOpen(false)}
                    />
                  )}
                >
                  <GlassControl aria-pressed={materialPanelOpen}
                    type="button"
                    className={`${styles.promptUploadBtn} ${materialPanelOpen ? styles.promptUploadBtnOpen : ''}`}
                    title="打开素材库：上传图像并按 1、2、3… 排好顺序，再应用到本分镜"
                  >
                    <PlusOutlined />
                    <span>素材</span>
                  </GlassControl>
                </Popover>
              </div>
              <div className={styles.charCards}>
                {selectedCharacterIds.map(cid => { const ch = characters.find(c => c.id === cid); return ch ? (
                  <GlassControl key={cid} className={styles.charCard} aria-pressed={!!activeScene?.selectedCharacterIds?.includes(cid)}
                    onClick={() => { if (!activeScene) return; const cur = activeScene.selectedCharacterIds || []; const next = cur.includes(cid) ? cur.filter(x => x !== cid) : [...cur, cid]; handleUpdateScene(activeScene.id, { selectedCharacterIds: next } as any); }}>
                    {ch.referenceImage ? <img src={ch.referenceImage} className={styles.charCardImg} alt="" /> : <UserOutlined />}
                    <span>{ch.name}</span>
                    {(activeScene?.selectedCharacterIds || []).includes(cid) && <span style={{color:'var(--accent)',fontSize:10,marginLeft:2}}>✓</span>}
                  </GlassControl>
                ) : null; })}
              </div>
              <button className={styles.expandBtn} onClick={togglePromptExpand} title={promptExpanded ? '收起' : '展开'}>
                {promptExpanded ? <DownOutlined /> : <UpOutlined />}
              </button>
              <span className={`${styles.promptStatus} ${getPromptStatusClassName()}`}>{getPromptStatusText()}</span>
              <div className={styles.promptMetaInfo}>
                <span className={styles.promptCount}>{promptCharCount} 字</span>
                <span className={styles.promptSceneMeta}>{activeScene ? `分镜 ${activeIdx + 1}` : '未选择'}</span>
              </div>
            </div>
            <textarea ref={promptTextareaRef} className={styles.promptInput} style={{ fontFamily: typo.font || undefined, fontSize: typo.size, letterSpacing: typo.letter, lineHeight: typo.line }} placeholder="输入提示词描述..." value={promptText} onChange={e => { const next = e.target.value; applyPromptRuntimeState(next, 'user'); setPromptStatus('editing'); savePrompt(); }} onBlur={() => savePrompt(true)} />
            <div className={styles.promptActions}>
              <Button size="small" icon={<ThunderboltOutlined />} onClick={handleInfer} loading={inferLoading} disabled={!getRequiredLibraryTemplate(previewMode)}>推理</Button>
              {previewMode === 'video' && matchedVoicePrompts.length > 0 && (
                <span
                  className={styles.voiceMatchHint}
                  title={`本分镜命中音色：${matchedVoicePrompts.map(v => v.name).join('、')}（推理时音色提示词将原封不动写入）`}
                >
                  <SoundOutlined /> 音色命中：{matchedVoicePrompts.map(v => v.name).join('、')}
                </span>
              )}
              {inferLoading && <Button size="small" danger icon={<CloseCircleOutlined />} onClick={cancelInfer}>取消推理</Button>}
              <Button size="small" icon={<BulbOutlined />} onClick={handleDirector} loading={directorLoading} disabled={!selectedDirectorTemplate}>AI导演</Button>
              {directorLoading && <Button size="small" danger icon={<CloseCircleOutlined />} onClick={cancelDirector}>取消AI导演</Button>}
              {directorResult && <Button size="small" icon={<EyeOutlined />} onClick={() => setDirectorPreviewOpen(true)}>预览</Button>}
              <Button size="small" icon={<FileTextOutlined />} onClick={handleStoryboard} loading={storyboardLoading} disabled={!selectedStoryboardTemplate}>故事板推理</Button>
              <Button
                size="small"
                icon={<PictureOutlined />}
                onClick={() => setReferenceManagerOpen(true)}
                title="上传参考图 / 设置视频首帧"
              >
                参考图{(activeScene?.videoReferenceImages?.length || 0) > 0 ? ` (${activeScene?.videoReferenceImages?.length})` : ''}
              </Button>
              {storyboardLoading && <Button size="small" danger icon={<CloseCircleOutlined />} onClick={cancelStoryboard}>取消</Button>}
            </div>
          </div>
        </div>

      </div>

      {/* 参数设置弹窗：双栏面板 + 参数胶囊 */}
      <Modal
        title={null}
        open={controlModalOpen}
        onCancel={() => setControlModalOpen(false)}
        footer={null}
        width={980}
        centered
        zIndex={1100}
        closable={false}
        className={styles.ctrlPanelModal}
      >
        <div className={styles.wsSetHead}>
          <span className={styles.wsSetBadge}><SettingOutlined /></span>
          <div className={styles.wsSetHeadText}>
            <div className={styles.wsSetTitle}>参数设置</div>
            <div className={styles.wsSetSub}>画面、风格与资源，一处调完</div>
          </div>
          <LensTabs label="生成类型" value={previewMode} onChange={switchPreviewMode} options={previewOptions} />
        </div>

        <div className={styles.wsSetBody}>
          {/* 左：画面与风格 */}
          <section className={styles.wsSetPanel}>
            <div className={styles.wsSetPanelHead}>
              <span className={styles.wsSetPanelIcon}><PictureOutlined /></span>
              <span className={styles.wsSetPanelTitle}>画面与风格</span>
              <span className={styles.wsSetPanelHint}>{previewMode === 'image' ? '图片生成' : '视频生成'}</span>
            </div>

            <div className={styles.wsSetField}>
              <div className={styles.wsSetLabel}>
                <span>风格</span>
                <span className={styles.wsSetValue}>{styleList.length > 0 ? `共 ${styleList.length} 个` : '暂无风格'}</span>
              </div>
              <Select
                label="生成风格"
                value={selectedStyleId}
                onChange={setSelectedStyleId}
                placeholder="选择生成风格（不选则按提示词原始描述）"
                allowClear
                style={{ width: '100%' }}
                options={styleList}
              />
            </div>

            <div className={styles.wsSetField}>
              <div className={styles.wsSetLabel}>
                <span>画面比例</span>
                <span className={styles.wsSetValue}>{imageRatio}</span>
              </div>
              <GlassChoiceGroup label="画面比例" value={imageRatio} className={styles.wsSetRatioGrid}>
                {IMAGE_RATIOS.map(ratio => {
                  const [size, name] = ratio.split(' ');
                  const preview = ratioPreviewSize(size);
                  const active = imageRatio === ratio;
                  return (
                    <GlassControl
                      key={ratio}
                      aria-pressed={active}
                      title={ratio}
                      className={`${styles.wsSetChip} ${styles.wsSetRatioChip}`}
                      onClick={() => setImageRatio(ratio)}
                    >
                      <span className={styles.wsSetRatioBox}>
                        <span className={styles.wsSetRatioFrame} style={preview} />
                      </span>
                      <span className={styles.wsSetRatioText}>
                        {size}
                        {name ? <em>{name}</em> : null}
                      </span>
                    </GlassControl>
                  );
                })}
              </GlassChoiceGroup>
            </div>

            {previewMode === 'image' ? (
              <>
                <div className={styles.wsSetField}>
                  <div className={styles.wsSetLabel}>
                    <span>图片画质</span>
                    <span className={styles.wsSetValue}>
                      {supportsImageQuality
                        ? (IMAGE_SIZE_OPTIONS.find(o => o.value === imageQuality)?.label || imageQuality)
                        : '当前模型不支持'}
                    </span>
                  </div>
                  <GlassChoiceGroup label="图片画质" value={imageQuality} className={styles.wsSetChips}>
                    {IMAGE_SIZE_OPTIONS.map(option => (
                      <GlassControl
                        key={option.value}
                        aria-pressed={imageQuality === option.value}
                        disabled={!supportsImageQuality}
                        className={`${styles.wsSetChip} ${styles.wsSetChipSm}`}
                        onClick={() => setImageQuality(option.value)}
                      >{option.label}</GlassControl>
                    ))}
                  </GlassChoiceGroup>
                </div>
                <div className={styles.wsSetField}>
                  <div className={styles.wsSetLabel}>
                    <span>质量等级</span>
                    <span className={styles.wsSetValue}>{IMAGE_QUALITY_LEVEL_OPTIONS.find(o => o.value === imageQualityLevel)?.label || imageQualityLevel}</span>
                  </div>
                  <GlassChoiceGroup label="质量等级" value={imageQualityLevel} className={styles.wsSetChips}>
                    {IMAGE_QUALITY_LEVEL_OPTIONS.map(option => (
                      <GlassControl
                        key={option.value}
                        aria-pressed={imageQualityLevel === option.value}
                        disabled={!supportsImageQuality}
                        className={`${styles.wsSetChip} ${styles.wsSetChipSm}`}
                        onClick={() => setImageQualityLevel(option.value)}
                      >{option.label}</GlassControl>
                    ))}
                  </GlassChoiceGroup>
                </div>
              </>
            ) : (
              <>
                <div className={styles.wsSetField}>
                  <div className={styles.wsSetLabel}>
                    <span>视频时长</span>
                    <span className={styles.wsSetValue}>{videoDuration} 秒</span>
                  </div>
                  <GlassChoiceGroup label="视频时长" value={videoDuration} className={`${styles.wsSetChips} ${styles.wsSetChipsGrid}`}>
                    {getVideoPreset(selVideoModel).durations.map(duration => (
                      <GlassControl
                        key={duration}
                        aria-pressed={videoDuration === duration}
                        className={`${styles.wsSetChip} ${styles.wsSetChipSm}`}
                        onClick={() => setVideoDuration(duration)}
                      >{duration}s</GlassControl>
                    ))}
                  </GlassChoiceGroup>
                </div>
                <div className={styles.wsSetField}>
                  <div className={styles.wsSetLabel}>
                    <span>清晰度</span>
                    <span className={styles.wsSetValue}>{videoQuality}</span>
                  </div>
                  <GlassChoiceGroup label="清晰度" value={videoQuality} className={styles.wsSetChips}>
                    {getVideoPreset(selVideoModel).qualities.map(quality => (
                      <GlassControl
                        key={quality}
                        aria-pressed={videoQuality === quality}
                        className={`${styles.wsSetChip} ${styles.wsSetChipSm}`}
                        onClick={() => setVideoQuality(quality)}
                      >{quality}</GlassControl>
                    ))}
                  </GlassChoiceGroup>
                </div>
              </>
            )}
          </section>

          {/* 右：资源配置 */}
          <section className={styles.wsSetPanel}>
            <div className={styles.wsSetPanelHead}>
              <span className={styles.wsSetPanelIcon}><ApiOutlined /></span>
              <span className={styles.wsSetPanelTitle}>资源配置</span>
              <span className={styles.wsSetPanelHint}>随项目保存</span>
            </div>

            <div className={styles.wsSetResList}>
              <div className={styles.wsSetResCard} onClick={() => setModelSettingsOpen(true)}>
                <span className={styles.wsSetResIcon}><ApiOutlined /></span>
                <div className={styles.wsSetResBody}>
                  <div className={styles.wsSetResTitle}>模型设置</div>
                  <div className={styles.wsSetResTags}>
                    <span className={styles.wsSetResTag}>推理 {selTextModel || '未选'}</span>
                    <span className={styles.wsSetResTag}>图像 {selImageModel || '未选'}</span>
                    <span className={styles.wsSetResTag}>视频 {selVideoModel || '未选'}</span>
                  </div>
                </div>
                <RightOutlined className={styles.wsSetResChevron} />
              </div>

              <div className={styles.wsSetResCard} onClick={() => setTemplateSelectOpen(true)}>
                <span className={styles.wsSetResIcon}><FileTextOutlined /></span>
                <div className={styles.wsSetResBody}>
                  <div className={styles.wsSetResTitle}>提示词模板</div>
                  <div className={styles.wsSetResTags}>
                    <span className={styles.wsSetResTag}>图片 {selectedImageTemplate?.name || '未选'}</span>
                    <span className={styles.wsSetResTag}>视频 {selectedVideoTemplate?.name || '未选'}</span>
                  </div>
                </div>
                <RightOutlined className={styles.wsSetResChevron} />
              </div>

              <div className={styles.wsSetResCard} onClick={openDownloadSettings}>
                <span className={styles.wsSetResIcon}><FolderOpenOutlined /></span>
                <div className={styles.wsSetResBody}>
                  <div className={styles.wsSetResTitle}>下载位置</div>
                  <div className={styles.wsSetResTags}>
                    <span className={styles.wsSetResTag}>
                      {downloadMeta?.dir ? String(downloadMeta.dir).split(/[\\/]/).filter(Boolean).slice(-1)[0] : '默认目录'}
                    </span>
                  </div>
                </div>
                <RightOutlined className={styles.wsSetResChevron} />
              </div>
            </div>

            <div className={styles.wsSetTip}>
              <InfoCircleOutlined />
              <span>参数改动即时生效，并随当前项目保存；切换分镜不会重置。</span>
            </div>
          </section>
        </div>

        <div className={styles.wsSetFoot}>
          <span className={styles.wsSetFootHint}>
            <InfoCircleOutlined /> 图片与视频可分别配置，互不影响
          </span>
          <Button type="primary" className={styles.wsSetDone} onClick={() => setControlModalOpen(false)}>完成</Button>
        </div>
      </Modal>

      {/* 图片全屏预览弹窗 */}
      <Modal
        open={imageFullPreviewOpen}
        onCancel={() => setImageFullPreviewOpen(false)}
        footer={null}
        width="85vw"
        centered
        className={styles.fullPreviewModal}
        closable
        destroyOnHidden
      >
        {previewImg && (
          <div className={styles.fullPreviewContent}>
            <img src={previewImg} className={styles.fullPreviewImg} alt="预览大图" />
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              className={styles.fullPreviewDownloadBtn}
              onClick={() => downloadPreviewImage(previewImg)}
            >
              下载图片
            </Button>
          </div>
        )}
      </Modal>

      {/* 当前分镜的视频推理参考图 */}
      <Modal
        title={null}
        open={referenceManagerOpen}
        onCancel={() => setReferenceManagerOpen(false)}
        footer={null}
        width={760}
        centered
        className={`${styles.ctrlModal} ${styles.referenceModal}`}
      >
        <div className={styles.ctrlModalHead}>
          <PictureOutlined style={{fontSize:16,color:'var(--accent)'}} />
          <span>分镜 {activeIdx + 1} · 视频推理参考图</span>
        </div>
        <div className={styles.ctrlModalBody}>
          <div className={styles.referenceToolbar}>
            <span className={styles.referenceHint}>参考图会同时参与视频提示词推理与视频生成；开启首帧后，分镜画面也会一起发送给模型。</span>
            <Button type="primary" icon={<UploadOutlined />} loading={referenceSaving} onClick={handleUploadReferenceImages}>上传图片</Button>
          </div>
          <div className={styles.referenceFirstFrame}>
            <div className={styles.referenceFirstFrameText}>
              <div className={styles.referenceFirstFrameTitle} data-choice-caption="">用当前分镜画面作首帧</div>
              <div className={styles.referenceHint}>
                {previewImg ? '开启后，生成视频时会把这张画面当作首帧素材传给模型' : '当前分镜还没有图片，先生成图片后再开启'}
              </div>
            </div>
            <Switch aria-label="用当前分镜画面作首帧"
              checked={Boolean(activeScene?.useKeyFrameAsVideoFirstFrame)}
              disabled={!previewImg || !activeScene}
              onChange={(checked) => {
                if (!activeScene) return;
                void handleUpdateScene(activeScene.id, { useKeyFrameAsVideoFirstFrame: checked } as any);
                message.success(checked ? '已开启：分镜画面将作为视频首帧' : '已关闭：不再发送分镜画面作为首帧');
              }}
            />
          </div>
          {(activeScene?.videoReferenceImages?.length || 0) === 0 ? (
            <div className={styles.referenceEmpty}><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前分镜暂无参考图" /></div>
          ) : (
            <div className={styles.referenceGrid}>
              {activeScene?.videoReferenceImages?.map((image, index) => (
                <div
                  key={`${index}-${image.length}`}
                  role="button"
                  tabIndex={0}
                  className={styles.referenceCard}
                  onClick={() => setReferencePreviewImage(image)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setReferencePreviewImage(image);
                    }
                  }}
                >
                  <img src={image} alt={`参考图 ${index + 1}`} />
                  <span className={styles.referenceIndex}>参考图 {index + 1}</span>
                  <button
                    type="button"
                    title="删除参考图"
                    className={styles.referenceDeleteButton}
                    onClick={(event) => { event.stopPropagation(); setReferenceDeleteTarget({ sceneId: activeScene.id, index }); }}
                  >
                    <DeleteOutlined />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={!!referencePreviewImage}
        onCancel={() => setReferencePreviewImage(null)}
        footer={null}
        width="auto"
        centered
        className={styles.referencePreviewModal}
      >
        {referencePreviewImage && <img src={referencePreviewImage} alt="参考图预览" className={styles.referencePreviewImage} />}
      </Modal>

      <Modal
        title={null}
        open={!!referenceDeleteTarget}
        onCancel={() => { if (!referenceSaving) setReferenceDeleteTarget(null); }}
        footer={null}
        width={420}
        centered
        closable={!referenceSaving}
        className={`${styles.ctrlModal} ${styles.referenceConfirmModal}`}
      >
        <div className={styles.referenceConfirmBody}>
          <div className={styles.referenceConfirmIcon}><DeleteOutlined /></div>
          <div className={styles.referenceConfirmTitle}>删除这张参考图？</div>
          <div className={styles.referenceConfirmText}>删除后，该图片将不再发送给当前分镜的视频多模态模型。</div>
          {referenceDeleteTarget && projectRef.current?.script.find(scene => scene.id === referenceDeleteTarget.sceneId)?.videoReferenceImages?.[referenceDeleteTarget.index] && (
            <img
              src={projectRef.current.script.find(scene => scene.id === referenceDeleteTarget.sceneId)?.videoReferenceImages?.[referenceDeleteTarget.index]}
              alt="待删除参考图"
              className={styles.referenceConfirmImage}
            />
          )}
          <div className={styles.referenceConfirmActions}>
            <Button disabled={referenceSaving} onClick={() => setReferenceDeleteTarget(null)}>取消</Button>
            <Button danger type="primary" loading={referenceSaving} onClick={handleDeleteReferenceImage}>确认删除</Button>
          </div>
        </div>
      </Modal>

      <BatchGenerateModal
        open={batchOpen}
        sceneCount={batchSceneStats.total}
        readyCount={batchSceneStats.ready}
        skippedCount={batchSceneStats.skipped}
        imageTotal={batchSceneStats.images}
        running={batchRunning}
        progress={batchProgress}
        onClose={() => {
          setBatchOpen(false);
          if (!batchRunning) setBatchProgress(null);
        }}
        onStart={startBatchGenerate}
        onStop={stopBatchGenerate}
      />
      <Modal title="添加分镜" open={addConfirmOpen} onCancel={() => setAddConfirmOpen(false)} onOk={doAddScene} okText="确认添加" cancelText="取消" centered width={400}><p style={{color:'var(--fg)',fontSize:14}}>在当前分镜 <strong style={{color:'var(--accent)'}}>分镜 {activeIdx + 1}</strong> 之后插入一个新分镜？</p></Modal>
      <Modal title="删除分镜" open={deleteConfirmOpen} onCancel={() => setDeleteConfirmOpen(false)} onOk={doDeleteScene} okText="确认删除" cancelText="取消" okButtonProps={{danger:true}} centered width={400}><p style={{color:'var(--fg)',fontSize:14}}>确定要删除 <strong style={{color:'var(--danger)'}}>分镜 {activeIdx + 1}</strong> 吗？</p></Modal>
      <Modal title={null} open={characterModalVisible} onCancel={()=>setCharacterModalVisible(false)} onOk={async () => { if (!project) return; await handleUpdateProject({ ...project, script: project.script.map(s => ({ ...s, availableCharacterIds: selectedCharacterIds })) }); setCharacterModalVisible(false); }} okText="确认" cancelText="取消" width={720} centered className={`${styles.ctrlModal} ${styles.charModal}`}>
        <div className={styles.ctrlModalHead}><UserOutlined style={{fontSize:16,color:'var(--accent)'}} /><span>角色选择</span></div>
        <div className={styles.ctrlModalBody}>
          {characters.length === 0 ? <div className={styles.ctrlEmpty}><Empty description="暂无角色" /></div> : <div className={styles.charGrid}>{characters.map(c => <CharacterSelectCard key={c.id} character={c} isSelected={selectedCharacterIds.includes(c.id)} onToggle={(id) => setSelectedCharacterIds(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])} />)}</div>}
        </div>
      </Modal>
      <DeclarationModal
        open={declarationModalOpen}
        value={effectiveDeclaration}
        defaultText={AI_GENERATION_DECLARATION}
        isCustom={!!customDeclaration.trim()}
        sceneLabel={activeScene ? `分镜 ${activeIdx + 1}` : undefined}
        onCancel={() => setDeclarationModalOpen(false)}
        onSubmit={handleSubmitDeclaration}
      />
      <VoiceManagerModal
        visible={voiceModalVisible}
        onClose={() => setVoiceModalVisible(false)}
        cards={projectVoiceCards}
        onChangeCards={handleVoiceCardsChange}
        projectName={project.name}
        currentSceneText={voiceMatchText}
        previewMode={previewMode}
        voiceTemplate={selectedVoiceTemplate ? { id: selectedVoiceTemplate.id, name: selectedVoiceTemplate.name } : undefined}
        textModel={selTextModel}
        textModelProviderId={(resolveModelConfig(selTextModel) as any)?.providerId}
      />
      <Modal title={null} open={directorPreviewOpen} onCancel={() => setDirectorPreviewOpen(false)} footer={[<Button key="cancel" onClick={() => setDirectorPreviewOpen(false)}>取消</Button>,<Button key="apply" type="primary" onClick={applyDirectorResult}>应用到提示词</Button>]} width={760} centered className={`${styles.ctrlModal} ${styles.directorModal}`}><div className={styles.ctrlModalHead}><BulbOutlined style={{fontSize:16,color:'var(--accent)'}} /><span>AI导演优化结果</span></div><div className={styles.ctrlModalBody}><pre className={styles.directorResultBox}>{directorResult}</pre></div></Modal>

      {/* 工作台下载设置：每个工作台独立保存，互不影响 */}
      <Modal title={null} open={downloadSettingsOpen} onCancel={() => setDownloadSettingsOpen(false)} footer={null} width={560} centered zIndex={1200} className={styles.tplModal}>
        <div className={styles.tplModalHead}><FolderOpenOutlined style={{fontSize:16,color:'var(--accent)'}} /><span>工作台下载设置</span></div>
        <div className={styles.tplModalBody}>
          <div className={styles.modelHint}>
            下载位置仅对当前工作台「{workspaceDownloadName}」生效。每个工作台各自保存自己的下载位置，切换工作台不会互相影响。
          </div>
          <div className={styles.tplGroup}>
            <div className={styles.tplGroupTitle}><span className={styles.tplGroupIcon}><DownloadOutlined /></span>下载保存位置</div>
            <Input
              value={downloadMetaLoading ? '正在读取...' : (downloadMeta?.dir || '未设置（将使用浏览器默认下载目录）')}
              readOnly
              title={downloadMeta?.dir || ''}
            />
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              <Button
                type="primary"
                icon={<FolderOpenOutlined />}
                loading={downloadPicking}
                onClick={() => void handlePickDownloadDir()}
                disabled={!downloadMeta?.supportsPicker}
              >
                选择文件夹
              </Button>
              <Button
                icon={<FolderOpenOutlined />}
                onClick={() => void handleOpenDownloadDir()}
                disabled={!downloadMeta?.dir}
              >
                打开文件夹
              </Button>
              <Button onClick={() => void handleResetDownloadDir()} disabled={!downloadMeta?.configured}>
                恢复默认
              </Button>
            </div>
            <div className={styles.modelHint} style={{ marginTop: 10 }}>
              默认位置：{downloadMeta?.defaultDir || '系统下载目录'}（按工作台自动生成，工作台之间相互隔离）
            </div>
            <Checkbox
              style={{ marginTop: 10 }}
              checked={downloadMeta?.autoOpen === true}
              onChange={(event) => handleToggleDownloadAutoOpen(event.target.checked)}
            >
              保存完成后自动打开下载文件夹
            </Checkbox>
          </div>
          <div className={styles.tplGroup}>
            <div className={styles.tplGroupTitle}><span className={styles.tplGroupIcon}><PictureOutlined /></span>保存规则</div>
            <div className={styles.modelHint}>图片统一保存为 PNG，视频保存为 MP4；同名文件自动追加序号，不会覆盖已有文件。</div>
            <div className={styles.modelHint}>分镜预览、任务历史、分镜视频等所有下载入口都会保存到当前工作台设置的目录。</div>
            {downloadMeta && !downloadMeta.supportsPicker && (
              <div className={styles.modelHint}>当前环境不支持选择文件夹，将走浏览器默认下载。</div>
            )}
          </div>
        </div>
        <div className={styles.tplModalFooter}><Button type="primary" onClick={() => setDownloadSettingsOpen(false)}>完成</Button></div>
      </Modal>

      {/* 模型设置 + 自定义视频 + 模板弹窗 (保持原样) */}
      <Modal title={null} open={modelSettingsOpen} onCancel={() => setModelSettingsOpen(false)} footer={null} width={560} centered zIndex={1200} className={styles.tplModal}>
        <div className={styles.tplModalHead}><ApiOutlined style={{fontSize:16,color:'var(--accent)'}} /><span>模型设置</span></div>
        <div className={styles.tplModalBody}>
          <div className={styles.modelHint}>模型按「图像 / 视频 / 推理」分类直接选择，可分别来自不同 API 平台，无需切换平台。</div>
          <div className={styles.tplGroup}><div className={styles.tplGroupTitle}><span className={styles.tplGroupIcon}><PictureOutlined /></span>图像模型</div><Select label="图像模型" size="small" className={styles.modalSelect} value={toSelectedModelValue(providers, selImageModel, modelProviderMap[selImageModel || ''])} onChange={(v) => handleSelectModel(v, setSelImageModel)} placeholder={imageModelCount > 0 ? '选择图像模型（按平台分组）' : '暂无图像模型'} allowClear style={{width:'100%'}} options={imageModelGroups} /></div>
          <div className={styles.tplGroup}><div className={styles.tplGroupTitle}><span className={styles.tplGroupIcon}><VideoCameraOutlined /></span>视频模型</div><Select label="视频模型" size="small" className={styles.modalSelect} value={toSelectedModelValue(providers, selVideoModel, modelProviderMap[selVideoModel || ''])} onChange={(v) => { handleSelectModel(v, setSelVideoModel); const modelId = parseModelValue(v).modelId; const preset = getVideoPreset(modelId); if (!preset.durations.includes(videoDuration)) setVideoDuration(preset.durations[0]); if (!preset.qualities.includes(videoQuality)) setVideoQuality(preset.qualities[preset.qualities.length - 1]); }} placeholder={videoModelCount > 0 ? '选择视频模型（按平台分组）' : '暂无视频模型'} allowClear style={{width:'100%'}} options={videoModelGroups} /></div>
          <div className={styles.tplGroup}>
            <div className={styles.tplGroupTitle}><span className={styles.tplGroupIcon}><VideoCameraOutlined /></span>豆包内置通道</div>
            <div className={styles.modelHint}>
              豆包已从上面的视频模型选择器里独立出来：模型、参数、登录态统一在顶栏「豆包配置」弹窗里管理。
              当前状态：{doubaoEnabled ? `已启用 · ${doubaoModelLabel(resolveDoubaoModelId(doubaoConfig))}` : '未启用'}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <Button size="small" onClick={() => { setModelSettingsOpen(false); setDoubaoModalOpen(true); }}>打开豆包配置</Button>
            </div>
          </div>
          <div className={styles.tplGroup}><div className={styles.tplGroupTitle}><span className={styles.tplGroupIcon}><ThunderboltOutlined /></span>推理模型（文本·AI导演）</div><Select label="推理模型" size="small" className={styles.modalSelect} value={toSelectedModelValue(providers, selTextModel, modelProviderMap[selTextModel || ''])} onChange={(v) => handleSelectModel(v, setSelTextModel)} placeholder={textModelCount > 0 ? '选择推理模型（按平台分组）' : '暂无文本模型'} allowClear style={{width:'100%'}} options={textModelGroups} /></div>
        </div>
        <div className={styles.tplModalFooter}><Button type="primary" onClick={() => setModelSettingsOpen(false)}>完成</Button></div>
      </Modal>

      <Modal title={null} open={templateSelectOpen} onCancel={() => setTemplateSelectOpen(false)} footer={null} width={500} centered zIndex={1200} className={styles.tplModal}><div className={styles.tplModalHead}><FileTextOutlined style={{fontSize:16,color:'var(--accent)'}} /><span>提示词模板</span></div><div className={styles.tplModalBody}>{(['image','video','director','storyboard','voice'] as const).map(type => { const templates = templatesByType[type]; const selId = getSelectedTemplateId(type); return (<div key={type} className={styles.tplGroup}><div className={styles.tplGroupTitle}><span className={styles.tplGroupIcon}>{TEMPLATE_TYPE_ICONS[type]}</span>{TEMPLATE_TYPE_LABELS[type]}</div>{templates.length === 0 ? <div className={styles.tplEmpty}>暂无{type==='image'?'图片':type==='video'?'视频':type==='storyboard'?'故事板':type==='voice'?'音色':'导演'}模板</div> : <Select label={TEMPLATE_TYPE_LABELS[type]} size="small" className={styles.modalSelect} value={selId} onChange={(v) => setSelectedTemplateId(type, v)} placeholder={`选择${TEMPLATE_TYPE_LABELS[type]}`} allowClear style={{width:'100%'}} options={templates} />}</div>); })}</div><div className={styles.tplModalFooter}><Button onClick={() => setTemplateSelectOpen(false)}>完成</Button></div></Modal>

      {/* 豆包配置：模型 / 参数 / 登录态（与 API 视频模型选择器完全解耦） */}
      <DoubaoConfigModal
        open={doubaoModalOpen}
        onClose={() => setDoubaoModalOpen(false)}
        onSaved={(saved) => {
          setDoubaoConfigState(saved);
          setDoubaoAccounts(listDoubaoAccounts());
          setSceneAccountTick((prev) => prev + 1);
        }}
      />
    </div>
  );
};

export default Workspace;
