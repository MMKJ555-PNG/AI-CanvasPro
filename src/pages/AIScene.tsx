/**
 * AI 场景 —— 暗黑液态玻璃（iOS Liquid Glass）风格的场景生成工作台
 *
 * 布局：
 *  - 上部：玻璃输入面板（内部上方=已上传的参考图卡片，中部=大输入框，下部=工具行与模型行）
 *  - 下部：横向任务卡片，支持滚轮横移和多任务并发
 */
import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Input, Modal, Tooltip } from 'antd';
import { Select } from '../components/common/GlassSelect';
import { Button, GlassControl, ThinkingIndicator } from '../components/common/LiquidGlass';
import { appMessage as message } from '../utils/antdApp';
import {
  ThunderboltOutlined, PictureOutlined, PlusOutlined, RobotOutlined,
  DownloadOutlined, CopyOutlined, DeleteOutlined, ReloadOutlined,
  FormatPainterOutlined,
} from '@ant-design/icons';
import { v4 as uuidv4 } from 'uuid';
import { aiService, createTempScene } from '../services/aiService';
import { loadApiProviders } from '../services/secureStorage';
import { getAllPromptTemplates, getAllStyles } from '../services/database';
import { observeNearby } from '../utils/observeNearby';
import { saveMedia, getMedia } from '../services/mediaService';
import { saveImageToLocal, notifySaveResult } from '../utils/saveImageLocal';
import { toLocalImageSrc } from '../services/imageCache';
import type { ApiProvider, PromptTemplate, ProviderModel, Style } from '../types';
import { ReferenceTile, TaskAction, TaskCard, TaskRail } from '../components/layout/GenerationCards';
import generation from '../components/layout/GenerationCards.module.css';
import finish from '../components/layout/CardFinish.module.css';
import styles from './AIScene.module.css';

const RATIO_OPTIONS = [
  { label: '16:9 横屏', value: '16:9' },
  { label: '9:16 竖屏', value: '9:16' },
  { label: '4:3 横版', value: '4:3' },
  { label: '3:4 竖版', value: '3:4' },
  { label: '1:1 方形', value: '1:1' },
];
const SIZE_OPTIONS = [
  { label: '1K 标准', value: '1K' },
  { label: '2K 高清', value: '2K' },
  { label: '4K 超清', value: '4K' },
];
const QUALITY_OPTIONS = [
  { label: 'auto 自动', value: 'auto' },
  { label: 'low 快速', value: 'low' },
  { label: 'medium 标准', value: 'medium' },
  { label: 'high 精细', value: 'high' },
];

const TASK_STORAGE_KEY = 'ai_scene_tasks_v1';
const IMAGE_PLATFORM_KEY = 'ai_scene_image_platform';
const IMAGE_MODEL_KEY = 'ai_scene_image_model';
const TEXT_PLATFORM_KEY = 'ai_scene_text_platform';
const TEXT_MODEL_KEY = 'ai_scene_text_model';
const SCENE_TEMPLATE_KEY = 'ai_scene_template';
const STYLE_KEY = 'ai_scene_style';
const PROMPT_KEY = 'ai_scene_prompt';
const PARAMS_KEY = 'ai_scene_params';

interface SceneTaskRecord {
  id: string;
  prompt: string;
  status: 'generating' | 'completed' | 'failed';
  createdAt: number;
  ratio: string;
  size: string;
  error?: string;
}

interface SceneTask extends SceneTaskRecord {
  image?: string;
  /** 已落到本地后的可显示地址（asset://），优先用它渲染 */
  localImage?: string;
}

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return (parsed ?? fallback) as T;
  } catch {
    return fallback;
  }
};

const readString = (key: string): string | undefined => {
  try { return localStorage.getItem(key) || undefined; } catch { return undefined; }
};

const writeString = (key: string, value: string | undefined) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch { /* ignore */ }
};

const formatTime = (ts: number): string => {
  const d = new Date(ts);
  const pad = (n: number) => (n < 10 ? '0' + n : String(n));
  return pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
};

