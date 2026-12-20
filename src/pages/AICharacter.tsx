import * as React from 'react';
import { useState, useEffect, useMemo } from 'react';
import { Input, Space, Modal, Upload, Tooltip } from 'antd';
import { Select } from '../components/common/GlassSelect';
import { Button, GlassControl } from '../components/common/LiquidGlass';
import { appMessage as message } from '../utils/antdApp';
import { SendOutlined, LoadingOutlined, DeleteOutlined, ImportOutlined, ThunderboltOutlined, PlusOutlined, CopyOutlined, DownloadOutlined, PictureOutlined, ClearOutlined, ExclamationCircleOutlined, FormatPainterOutlined, RobotOutlined } from '@ant-design/icons';
import { useRecoilState } from 'recoil';
import { v4 as uuidv4 } from 'uuid';
import { aiService, CharacterPromptTemplatePreset } from '../services/aiService';
import { preloadImage } from '../utils/imageUtils';
import { fetch } from '../utils/httpClient';
import { saveImageToLocal, notifySaveResult } from '../utils/saveImageLocal';
import { saveCharacter, openDatabase, getAllStyles, getAllPromptTemplates } from '../services/database';
import { saveMedia, getMedia } from '../services/mediaService';
import { loadApiProviders } from '../services/secureStorage';
import { IMAGE_PARAMS_APPLIED_EVENT, getActiveImageParams, toCharacterRatio } from '../services/imageParamProfiles';
import { modelSupportsImageSize } from '../services/imageModelProfiles';
import { findProviderForModel, parseModelValue } from '../utils/modelCatalog';
import { characterListState } from '../store/projectStore';
import { Character, Style, ApiProvider, PromptTemplate } from '../types';
import AIRoleRecognitionModal from '../components/AIRoleRecognitionModal';
import { ReferenceTile, TaskAction, TaskCard, TaskRail } from '../components/layout/GenerationCards';
import generation from '../components/layout/GenerationCards.module.css';
import finish from '../components/layout/CardFinish.module.css';
import styles from './AICharacter.module.css';

interface GeneratedCharacter {
  id: string;
  prompt: string;
  imageUrl: string;
  status: 'generating' | 'completed' | 'failed';
  createdAt: Date;
  aspectRatio?: string;
  imageSize?: string;
  loadingProgress?: number; // 图片下载进度 0-100
}

const aspectRatioOptions = [
  { label: '16:9 横屏', value: '16:9' },
  { label: '9:16 手机竖屏', value: '9:16' },
  { label: '4:3 横版', value: '4:3' },
  { label: '3:4 竖版', value: '3:4' },
  { label: '1:1 方形', value: '1:1' },
  { label: '3:2 标准', value: '3:2' },
  { label: '2:3 肖像', value: '2:3' },
  { label: '21:9 超宽', value: '21:9' },
];

const imageSizeOptions = [
  { label: '1K 标准', value: '1K' },
  { label: '2K 高清', value: '2K' },
  { label: '4K 超清', value: '4K' },
];

const imageQualityOptions = [
  { label: 'auto 自动', value: 'auto' },
  { label: 'low 低质量', value: 'low' },
  { label: 'medium 标准', value: 'medium' },
  { label: 'high 高质量', value: 'high' },
];

const PROMPT_STORAGE_KEY = 'ai_character_prompt';
const ASPECT_RATIO_STORAGE_KEY = 'ai_character_aspect_ratio';
const IMAGE_SIZE_STORAGE_KEY = 'ai_character_image_size';
const IMAGE_QUALITY_STORAGE_KEY = 'ai_character_image_quality';
const STYLE_STORAGE_KEY = 'ai_character_style';
const TEMPLATE_PRESET_STORAGE_KEY = 'ai_character_template_preset';

const characterTemplateOptions: Array<{ label: string; value: CharacterPromptTemplatePreset }> = [
  { label: '四视图模板', value: 'four_view' },
  { label: '艺术身份板模板', value: 'identity_board' },
];

interface CardActions {
  handleDelete: (id: string) => void;
  handleRetry: (character: GeneratedCharacter) => void;
  handleOpenCardPreview: (character: GeneratedCharacter) => void;
  handleImportToLibrary: (character: GeneratedCharacter) => void;
}

const CharacterTaskCard = React.memo(function CharacterTaskCard({ character, actions }: {
  character: GeneratedCharacter;
  actions: React.MutableRefObject<CardActions>;
}) {
  return (
    <TaskCard status={character.status} prompt={character.prompt} image={character.imageUrl}
      progress={character.loadingProgress} date={new Date(character.createdAt).toLocaleDateString()}
      format={[character.aspectRatio, character.imageSize].filter(Boolean).join(' · ')}
      onPreview={() => actions.current.handleOpenCardPreview(character)}>
      {character.status === 'completed' && (
        <>
          <TaskAction label="导入角色库" onClick={() => actions.current.handleImportToLibrary(character)}><ImportOutlined /></TaskAction>
          <TaskAction label="查看大图" onClick={() => actions.current.handleOpenCardPreview(character)}><PictureOutlined /></TaskAction>
        </>
      )}
      {character.status === 'failed' && (
        <TaskAction label="重试" onClick={() => actions.current.handleRetry(character)}><SendOutlined /></TaskAction>
      )}
      <TaskAction label="删除" danger onClick={() => actions.current.handleDelete(character.id)}><DeleteOutlined /></TaskAction>
    </TaskCard>
  );
});