const handleDownload = async (task: SceneTask) => {
  const source = task.localImage || task.image;
  if (!source) {
    message.warning('当前还没有生成图片，先点「生成」再保存');
    return;
  }
  const fileName = '场景_' + String(task.id).slice(0, 8) + '_' + Date.now() + '.png';
  const key = 'scene-download-' + task.id;
  message.loading({ content: '正在保存图片...', key });
  try {
    const result = await saveImageToLocal(source, fileName);
    message.destroy(key);
    notifySaveResult(result);
  } catch (error: any) {
    console.error('[AIScene] 保存失败', error);
    message.error({ content: '保存失败：' + (error?.message || '请重试'), key });
  }
};

function loadTaskRecords(): SceneTaskRecord[] {
  const records = readJson<SceneTaskRecord[]>(TASK_STORAGE_KEY, []);
  if (!Array.isArray(records)) return [];
  return records.filter(r => r && typeof r.id === 'string').map(record => record.status === 'generating'
    ? { ...record, status: 'failed', error: '任务已中断' }
    : record);
}

// Read restored images near the viewport. The parent holds metadata only, so
// scrolling never rewrites task history or rerenders the prompt editor.
const SceneTaskCard = React.memo(function SceneTaskCard({ record, setPreviewTask, setPrompt, handleDeleteTask }: {
  record: SceneTask;
  setPreviewTask: (task: SceneTask) => void;
  setPrompt: (text: string) => void;
  handleDeleteTask: (id: string) => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  const [restored, setRestored] = useState<string>();
  useEffect(() => {
    if (record.status !== 'completed' || record.image) return;
    let request = 0;
    const stop = observeNearby(card.current!, visible => {
      const current = ++request;
      if (!visible) { setRestored(undefined); return; }
      void getMedia('scene', record.id).then(image => {
        if (current === request && image) setRestored(image);
      }).catch(() => { /* 缺失的历史图片仍可复用提示词 */ });
    });
    return () => { request++; stop(); };
  }, [record.id, record.status, record.image]);
  const task = restored && !record.image ? { ...record, image: restored } : record;
  return (
    <TaskCard ref={card} status={task.status} image={task.localImage || task.image} prompt={task.prompt}
      format={`${task.ratio} · ${task.size}`} date={formatTime(task.createdAt)} error={task.error}
      onPreview={() => setPreviewTask(task)}>
      <TaskAction label="复用提示词" onClick={() => setPrompt(task.prompt)}><CopyOutlined /></TaskAction>
      <TaskAction label="下载" disabled={!task.image} onClick={() => handleDownload(task)}><DownloadOutlined /></TaskAction>
      <TaskAction label="删除" danger onClick={() => handleDeleteTask(task.id)}><DeleteOutlined /></TaskAction>
    </TaskCard>
  );
});

const AIScene: React.FC = () => {
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(true);

  const [imagePlatformId, setImagePlatformId] = useState<string | undefined>(() => readString(IMAGE_PLATFORM_KEY));
  const [imageModel, setImageModel] = useState<string | undefined>(() => readString(IMAGE_MODEL_KEY));
  const [textPlatformId, setTextPlatformId] = useState<string | undefined>(() => readString(TEXT_PLATFORM_KEY));
  const [textModel, setTextModel] = useState<string | undefined>(() => readString(TEXT_MODEL_KEY));

  // 输入框内容持久化：刷新/重启后自动恢复
  const [prompt, setPrompt] = useState<string>(() => readString(PROMPT_KEY) || '');
  const [styleList, setStyleList] = useState<Style[]>([]);
  const [styleId, setStyleId] = useState<string | undefined>(() => readString(STYLE_KEY));
  const [optimizing, setOptimizing] = useState(false);
  const optimizeAbortRef = useRef<AbortController | null>(null);

  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [templateId, setTemplateId] = useState<string | undefined>(() => readString(SCENE_TEMPLATE_KEY));

  const savedParams = useMemo(() => readJson<{ ratio?: string; size?: string; quality?: string }>(PARAMS_KEY, {}), []);
  const [ratio, setRatio] = useState<string>(savedParams.ratio || '16:9');
  const [size, setSize] = useState<string>(savedParams.size || '2K');
  const [quality, setQuality] = useState<string>(savedParams.quality || 'auto');

  const [references, setReferences] = useState<string[]>([]);
  const [tasks, setTasks] = useState<SceneTask[]>(loadTaskRecords);
  const [previewTask, setPreviewTask] = useState<SceneTask | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const enabledProviders = useMemo(() => providers.filter(p => p.enabled !== false), [providers]);
  const imageProvider = useMemo(() => enabledProviders.find(p => p.id === imagePlatformId), [enabledProviders, imagePlatformId]);
  const textProvider = useMemo(() => enabledProviders.find(p => p.id === textPlatformId), [enabledProviders, textPlatformId]);

  const imageModels = useMemo<ProviderModel[]>(() => {
    if (!imageProvider) return [];
    return imageProvider.models.filter(m => m.category === 'image' || m.category === 'other');
  }, [imageProvider]);
  const textModels = useMemo<ProviderModel[]>(() => {
    if (!textProvider) return [];
    return textProvider.models.filter(m => m.category === 'text' || m.category === 'other');
  }, [textProvider]);

  const selectedTemplate = useMemo(() => templates.find(t => t.id === templateId), [templates, templateId]);
  const selectedStyle = useMemo(() => styleList.find(s => s.id === styleId), [styleList, styleId]);

  const generatingCount = tasks.filter(t => t.status === 'generating').length;
  const completedCount = tasks.filter(t => t.status === 'completed').length;

  // ---------- 初始化 ----------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await loadApiProviders();
        if (cancelled) return;
        const usable = list.filter(p => p.enabled !== false);
        setProviders(usable);
        const pickPlatform = (preferred: string | undefined, category: 'image' | 'text') => {
          const hit = usable.find(p => p.id === preferred && p.models.some(m => m.category === category || m.category === 'other'));
          if (hit) return hit;
          return usable.find(p => p.models.some(m => m.category === category)) || usable.find(p => p.models.some(m => m.category === 'other')) || usable[0];
        };
        if (!imagePlatformId || !usable.some(p => p.id === imagePlatformId)) {
          const p = pickPlatform(undefined, 'image');
          if (p) setImagePlatformId(p.id);
        }
        if (!textPlatformId || !usable.some(p => p.id === textPlatformId)) {
          const p = pickPlatform(undefined, 'text');
          if (p) setTextPlatformId(p.id);
        }
      } catch (error) {
        console.warn('[AIScene] 加载平台失败', error);
      } finally {
        if (!cancelled) setLoadingProviders(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    getAllStyles()
      .then(list => {
        setStyleList(list);
        setStyleId(prev => (prev && list.some(s => s.id === prev) ? prev : undefined));
      })
      .catch(() => setStyleList([]));
  }, []);

  useEffect(() => {
    getAllPromptTemplates()
      .then(list => {
        const sceneTemplates = list.filter(t => t.type === 'scene');
        setTemplates(sceneTemplates);
        setTemplateId(prev => (prev && sceneTemplates.some(t => t.id === prev) ? prev : undefined));
      })
      .catch(() => setTemplates([]));
  }, []);

  useEffect(() => {
    if (!imageProvider) return;
    if (imageModel && imageModels.some(m => m.id === imageModel)) return;
    setImageModel(undefined);
  }, [imageProvider, imageModels, imageModel]);
  useEffect(() => {
    if (!textProvider) return;
    if (textModel && textModels.some(m => m.id === textModel)) return;
    setTextModel(undefined);
  }, [textProvider, textModels, textModel]);

  useEffect(() => { writeString(IMAGE_PLATFORM_KEY, imagePlatformId); }, [imagePlatformId]);
  useEffect(() => { writeString(IMAGE_MODEL_KEY, imageModel); }, [imageModel]);
  useEffect(() => { writeString(TEXT_PLATFORM_KEY, textPlatformId); }, [textPlatformId]);
  useEffect(() => { writeString(TEXT_MODEL_KEY, textModel); }, [textModel]);
  useEffect(() => { writeString(SCENE_TEMPLATE_KEY, templateId); }, [templateId]);
  useEffect(() => { writeString(STYLE_KEY, styleId); }, [styleId]);
  useEffect(() => {
    const timer = setTimeout(() => { writeString(PROMPT_KEY, prompt || undefined); }, 300);
    return () => clearTimeout(timer);
  }, [prompt]);
  useEffect(() => {
    try { localStorage.setItem(PARAMS_KEY, JSON.stringify({ ratio, size, quality })); } catch { /* ignore */ }
  }, [ratio, size, quality]);

  useEffect(() => {
    const records: SceneTaskRecord[] = tasks.slice(0, 80).map(t => ({
      id: t.id, prompt: t.prompt, status: t.status, createdAt: t.createdAt, ratio: t.ratio, size: t.size, error: t.error,
    }));
    try { localStorage.setItem(TASK_STORAGE_KEY, JSON.stringify(records)); } catch { /* ignore */ }
  }, [tasks]);

  const handlePickImages = useCallback((files: FileList | null) => {
    if (!files || files.length === 0) return;
    Array.from(files).slice(0, 4).forEach(file => {
      if (!file.type.startsWith('image/')) return;
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        if (!result) return;
        setReferences(prev => (prev.length >= 4 ? prev : [...prev, result]));
      };
      reader.readAsDataURL(file);
    });
  }, []);

  const handleOptimize = useCallback(async () => {
    if (!prompt.trim()) { message.warning('请先输入场景描述'); return; }
    if (!textModel) { message.error('请先选择文本模型'); return; }
    optimizeAbortRef.current?.abort();
    const controller = new AbortController();
    optimizeAbortRef.current = controller;
    setOptimizing(true);
    try {
      const finalText = await aiService.optimizeScenePrompt(prompt.trim(), {
        providerId: textPlatformId,
        model: textModel,
        template: selectedTemplate ? { id: selectedTemplate.id, type: 'scene' } : undefined,
        signal: controller.signal,
        onChunk: (text) => setPrompt(text),
      });
      setPrompt(finalText);
      message.success('AI 优化完成');
    } catch (error: any) {
      if (controller.signal.aborted) return;
      message.error('优化失败：' + (error?.message || '请检查文本模型配置'));
    } finally {
      if (optimizeAbortRef.current === controller) optimizeAbortRef.current = null;
      setOptimizing(false);
    }
  }, [prompt, textModel, textPlatformId, selectedTemplate]);

  const handleStopOptimize = useCallback(() => {
    optimizeAbortRef.current?.abort();
    optimizeAbortRef.current = null;
    setOptimizing(false);
  }, []);

  const handleGenerate = useCallback(async () => {
    if (!prompt.trim()) { message.warning('请先输入场景描述'); return; }
    if (!imageModel) { message.error('请先选择图像模型'); return; }
    const taskId = uuidv4();
    const record: SceneTask = {
      id: taskId,
      prompt: prompt.trim(),
      status: 'generating',
      createdAt: Date.now(),
      ratio,
      size,
    };
    setTasks(prev => [record, ...prev]);
    try {
      const tempScene = createTempScene(prompt.trim(), { aspectRatio: ratio });
      const imageUrl = await aiService.generateImage(tempScene, undefined, {
        model: imageModel,
        providerId: imagePlatformId,
        aspectRatio: ratio,
        imageSize: size,
        quality,
        style: selectedStyle,
        referenceImages: references.length > 0 ? references : undefined,
      });
      try { await saveMedia('scene', taskId, imageUrl); } catch (e) { console.warn('[AIScene] 保存场景图失败', e); }
      // 先把整张图落到本地，再用本地地址显示（不边下边显示）
      const localImage = await toLocalImageSrc(imageUrl).catch(() => '');
      setTasks(prev => prev.map(t => (t.id === taskId ? { ...t, status: 'completed', image: imageUrl, localImage } : t)));
      message.success('场景生成成功');
    } catch (error: any) {
      const errMsg = error?.message || '生成失败，请检查图像模型配置';
      setTasks(prev => prev.map(t => (t.id === taskId ? { ...t, status: 'failed', error: errMsg } : t)));
      message.error(errMsg.slice(0, 120));
    }
  }, [prompt, imageModel, imagePlatformId, ratio, size, quality, references, selectedStyle]);

  const handleRemoveReference = (index: number) => {
    setReferences(prev => prev.filter((_, i) => i !== index));
  };

  const handleClearAllTasks = () => {
    if (tasks.length === 0) { message.info('当前没有场景任务'); return; }
    setTasks([]);
    message.success('已清空全部场景任务');
  };

  const handleDeleteTask = useCallback((taskId: string) => {
    setTasks(prev => prev.filter(t => t.id !== taskId));
  }, []);

  return (
    <div className={`${generation.page} ${finish.mint}`}>

      <header className={styles.hero}>
        <div className={styles.heroMain}>
          <div className={styles.heroTitleRow}>
            <h1>AI场景</h1>
            <span className={styles.heroCount}>{completedCount} 张场景</span>
            {generatingCount > 0 && <span className={styles.heroRunning}><span className={styles.pulseDot} />{generatingCount} 生成中</span>}
          </div>
          <p className={styles.heroSubtle}>输入场景描述直接生成；左下角上传参考图即图生图，AI 优化可按场景模板补全细节</p>
        </div>
        <div className={styles.heroActions}>
          <Tooltip title="清空全部场景任务">
            <Button className={styles.ghostIconBtn} shape="circle" icon={<DeleteOutlined />} onClick={handleClearAllTasks} disabled={tasks.length === 0} />
          </Tooltip>
          <Tooltip title="重新加载 API 平台">
            <Button className={styles.ghostIconBtn} shape="circle" icon={<ReloadOutlined />} onClick={async () => {
              const list = await loadApiProviders();
              setProviders(list.filter(p => p.enabled !== false));
              message.success('API 平台已刷新');
            }} />
          </Tooltip>
        </div>
      </header>

      {/* ===== 玻璃输入面板 ===== */}
      <section className={generation.panel}>

        {/* 已上传参考图卡片（显示在输入框上方） */}
        {references.length > 0 && (
          <div className={generation.refRow}>
            {references.map((src, index) => (
              <ReferenceTile key={index} image={src} index={index} onRemove={() => handleRemoveReference(index)} />
            ))}
            {references.length < 4 && (
              <button type="button" className={styles.refAddTile} onClick={() => fileInputRef.current?.click()} title="继续添加参考图">
                <PlusOutlined />
              </button>
            )}
            <span className={styles.refHint}>已启用图生图 · 生成时会把这些参考图一并发送给图像模型</span>
          </div>
        )}

        <div className={generation.inputWrap}>
          <Input.TextArea
            aria-label="场景描述"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="描述你想要的场景，例如：雨夜的江边老街，青石板路面反光，霓虹灯牌倒影在水洼里，远处有一座石桥…"
          />
        </div>

        {/* 工具行（左下角为上传参考图） */}
        <div className={styles.toolRow}>
          <GlassControl type="button" className={styles.uploadBtn} onClick={() => fileInputRef.current?.click()} title="上传参考图（最多 4 张），图片会显示在输入框上方">
            <span className={styles.uploadIcon}><PlusOutlined /></span>
            <span>参考图</span>
            {references.length > 0 && <em className={styles.uploadCount}>{references.length}/4</em>}
          </GlassControl>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => { handlePickImages(e.target.files); e.target.value = ''; }}
          />

          <div className={styles.toolDivider} />

          <div className={styles.paramGroup}>
            <Select size="small" label="画面比例" className={styles.miniSelect} value={ratio} onChange={setRatio} options={RATIO_OPTIONS} />
            <Select size="small" label="分辨率" className={styles.miniSelect} value={size} onChange={setSize} options={SIZE_OPTIONS} />
            <Select size="small" label="画质" className={styles.qualitySelect} value={quality} onChange={setQuality} options={QUALITY_OPTIONS} />
          </div>

          <div className={styles.toolDivider} />

          <div className={styles.stylePicker}>
            {selectedStyle && selectedStyle.referenceImage && !selectedStyle.referenceImage.startsWith('blob:') ? (
              <img className={styles.styleThumb} src={selectedStyle.referenceImage} alt="风格" />
            ) : (
              <span className={styles.styleIcon}><FormatPainterOutlined /></span>
            )}
            <Select
              size="small"
              label="风格"
              className={styles.styleSelect}
              placeholder={styleList.length ? '风格库（可选）' : '风格库为空'}
              value={styleId}
              allowClear
              onChange={setStyleId}
              options={styleList}
              disabled={styleList.length === 0}
            />
          </div>

          <Select
            size="small"
            label="场景模板"
            className={styles.templateSelect}
            placeholder={templates.length ? '场景模板（可选）' : '提示词库暂无场景模板'}
            value={templateId}
            allowClear
            onChange={setTemplateId}
            options={templates}
            disabled={templates.length === 0}
          />

          <div className={styles.toolSpacer} />

          {optimizing ? (
            <Button className={styles.optimizeBtnActive} icon={<ThinkingIndicator size={28} label="生成中" />} onClick={handleStopOptimize}>停止优化</Button>
          ) : (
            <Button className={styles.optimizeBtn} icon={<ThunderboltOutlined />} onClick={handleOptimize} disabled={!prompt.trim() || !textModel}>AI 优化</Button>
          )}
          <Button
            type="primary"
            className={styles.generateBtn}
            icon={<PictureOutlined />}
            onClick={handleGenerate}
            disabled={!prompt.trim() || !imageModel}
          >
            {references.length > 0 ? '图生图' : '生成场景'}
          </Button>
        </div>

        <div className={styles.modelRow}>
          <div className={styles.modelGroup}>
            <span className={styles.modelLabel}><PictureOutlined /> 图像模型</span>
            <Select
              size="small"
              label="图像 API 平台"
              className={styles.platformSelect}
              placeholder={loadingProviders ? '加载中…' : 'API 平台'}
              value={imagePlatformId}
              onChange={(v) => { setImagePlatformId(v); setImageModel(undefined); }}
              options={enabledProviders}
            />
            <Select
              size="small"
              label="图像模型"
              className={styles.modelSelect}
              placeholder={imageModels.length ? '模型' : '无图像模型'}
              value={imageModel}
              onChange={setImageModel}
              disabled={!imageModels.length}
              options={imageModels}
            />
          </div>
          <div className={styles.modelDivider} />
          <div className={styles.modelGroup}>
            <span className={styles.modelLabelAlt}><RobotOutlined /> 文本模型</span>
            <Select
              size="small"
              label="文本 API 平台"
              className={styles.platformSelect}
              placeholder={loadingProviders ? '加载中…' : 'API 平台'}
              value={textPlatformId}
              onChange={(v) => { setTextPlatformId(v); setTextModel(undefined); }}
              options={enabledProviders}
            />
            <Select
              size="small"
              label="文本模型"
              className={styles.modelSelect}
              placeholder={textModels.length ? '模型' : '无文本模型'}
              value={textModel}
              onChange={setTextModel}
              disabled={!textModels.length}
              options={textModels}
            />
          </div>
        </div>
      </section>

      <TaskRail subject="场景" count={tasks.length} running={generatingCount} completed={completedCount}>
        {tasks.map(task => (
          <SceneTaskCard key={task.id} record={task} setPrompt={setPrompt} setPreviewTask={setPreviewTask}
            handleDeleteTask={handleDeleteTask} />
        ))}
      </TaskRail>


      <Modal
        open={!!previewTask}
        onCancel={() => setPreviewTask(null)}
        footer={null}
        width={900}
        centered
        className={styles.previewModal}
      >
        {previewTask && (
          <div className={styles.previewBody}>
            <img src={previewTask.localImage || previewTask.image} alt="场景预览" className={styles.previewImage} />
            <div className={styles.previewPrompt}>{previewTask.prompt}</div>
            <div className={styles.previewActions}>
              <Button icon={<CopyOutlined />} onClick={() => { setPrompt(previewTask.prompt); setPreviewTask(null); message.success('提示词已放入输入框'); }}>复用提示词</Button>
              <Button type="primary" icon={<DownloadOutlined />} onClick={() => handleDownload(previewTask)}>下载图片</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default AIScene;