const AICharacter: React.FC = () => {
  // 从 localStorage 加载持久化的提示词和参数
  const [prompt, setPrompt] = useState(() => {
    return localStorage.getItem(PROMPT_STORAGE_KEY) || '';
  });
  const [aspectRatio, setAspectRatio] = useState(() => {
    return localStorage.getItem(ASPECT_RATIO_STORAGE_KEY) || '16:9';
  });
  const [imageSize, setImageSize] = useState(() => {
    return localStorage.getItem(IMAGE_SIZE_STORAGE_KEY) || '4K';
  });
  const [imageQuality, setImageQuality] = useState(() => {
    return localStorage.getItem(IMAGE_QUALITY_STORAGE_KEY) || 'auto';
  });
  const [history, setHistory] = useState<GeneratedCharacter[]>([]);
  const [characters, setCharacters] = useRecoilState(characterListState);
  const [optimizing, setOptimizing] = useState(false);
  const [customImages, setCustomImages] = useState<string[]>([]);
  const [previewImage, setPreviewImage] = useState<string>('');
  const [previewVisible, setPreviewVisible] = useState(false);
  const [roleRecognitionOpen, setRoleRecognitionOpen] = useState(false);
  
  // 角色卡片预览弹窗状态
  const [cardPreviewVisible, setCardPreviewVisible] = useState(false);
  const [previewCharacter, setPreviewCharacter] = useState<GeneratedCharacter | null>(null);
  const [clearAllModalOpen, setClearAllModalOpen] = useState(false);
  
  // 风格选择状态
  const [styleList, setStyleList] = useState<Style[]>([]);
  const [selectedStyleId, setSelectedStyleId] = useState<string | undefined>(() => {
    return localStorage.getItem(STYLE_STORAGE_KEY) || undefined;
  });
  const [templatePreset, setTemplatePreset] = useState<CharacterPromptTemplatePreset>(() => {
    const saved = localStorage.getItem(TEMPLATE_PRESET_STORAGE_KEY);
    return saved === 'identity_board' ? 'identity_board' : 'four_view';
  });
  // 提示词库"角色生成"类型模板（方案A：与内置预设并列展示）
  const [libCharTemplates, setLibCharTemplates] = useState<PromptTemplate[]>([]);
  const templateOptions = useMemo(() => [
    ...characterTemplateOptions,
    ...(libCharTemplates.length ? [{
      label: '提示词库模板',
      options: libCharTemplates.map(t => ({ label: t.name, value: 'lib:' + t.id })),
    }] : []),
  ], [libCharTemplates]);
  const [libSelectedTemplateId, setLibSelectedTemplateId] = useState<string | undefined>(() => localStorage.getItem('ac_lib_char_template') || undefined);

  useEffect(() => {
    getAllPromptTemplates()
      .then(tpls => {
        const chars = tpls.filter(t => t.type === 'character');
        setLibCharTemplates(chars);
        // 恢复的模板已被删除时清空选择，避免 Select 显示裸 id
        setLibSelectedTemplateId(prev => {
          if (prev && !chars.some(t => t.id === prev)) {
            localStorage.removeItem('ac_lib_char_template');
            return undefined;
          }
          return prev;
        });
      })
      .catch(() => setLibCharTemplates([]));
  }, []);

  // 模型配置
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [selPlatformId, setSelPlatformId] = useState<string | undefined>(() => localStorage.getItem('ac_platform') || undefined);
  const [selImagePlatformId, setSelImagePlatformId] = useState<string | undefined>(() => localStorage.getItem('ac_image_platform') || undefined);
  const [selTextPlatformId, setSelTextPlatformId] = useState<string | undefined>(() => localStorage.getItem('ac_text_platform') || undefined);
  const [selImageModel, setSelImageModel] = useState<string | undefined>(() => localStorage.getItem('ac_image_model') || undefined);
  const [selTextModel, setSelTextModel] = useState<string | undefined>(() => localStorage.getItem('ac_text_model') || undefined);

  // 跨平台模型目录：图像 / 推理分别选择，可来自不同平台
  const enabledProviders = useMemo(() => providers.filter(p => p.enabled !== false), [providers]);
  // 模型 → 平台（选择时记录，可区分同名模型）
  const [modelProviderMap, setModelProviderMap] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('ac_model_provider_map') || '{}') || {}; } catch { return {}; }
  });
  useEffect(() => {
    try { localStorage.setItem('ac_model_provider_map', JSON.stringify(modelProviderMap)); } catch { /* ignore */ }
  }, [modelProviderMap]);
  // 图像 / 文本 各自先选 API 平台，再选该平台的模型
  const imagePlatformOptions = useMemo(
    () => enabledProviders
      .filter(p => (p.models || []).some(m => m.category === 'image'))
      .map(p => ({ label: p.name, value: p.id })),
    [enabledProviders],
  );
  const textPlatformOptions = useMemo(
    () => enabledProviders
      .filter(p => (p.models || []).some(m => m.category === 'text'))
      .map(p => ({ label: p.name, value: p.id })),
    [enabledProviders],
  );
  const imageModelOptions = useMemo(() => {
    const provider = enabledProviders.find(p => p.id === selImagePlatformId);
    return (provider?.models || [])
      .filter(m => m.category === 'image')
      .map(m => ({ label: m.name || m.id, value: provider!.id + '::' + m.id }));
  }, [enabledProviders, selImagePlatformId]);
  const textModelOptions = useMemo(() => {
    const provider = enabledProviders.find(p => p.id === selTextPlatformId);
    return (provider?.models || [])
      .filter(m => m.category === 'text')
      .map(m => ({ label: m.name || m.id, value: provider!.id + '::' + m.id }));
  }, [enabledProviders, selTextPlatformId]);

  // 平台默认值：已选模型所属平台 > 第一个有该类型模型的平台
  useEffect(() => {
    if (!enabledProviders.length) return;
    if (!selImagePlatformId) {
      const fromModel = selImageModel ? findProviderForModel(enabledProviders, selImageModel, modelProviderMap[selImageModel]) : undefined;
      const target = fromModel || enabledProviders.find(p => (p.models || []).some(m => m.category === 'image'));
      if (target) {
        setSelImagePlatformId(target.id);
        if (!selImageModel) {
          const first = (target.models || []).find(m => m.category === 'image');
          if (first) {
            setSelImageModel(first.id);
            setModelProviderMap(prev => (prev[first.id] === target.id ? prev : { ...prev, [first.id]: target.id }));
          }
        }
      }
    }
    if (!selTextPlatformId) {
      const fromModel = selTextModel ? findProviderForModel(enabledProviders, selTextModel, modelProviderMap[selTextModel]) : undefined;
      const target = fromModel || enabledProviders.find(p => (p.models || []).some(m => m.category === 'text'));
      if (target) {
        setSelTextPlatformId(target.id);
        if (!selTextModel) {
          const first = (target.models || []).find(m => m.category === 'text');
          if (first) {
            setSelTextModel(first.id);
            setModelProviderMap(prev => (prev[first.id] === target.id ? prev : { ...prev, [first.id]: target.id }));
          }
        }
      }
    }
  }, [enabledProviders, selImagePlatformId, selTextPlatformId, selImageModel, selTextModel, modelProviderMap]);

  // 已选平台但模型为空/不属于该平台时，自动选中该平台第一个对应模型
  useEffect(() => {
    if (!enabledProviders.length) return;
    if (selImagePlatformId) {
      const provider = enabledProviders.find(p => p.id === selImagePlatformId);
      const models = (provider?.models || []).filter(m => m.category === 'image');
      if (models.length && !models.some(m => m.id === selImageModel)) {
        setSelImageModel(models[0].id);
        setModelProviderMap(prev => (prev[models[0].id] === selImagePlatformId ? prev : { ...prev, [models[0].id]: selImagePlatformId }));
      }
    }
    if (selTextPlatformId) {
      const provider = enabledProviders.find(p => p.id === selTextPlatformId);
      const models = (provider?.models || []).filter(m => m.category === 'text');
      if (models.length && !models.some(m => m.id === selTextModel)) {
        setSelTextModel(models[0].id);
        setModelProviderMap(prev => (prev[models[0].id] === selTextPlatformId ? prev : { ...prev, [models[0].id]: selTextPlatformId }));
      }
    }
  }, [enabledProviders, selImagePlatformId, selImageModel, selTextPlatformId, selTextModel]);

  useEffect(() => {
    try {
      if (selImagePlatformId) localStorage.setItem('ac_image_platform', selImagePlatformId);
      if (selTextPlatformId) localStorage.setItem('ac_text_platform', selTextPlatformId);
    } catch { /* ignore */ }
  }, [selImagePlatformId, selTextPlatformId]);

  const handleChangePlatform = (providerId: string | undefined, kind: 'image' | 'text') => {
    const provider = enabledProviders.find(p => p.id === providerId);
    if (kind === 'image') {
      setSelImagePlatformId(providerId);
      const first = (provider?.models || []).find(m => m.category === 'image');
      if (first) {
        setSelImageModel(first.id);
        setModelProviderMap(prev => ({ ...prev, [first.id]: provider!.id }));
      } else {
        setSelImageModel(undefined);
      }
    } else {
      setSelTextPlatformId(providerId);
      const first = (provider?.models || []).find(m => m.category === 'text');
      if (first) {
        setSelTextModel(first.id);
        setModelProviderMap(prev => ({ ...prev, [first.id]: provider!.id }));
      } else {
        setSelTextModel(undefined);
      }
    }
  };

  const handleSelectModel = (value: string | undefined, setter: (modelId: string | undefined) => void) => {
    const { providerId, modelId } = parseModelValue(value);
    setter(modelId);
    if (providerId && modelId) {
      setModelProviderMap(prev => (prev[modelId] === providerId ? prev : { ...prev, [modelId]: providerId }));
    }
  };
  const completedCount = useMemo(
    () => history.filter((item) => item.status === 'completed').length,
    [history],
  );
  const generatingCount = useMemo(
    () => history.filter((item) => item.status === 'generating').length,
    [history],
  );
  const failedCount = useMemo(
    () => history.filter((item) => item.status === 'failed').length,
    [history],
  );
  const resolveModelConfig = (modelId?: string) => {
    if (!modelId) return { error: '请选择模型' };
    // 跨平台：自动查找模型所属平台（推理与图像可来自不同平台）
    const provider = findProviderForModel(providers, modelId, modelProviderMap[modelId]);
    if (!provider) return { error: `模型 "${modelId}" 未关联API平台，请在设置中添加该模型` };
    return { providerId: provider.id, model: modelId };
  };

  useEffect(() => {
    loadApiProviders().then(p => { setProviders(p.filter(x => x.enabled !== false)); }).catch(() => {});
  }, []);

  // 设置页「应用到生成」：同步比例 / 画质 / 图像模型到 AI 角色生成参数
  const applyImageParamsProfile = (detail: {
    aspectRatio?: string; imageSize?: string; quality?: string; model?: string; providerId?: string;
  } | null | undefined) => {
    if (!detail) return;
    if (detail.aspectRatio) setAspectRatio(toCharacterRatio(detail.aspectRatio));
    if (detail.imageSize) setImageSize(detail.imageSize);
    if (detail.quality) setImageQuality(detail.quality);
    if (detail.model) setSelImageModel(detail.model);
    if (detail.providerId) setSelPlatformId(detail.providerId);
  };
  useEffect(() => {
    const active = getActiveImageParams();
    if (active) {
      const seen = Number(localStorage.getItem('ac_image_params_seen') || 0);
      if (active.updatedAt > seen) {
        applyImageParamsProfile(active);
        localStorage.setItem('ac_image_params_seen', String(active.updatedAt));
      }
    }
    const handler = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      applyImageParamsProfile(detail);
      if (detail?.updatedAt) localStorage.setItem('ac_image_params_seen', String(detail.updatedAt));
      message.success('已应用图像参数：' + [detail?.aspectRatio, detail?.imageSize].filter(Boolean).join(' · '));
    };
    window.addEventListener(IMAGE_PARAMS_APPLIED_EVENT, handler as EventListener);
    return () => window.removeEventListener(IMAGE_PARAMS_APPLIED_EVENT, handler as EventListener);
  }, []);
  useEffect(() => { if (selPlatformId) localStorage.setItem('ac_platform', selPlatformId); else localStorage.removeItem('ac_platform'); }, [selPlatformId]);
  // 模型选择改为跨平台（图像 / 推理可分属不同平台），不再依赖平台切换
  useEffect(() => { if (selImageModel) localStorage.setItem('ac_image_model', selImageModel); else localStorage.removeItem('ac_image_model'); }, [selImageModel]);
  useEffect(() => { if (selTextModel) localStorage.setItem('ac_text_model', selTextModel); else localStorage.removeItem('ac_text_model'); }, [selTextModel]);

  // 通过 canvas 将图片 URL 转为 Base64（绕过 CORS）
  const urlToBase64 = async (url: string): Promise<string> => {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) { reject(new Error('Canvas not supported')); return; }
        ctx.drawImage(img, 0, 0);
        try { resolve(canvas.toDataURL('image/png')); } catch { reject(new Error('Canvas tainted')); }
      };
      img.onerror = () => reject(new Error('Image load failed'));
      img.src = url;
    });
  };

  const supportsImageSize = () => modelSupportsImageSize(selImageModel || '');

  // 加载风格列表
  useEffect(() => {
    const loadStyles = async () => {
      try {
        const styles = await getAllStyles();
        setStyleList(styles);
      } catch (error) {
        console.error('加载风格列表失败:', error);
      }
    };
    loadStyles();
  }, []);

  // 风格选择持久化保存
  useEffect(() => {
    if (selectedStyleId) {
      localStorage.setItem(STYLE_STORAGE_KEY, selectedStyleId);
    } else {
      localStorage.removeItem(STYLE_STORAGE_KEY);
    }
  }, [selectedStyleId]);
  useEffect(() => {
    localStorage.setItem(TEMPLATE_PRESET_STORAGE_KEY, templatePreset);
  }, [templatePreset]);

  // 从IndexedDB加载历史记录，并处理中断的任务
  useEffect(() => {
    let cancelled = false;
    let retryTimers: ReturnType<typeof setTimeout>[] = [];

    const loadHistory = async () => {
      try {
        const db = await openDatabase();
        if (cancelled) return;
        const data = await db.getAll('ai_character_history');
        if (cancelled) return;
        // 按创建时间倒序排列
        data.sort((a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );

        // 处理中断的任务：保持 generating 状态，稍后自动重试
        const processedData = data.map((item) => ({
          ...item,
          createdAt: new Date(item.createdAt)
        }));

        // 找出需要自动重试的任务（generating 状态）
        const interruptedTasks = processedData.filter(item => item.status === 'generating');

        if (cancelled) return;
        setHistory(processedData as GeneratedCharacter[]);

        // 自动重试中断的任务（限制并发数量防止 API 限流）
        if (interruptedTasks.length > 0) {
          message.info(`正在恢复 ${interruptedTasks.length} 个中断的任务...`);
          const MAX_CONCURRENT_RETRIES = 2;
          // 分批执行，每次最多 MAX_CONCURRENT_RETRIES 个
          for (let i = 0; i < interruptedTasks.length; i += MAX_CONCURRENT_RETRIES) {
            if (cancelled) break;
            const batch = interruptedTasks.slice(i, i + MAX_CONCURRENT_RETRIES);
            const timer = setTimeout(() => {
              batch.forEach(task => {
                if (!cancelled) autoRetryTask(task as GeneratedCharacter);
              });
            }, 500 + i * 200); // 错开启动时间
            retryTimers.push(timer);
          }
        }
      } catch (error) {
        if (cancelled) return;
        console.error('加载历史记录失败:', error);
        // 降级到localStorage
        const saved = localStorage.getItem('ai_character_history');
        if (saved) {
          const parsed = JSON.parse(saved);
          setHistory(parsed.map((item: GeneratedCharacter) => ({
            ...item,
            createdAt: new Date(item.createdAt)
          })));
        }
      }
    };
    loadHistory();
    return () => {
      cancelled = true;
      retryTimers.forEach(clearTimeout);
    };
  }, []);

  // 提示词持久化保存
  useEffect(() => {
    localStorage.setItem(PROMPT_STORAGE_KEY, prompt);
  }, [prompt]);

  // 图片比例持久化保存
  useEffect(() => {
    localStorage.setItem(ASPECT_RATIO_STORAGE_KEY, aspectRatio);
  }, [aspectRatio]);

  // 图片质量持久化保存
  useEffect(() => {
    localStorage.setItem(IMAGE_SIZE_STORAGE_KEY, imageSize);
  }, [imageSize]);

  // 图片质量等级持久化保存
  useEffect(() => {
    localStorage.setItem(IMAGE_QUALITY_STORAGE_KEY, imageQuality);
  }, [imageQuality]);

  // 保存单个记录到IndexedDB
  const saveToIndexedDB = async (character: GeneratedCharacter) => {
    try {
      const db = await openDatabase();
      await db.put('ai_character_history', character as any);
    } catch (error) {
      console.error('保存到IndexedDB失败:', error);
    }
  };

  // 从IndexedDB删除记录
  const deleteFromIndexedDB = async (id: string) => {
    try {
      const db = await openDatabase();
      await db.delete('ai_character_history', id);
    } catch (error) {
      console.error('从IndexedDB删除失败:', error);
    }
  };

  const handleGenerate = async () => {
    if (!prompt.trim()) {
      message.warning('请输入角色描述');
      return;
    }

    const currentPrompt = prompt.trim();
    console.log('[AICharacter] 开始生成角色图片，提示词:', currentPrompt);
    
    const newCharacter: GeneratedCharacter = {
      id: uuidv4(),
      prompt: currentPrompt,
      imageUrl: '',
      status: 'generating',
      createdAt: new Date(),
      aspectRatio,
      imageSize: supportsImageSize() ? imageSize : undefined
    };

    setHistory(prev => [newCharacter, ...prev]);
    saveToIndexedDB(newCharacter);
    // 不再清空提示词，支持多任务并发生成
    // setPrompt('');

    try {
      console.log('[AICharacter] 调用 aiService.generateImage...');
      // 获取选中的风格
      const selectedStyle = styleList.find(s => s.id === selectedStyleId);
      const mc = resolveModelConfig(selImageModel);
      if ((mc as any).error) { message.error((mc as any).error); setHistory(prev => prev.map(c => c.id === newCharacter.id ? { ...c, status: 'failed' as const } : c)); return; }
      const imageUrl = await aiService.generateImage(
        { id: newCharacter.id, order: 0, description: '', prompt: currentPrompt, generationMode: 'text-to-image', images: {}, videos: [], status: 'pending' },
        undefined,
        { aspectRatio, imageSize, quality: imageQuality, style: selectedStyle, model: selImageModel, providerId: (mc as any).providerId, referenceImages: customImages.length > 0 ? customImages : undefined }
      );

      // 预加载图片到浏览器缓存，带进度回调
      await preloadImage(imageUrl, (progress) => {
        setHistory(prev => prev.map(c =>
          c.id === newCharacter.id ? { ...c, loadingProgress: progress } : c
        ));
      });

      // 转为Base64并永久保存(canvas绕过CORS)
      let permanentImage = imageUrl;
      try {
        const base64 = await urlToBase64(imageUrl);
        permanentImage = base64;
        await saveMedia('character', `ai_${newCharacter.id}`, base64);
        console.log('[AICharacter] 角色图片已永久保存到本地');
      } catch (mediaError) {
        console.warn('[AICharacter] 图片保存失败，使用远程URL:', mediaError);
      }

      const completedCharacter = { ...newCharacter, imageUrl: permanentImage, status: 'completed' as const };
      setHistory(prev => prev.map(c =>
        c.id === newCharacter.id ? completedCharacter : c
      ));
      saveToIndexedDB(completedCharacter);
      message.success('角色生成成功');
    } catch (error) {
      const failedCharacter = { ...newCharacter, status: 'failed' as const };
      setHistory(prev => prev.map(c =>
        c.id === newCharacter.id ? failedCharacter : c
      ));
      saveToIndexedDB(failedCharacter);
      message.error('生成失败，请检查API配置');
      console.error(error);
    }
  };

  const handleDelete = (id: string) => {
    setHistory(prev => prev.filter(c => c.id !== id));
    deleteFromIndexedDB(id);
    message.success('已删除');
  };

  const handleClearAll = async () => {
    for (const item of history) {
      await deleteFromIndexedDB(item.id);
    }
    setHistory([]);
    setClearAllModalOpen(false);
    message.success('已清空全部任务');
  };

  // 自动重试中断的任务（刷新后自动恢复）
  const autoRetryTask = async (character: GeneratedCharacter) => {
    console.log('[AICharacter] 自动恢复任务:', character.id, character.prompt);
    
    try {
      const selectedStyle = styleList.find(s => s.id === selectedStyleId);
      const mc = resolveModelConfig(selImageModel);
      if ((mc as any).error) return;
      const imageUrl = await aiService.generateImage(
        { id: character.id, order: 0, description: '', prompt: character.prompt, generationMode: 'text-to-image', images: {}, videos: [], status: 'pending' },
        undefined,
        { aspectRatio: character.aspectRatio || '16:9', imageSize: character.imageSize, style: selectedStyle, model: selImageModel, providerId: (mc as any).providerId }
      );

      // 预加载图片
      await preloadImage(imageUrl, (progress) => {
        setHistory(prev => prev.map(c =>
          c.id === character.id ? { ...c, loadingProgress: progress } : c
        ));
      });

      // Canvas转Base64永久保存
      let permanentImage = imageUrl;
      try { const b64 = await urlToBase64(imageUrl); permanentImage = b64; await saveMedia('character', `ai_${character.id}`, b64); } catch {}

      const completedCharacter = { ...character, imageUrl: permanentImage, status: 'completed' as const };
      setHistory(prev => prev.map(c =>
        c.id === character.id ? completedCharacter : c
      ));
      saveToIndexedDB(completedCharacter);
      message.success('任务恢复成功');
    } catch (error) {
      const failedCharacter = { ...character, status: 'failed' as const };
      setHistory(prev => prev.map(c =>
        c.id === character.id ? failedCharacter : c
      ));
      saveToIndexedDB(failedCharacter);
      console.error('[AICharacter] 自动恢复失败:', error);
    }
  };

  // 重试失败或中断的任务
  const handleRetry = async (character: GeneratedCharacter) => {
    console.log('[AICharacter] 重试任务:', character.id, character.prompt);
    
    const retryingCharacter = { ...character, status: 'generating' as const, loadingProgress: 0 };
    setHistory(prev => prev.map(c => c.id === character.id ? retryingCharacter : c));
    saveToIndexedDB(retryingCharacter);
    
    try {
      const selectedStyle = styleList.find(s => s.id === selectedStyleId);
      const mc = resolveModelConfig(selImageModel);
      if ((mc as any).error) { message.error((mc as any).error); return; }
      const imageUrl = await aiService.generateImage(
        { id: character.id, order: 0, description: '', prompt: character.prompt, generationMode: 'text-to-image', images: {}, videos: [], status: 'pending' },
        undefined,
        { aspectRatio: character.aspectRatio || '16:9', imageSize: character.imageSize, style: selectedStyle, model: selImageModel, providerId: (mc as any).providerId }
      );

      // 预加载图片
      await preloadImage(imageUrl, (progress) => {
        setHistory(prev => prev.map(c =>
          c.id === character.id ? { ...c, loadingProgress: progress } : c
        ));
      });

      // Canvas转Base64永久保存
      let permanentImage = imageUrl;
      try { const b64 = await urlToBase64(imageUrl); permanentImage = b64; await saveMedia('character', `ai_${character.id}`, b64); } catch {}

      const completedCharacter = { ...character, imageUrl: permanentImage, status: 'completed' as const };
      setHistory(prev => prev.map(c =>
        c.id === character.id ? completedCharacter : c
      ));
      saveToIndexedDB(completedCharacter);
      message.success('重试成功');
    } catch (error) {
      const failedCharacter = { ...character, status: 'failed' as const };
      setHistory(prev => prev.map(c =>
        c.id === character.id ? failedCharacter : c
      ));
      saveToIndexedDB(failedCharacter);
      message.error('重试失败');
      console.error(error);
    }
  };

  // AI优化提示词功能（流式：输入框实时显示优化过程）
  const handleOptimizePrompt = async () => {
    if (!prompt.trim()) {
      message.warning('请先输入角色描述');
      return;
    }
    const mc = resolveModelConfig(selTextModel);
    if ((mc as any).error) { message.error((mc as any).error); return; }

    const originalPrompt = prompt.trim();
    setOptimizing(true);
    let streamed = '';
    try {
      const libTemplate = libSelectedTemplateId
        ? libCharTemplates.find(t => t.id === libSelectedTemplateId)
        : undefined;
      if (libSelectedTemplateId && !libTemplate) { message.error('所选角色模板不存在或已被删除'); return; }
      const optimizedPrompt = await aiService.optimizeCharacterPrompt(
        originalPrompt,
        (mc as any).providerId,
        selTextModel,
        templatePreset,
        libTemplate,
        {
          onChunk: (text) => { streamed = text; setPrompt(text); },
        },
      );
      setPrompt(optimizedPrompt);
      // 保存最终结果，避免流式过程中的中间态被持久化覆盖
      try { localStorage.setItem(PROMPT_STORAGE_KEY, optimizedPrompt); } catch { /* ignore */ }
      message.success('提示词优化成功');
    } catch (error: any) {
      // 失败时若能回退就恢复原文，避免输入框停在半截
      if (!streamed) setPrompt(originalPrompt);
      message.error('优化失败：' + (error?.message || '请检查API配置'));
      console.error(error);
    } finally {
      setOptimizing(false);
    }
  };

  // 处理自定义图片上传（支持多图）
  const handleCustomImageUpload = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target?.result as string;
      setCustomImages(prev => [...prev, base64]);
    };
    reader.readAsDataURL(file);
    return false;
  };

  // 删除指定自定义图片
  const handleRemoveCustomImage = (index: number) => {
    setCustomImages(prev => prev.filter((_, i) => i !== index));
  };

  // 打开角色卡片预览弹窗
  const handleOpenCardPreview = (character: GeneratedCharacter) => {
    if (character.status === 'completed' && character.imageUrl) {
      setPreviewCharacter(character);
      setCardPreviewVisible(true);
    }
  };

  // 复制提示词到剪贴板
  const handleCopyPrompt = () => {
    if (previewCharacter?.prompt) {
      navigator.clipboard.writeText(previewCharacter.prompt);
      message.success('提示词已复制到剪贴板');
    }
  };

  const handleImportToLibrary = async (character: GeneratedCharacter) => {
    if (character.status !== 'completed' || !character.imageUrl) {
      message.warning('只能导入生成成功的角色');
      return;
    }

    try {
      const characterId = uuidv4();
      
      // 获取图片：优先从本地 media store 读取，回退到远程 URL
      let referenceImage = '';
      let referenceImageBlob: Blob | undefined;
      let mediaSaved = false;

      try {
        // 尝试从本地 media store 读取已经永久保存的图片
        const localBase64 = await getMedia('character', `ai_${character.id}`);
        if (localBase64) {
          referenceImage = localBase64;
          mediaSaved = true;
          console.log('[AICharacter] 从本地 media store 读取角色图片');
        } else if (character.imageUrl.startsWith('data:')) {
          // imageUrl 已经是 Base64，直接使用
          referenceImage = character.imageUrl;
          await saveMedia('character', characterId, referenceImage);
          mediaSaved = true;
          console.log('[AICharacter] 直接使用 Base64 保存到角色库');
        } else {
          // 回退：从远程 URL 下载
          console.log('[AICharacter] 从远程URL获取图片:', character.imageUrl);
          const response = await fetch(character.imageUrl);
          if (response.ok) {
            const blob = await response.blob();
            referenceImageBlob = blob;

            referenceImage = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => resolve(reader.result as string);
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            });

            await saveMedia('character', characterId, referenceImage);
            mediaSaved = true;
            console.log('[AICharacter] 角色参考图已保存到媒体服务');
          }
        }
      } catch (fetchError) {
        console.warn('[AICharacter] 获取图片失败:', fetchError);
        referenceImage = character.imageUrl;
      }

      const newCharacter: Character = {
        id: characterId,
        name: character.prompt.slice(0, 20),
        description: character.prompt,
        voiceType: '',
        referenceImage,
        referenceImageBlob,
        createdAt: new Date(),
      };

      await saveCharacter(newCharacter);
      setCharacters([...characters, newCharacter]);
      
      if (mediaSaved) {
        message.success('已导入到角色库');
      } else {
        message.warning('已导入到角色库，但参考图可能需要重新上传');
      }
    } catch (error) {
      message.error('导入失败');
      console.error(error);
    }
  };

  // Keep event handlers current without invalidating every card on each keystroke.
  const cardActions = React.useRef({ handleDelete, handleRetry, handleOpenCardPreview, handleImportToLibrary });
  React.useLayoutEffect(() => {
    cardActions.current = { handleDelete, handleRetry, handleOpenCardPreview, handleImportToLibrary };
  });

  const selectedStyle = styleList.find(s => s.id === selectedStyleId);

  return (
    <div className={`${generation.page} ${finish.rose}`}>

      <header className={styles.acHero}>
        <div className={styles.acHeroMain}>
          <div className={styles.acHeroTitleRow}>
            <h1>AI角色</h1>
            <span className={styles.acHeroCount}>{history.length} 个任务</span>
            {generatingCount > 0 && (
              <span className={styles.acHeroRunning}><span className={styles.acPulseDot} />{generatingCount} 生成中</span>
            )}
          </div>
          <p className={styles.acHeroSubtle}>输入角色设定，AI 优化后直接用当前的图像 / 文本模型生成角色图</p>
        </div>
        <div className={styles.acHeroActions}>
          <span className={styles.acStatChip} data-kind="done"><i />已完成 <strong>{completedCount}</strong></span>
          <span className={styles.acStatChip} data-kind="running"><i />进行中 <strong>{generatingCount}</strong></span>
          <span className={styles.acStatChip} data-kind="failed"><i />失败 <strong>{failedCount}</strong></span>
          <Tooltip title="从小说原文识别角色，生成角色形象提示词">
            <Button className={styles.acRoleRecogBtn} icon={<RobotOutlined />} onClick={() => setRoleRecognitionOpen(true)}>
              AI 角色识别
            </Button>
          </Tooltip>
          <Tooltip title="清空全部任务">
            <Button className={styles.acGhostIconBtn} shape="circle" icon={<ClearOutlined />} onClick={() => setClearAllModalOpen(true)} disabled={history.length === 0} />
          </Tooltip>
        </div>
      </header>

      <section className={generation.panel}>

        {customImages.length > 0 && (
          <div className={generation.refRow}>
            {customImages.map((img, idx) => (
              <ReferenceTile key={idx} image={img} index={idx} onRemove={() => handleRemoveCustomImage(idx)}
                onPreview={() => { setPreviewImage(img); setPreviewVisible(true); }} />
            ))}
            <span className={styles.acRefHint}>已带上参考图生成，角色外观将尽量保持一致</span>
          </div>
        )}

        <div className={generation.inputWrap}>
          <Input.TextArea
            aria-label="角色描述"
            placeholder="描述你想要生成的角色，例如：一位身穿白色长裙的少女，有着银色长发和蓝色眼睛…"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
        </div>

        <div className={styles.acToolRow}>
          <Upload accept="image/*" showUploadList={false} beforeUpload={handleCustomImageUpload}>
            <GlassControl type="button" className={styles.acUploadBtn}>
              <span className={styles.acUploadIcon}><PlusOutlined /></span>
              <span>参考图</span>
              {customImages.length > 0 && <em className={styles.acUploadCount}>{customImages.length}</em>}
            </GlassControl>
          </Upload>

          <div className={styles.acToolDivider} />

          <div className={styles.acParamGroup}>
            <Select
              label="画面比例" size="small"
              className={styles.acRatioSelect}
              value={aspectRatio}
              onChange={setAspectRatio}
              options={aspectRatioOptions}
            />
            <Select
              label="分辨率" size="small"
              className={styles.acMiniSelect}
              value={imageSize}
              onChange={setImageSize}
              options={imageSizeOptions}
              disabled={!supportsImageSize()}
            />
            <Select
              label="画质" size="small"
              className={styles.acQualitySelect}
              value={imageQuality}
              onChange={setImageQuality}
              options={imageQualityOptions}
              disabled={!supportsImageSize()}
            />
          </div>

          <div className={styles.acToolDivider} />

          <div className={styles.acStylePicker}>
            {selectedStyle && selectedStyle.referenceImage && !selectedStyle.referenceImage.startsWith('blob:') ? (
              <img className={styles.acStyleThumb} src={selectedStyle.referenceImage} alt="风格" />
            ) : (
              <span className={styles.acStyleIcon}><FormatPainterOutlined /></span>
            )}
            <Select
              label="风格" size="small"
              className={styles.acStyleSelect}
              placeholder="风格库"
              value={selectedStyleId}
              allowClear
              onChange={setSelectedStyleId}
              options={styleList}
            />
          </div>

          <Select
            label="角色模板" size="small"
            className={styles.acTemplateSelect}
            placeholder="角色模板"
            value={libSelectedTemplateId ? 'lib:' + libSelectedTemplateId : templatePreset}
            onChange={(v: string) => {
              if (v.startsWith('lib:')) { setLibSelectedTemplateId(v.slice(4)); }
              else { setLibSelectedTemplateId(undefined); setTemplatePreset(v as CharacterPromptTemplatePreset); }
            }}
            options={templateOptions}
          />

          <div className={styles.acToolSpacer} />

          <Button
            className={styles.acOptimizeBtn}
            icon={optimizing ? <LoadingOutlined /> : <ThunderboltOutlined />}
            onClick={handleOptimizePrompt}
            disabled={optimizing || !prompt.trim()}
          >
            {optimizing ? '优化中…' : 'AI 优化'}
          </Button>
          <Button
            type="primary"
            className={styles.acGenerateBtn}
            icon={<SendOutlined />}
            onClick={handleGenerate}
          >
            生成角色
          </Button>
        </div>

        <div className={styles.acModelRow}>
          <div className={styles.acModelGroup}>
            <span className={styles.acModelLabel}><PictureOutlined /> 图像模型</span>
            <Select
              label="图像 API 平台" size="small"
              className={styles.acPlatformSelect}
              placeholder={imagePlatformOptions.length ? 'API 平台' : '暂无平台'}
              value={selImagePlatformId}
              onChange={(v) => handleChangePlatform(v, 'image')}
              options={imagePlatformOptions}
            />
            <Select
              label="图像模型" size="small"
              className={styles.acModelSelect}
              placeholder={imageModelOptions.length ? '选择图像模型' : '暂无图像模型'}
              value={selImagePlatformId && selImageModel ? selImagePlatformId + '::' + selImageModel : undefined}
              onChange={(v) => handleSelectModel(v, setSelImageModel)}
              allowClear
              options={imageModelOptions}
            />
          </div>
          <div className={styles.acModelDivider} />
          <div className={styles.acModelGroup}>
            <span className={styles.acModelLabelAlt}><RobotOutlined /> 文本模型</span>
            <Select
              label="文本 API 平台" size="small"
              className={styles.acPlatformSelectAlt}
              placeholder={textPlatformOptions.length ? 'API 平台' : '暂无平台'}
              value={selTextPlatformId}
              onChange={(v) => handleChangePlatform(v, 'text')}
              options={textPlatformOptions}
            />
            <Select
              label="文本模型" size="small"
              className={styles.acModelSelectAlt}
              placeholder={textModelOptions.length ? '选择文本模型' : '暂无文本模型'}
              value={selTextPlatformId && selTextModel ? selTextPlatformId + '::' + selTextModel : undefined}
              onChange={(v) => handleSelectModel(v, setSelTextModel)}
              allowClear
              options={textModelOptions}
            />
          </div>
        </div>
      </section>

      <TaskRail subject="角色" count={history.length} running={generatingCount} completed={completedCount}>
        {history.map(character => (
          <CharacterTaskCard key={character.id} character={character} actions={cardActions} />
        ))}
      </TaskRail>

      <AIRoleRecognitionModal
        open={roleRecognitionOpen}
        onClose={() => setRoleRecognitionOpen(false)}
        onApplyPrompt={(prompt: string) => { setPrompt(prompt); }}
        textModel={selTextModel}
        textModelProviderId={(resolveModelConfig(selTextModel) as any)?.providerId}
      />

      {/* 自定义图片预览弹窗 */}
      <Modal
        open={previewVisible}
        footer={null}
        onCancel={() => setPreviewVisible(false)}
        centered
        forceRender
        destroyOnHidden={false}
        className={styles.previewModal}
        width="auto"
      >
        {previewImage && (
          <img 
            src={previewImage} 
            alt="预览"
            className={styles.previewImage}
          />
        )}
      </Modal>

      {/* 角色卡片预览弹窗 */}
      <Modal
        open={cardPreviewVisible}
        footer={null}
        onCancel={() => {
          setCardPreviewVisible(false);
          setPreviewCharacter(null);
        }}
        centered
        forceRender
        destroyOnHidden={false}
        className={styles.cardPreviewModal}
        width={800}
      >
        {previewCharacter && (
          <div className={styles.cardPreviewContent}>
            <div className={styles.cardPreviewImage}>
              <img
                src={previewCharacter.imageUrl}
                alt={previewCharacter.prompt}
              />
            </div>
            <div className={styles.cardPreviewInfo}>
              <div className={styles.cardPreviewPromptSection}>
                <div className={styles.cardPreviewPromptHeader}>
                  <span className={styles.cardPreviewPromptLabel}>提示词</span>
                  <Space>
                    <Button
                      type="primary"
                      size="small"
                      icon={<CopyOutlined />}
                      onClick={handleCopyPrompt}
                    >
                      复制提示词
                    </Button>
                    <Button
                      size="small"
                      icon={<DownloadOutlined />}
                      onClick={async () => {
                        const key = 'character-download';
                        const imageUrl = previewCharacter?.imageUrl;
                        if (!imageUrl) {
                          message.warning({ content: '当前还没有可保存的图片', key });
                          return;
                        }
                        message.loading({ content: '正在保存图片...', key });
                        try {
                          const result = await saveImageToLocal(imageUrl, `角色_${Date.now()}.png`);
                          message.destroy(key);
                          notifySaveResult(result);
                        } catch (err: any) {
                          console.error('下载失败:', err);
                          message.error({ content: '保存失败：' + (err?.message || '请重试'), key });
                        }
                      }}
                    >
                      下载图片
                    </Button>
                  </Space>
                </div>
                <p className={styles.cardPreviewPromptText}>{previewCharacter.prompt}</p>
              </div>
              {previewCharacter.aspectRatio && (
                <p className={styles.cardPreviewMeta}>图片比例: {previewCharacter.aspectRatio}</p>
              )}
              {previewCharacter.imageSize && (
                <p className={styles.cardPreviewMeta}>图片质量: {previewCharacter.imageSize}</p>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* 清空全部任务确认弹窗 */}
      <Modal
        open={clearAllModalOpen}
        footer={null}
        onCancel={() => setClearAllModalOpen(false)}
        centered
        width={420}
        className={styles.clearAllModal}
      >
        <div className={styles.clearAllContent}>
          <div className={styles.clearAllIcon}>
            <ExclamationCircleOutlined />
          </div>
          <h3 className={styles.clearAllTitle}>清空全部任务</h3>
          <p className={styles.clearAllDesc}>
            此操作将删除全部 <strong>{history.length}</strong> 个生成任务记录，且无法恢复。确定要继续吗？
          </p>
          <div className={styles.clearAllActions}>
            <Button onClick={() => setClearAllModalOpen(false)}>取消</Button>
            <Button danger type="primary" onClick={handleClearAll}>确认清空</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};

export default AICharacter;
