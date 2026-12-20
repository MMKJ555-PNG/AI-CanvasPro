import * as React from 'react';
import { useEffect, useState, useCallback, useMemo, memo } from 'react';
import { Modal, Input, Spin } from 'antd';
import { Select } from '../components/common/GlassSelect';
import { Button, GlassPane, ThinkingIndicator } from '../components/common/LiquidGlass';
import { appMessage as message } from '../utils/antdApp';
import { PlusOutlined, FileTextOutlined, EditOutlined, PictureOutlined, VideoCameraOutlined, FundViewOutlined, CopyOutlined, EnvironmentOutlined, ExpandOutlined, AppstoreOutlined, UserOutlined, RobotOutlined, UploadOutlined, SyncOutlined, SaveOutlined, SoundOutlined } from '@ant-design/icons';
import { FullscreenPromptEditor } from '../components/common';
import { v4 as uuidv4 } from 'uuid';
import {
  getAllPromptTemplates,
  savePromptTemplate,
  deletePromptTemplate,
} from '../services/database';
import { aiService } from '../services/aiService';
import { loadApiProviders } from '../services/secureStorage';
import type { PromptTemplate, ApiProvider, ProviderModel } from '../types';
import { LibraryPage, EmptyPanel } from '../components/layout/LibraryPage';
import { LibraryCard } from '../components/layout/LibraryCard';
import finish from '../components/layout/CardFinish.module.css';
import styles from './PromptTemplates.module.css';

const { TextArea } = Input;

const TYPE_LABELS: Record<string, string> = {
  image: '图片',
  video: '视频',
  director: '导演',
  script: '脚本',
  storyboard: '故事板',
  character: '角色生成',
  voice: '音色',
  scene: '场景',
};

/** 模板类型下拉项（表单 / 筛选 / AI 生成结果共用） */
const TEMPLATE_TYPE_OPTIONS: { label: string; value: PromptTemplate['type'] }[] = [
  { label: '图片', value: 'image' },
  { label: '视频', value: 'video' },
  { label: '导演', value: 'director' },
  { label: '脚本', value: 'script' },
  { label: '故事板', value: 'storyboard' },
  { label: '角色生成', value: 'character' },
  { label: '音色', value: 'voice' },
  { label: '场景', value: 'scene' },
];

const typeIcons = {
  image: PictureOutlined,
  video: VideoCameraOutlined,
  director: FundViewOutlined,
  script: FileTextOutlined,
  storyboard: AppstoreOutlined,
  character: UserOutlined,
  voice: SoundOutlined,
  scene: EnvironmentOutlined,
} satisfies Record<PromptTemplate['type'], typeof PictureOutlined>;

async function handleCopyPrompt(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    message.success(`${label}已复制到剪贴板`);
  } catch {
    message.error('复制失败');
  }
}

interface TemplateCardItemProps {
  template: PromptTemplate;
  onEdit: (template: PromptTemplate) => void;
  onDelete: (id: string) => Promise<void>;
  onPreview: (template: PromptTemplate) => void;
}

const TemplateCardItem = memo(function TemplateCardItem({ template, onEdit, onDelete, onPreview }: TemplateCardItemProps) {
  const Icon = typeIcons[template.type] ?? FileTextOutlined;
  const prompt = template.positive_prompt.trim();
  const excerpt = template.summary?.trim() || prompt;
  return (
    <LibraryCard kind="prompt" name={template.name} className={`${styles.templateCard} ${styles[template.type]}`}
      onOpen={() => onPreview(template)} onEdit={() => onEdit(template)}
      onDelete={() => onDelete(template.id)} onCopy={() => handleCopyPrompt(template.positive_prompt, '正向提示词')}>
      <span className={finish.wash} aria-hidden="true" />
      <GlassPane />
      <span className={styles.typeLabel}>
        <span className={finish.tile} aria-hidden="true"><Icon /></span>
        {TYPE_LABELS[template.type]}
      </span>
      <span className={styles.cardName} title={template.name}>{template.name}</span>
      <span className={styles.excerpt}>{excerpt.slice(0, 180)}</span>
      <span className={styles.stats}>
        {prompt.length} 字
        <span>{template.negative_prompt?.trim() ? '含反向' : '仅正向'}</span>
      </span>
    </LibraryCard>
  );
});

const PromptTemplates: React.FC = () => {
  const [templates, setTemplates] = useState<PromptTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<PromptTemplate | null>(null);
  const [fullscreenField, setFullscreenField] = useState<'positive' | 'negative' | null>(null);
  const [previewTemplate, setPreviewTemplate] = useState<PromptTemplate | null>(null);

  // ==== AI 模板生成器 ====
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [draft, setDraft] = useState('');
  const generation = React.useRef<AbortController | null>(null);
  const preview = React.useRef<HTMLDivElement>(null);
  const follow = React.useRef(true);
  useEffect(() => () => generation.current?.abort(), []);
  useEffect(() => {
    if (follow.current && preview.current) preview.current.scrollTop = preview.current.scrollHeight;
  }, [draft]);
  const [aiProviders, setAiProviders] = useState<ApiProvider[]>([]);
  const [aiPlatformId, setAiPlatformId] = useState<string | undefined>(() => localStorage.getItem('pt_ai_platform') || undefined);
  const [aiTextModel, setAiTextModel] = useState<string | undefined>(() => localStorage.getItem('pt_ai_text_model') || undefined);
  const [aiReference, setAiReference] = useState('');
  const [aiResult, setAiResult] = useState<{ name: string; summary: string; positive_prompt: string; negative_prompt: string } | null>(null);
  const [aiResultType, setAiResultType] = useState<PromptTemplate['type']>('image');
  const aiPlatform = useMemo(() => aiProviders.find(p => p.id === aiPlatformId), [aiProviders, aiPlatformId]);
  const aiTextModels = useMemo(() => {
    if (!aiPlatform) return [];
    const seen = new Set<string>(); const r: ProviderModel[] = [];
    aiPlatform.models.forEach(m => { if ((m.category === 'text' || m.category === 'other') && !seen.has(m.id)) { seen.add(m.id); r.push(m); } });
    return r;
  }, [aiPlatform]);
  const aiTextModelError = !aiPlatform ? '请先选择 API 平台' : !aiTextModel ? '请选择文本模型' : null;

  useEffect(() => {
    loadApiProviders().then(p => setAiProviders(p.filter(x => x.enabled !== false))).catch(() => {});
  }, []);
  useEffect(() => {
    if (!aiPlatformId || !aiPlatform?.models?.length) return;
    const saved = localStorage.getItem(`pt_ai_txt_${aiPlatformId}`);
    if (saved && aiPlatform.models.some(m => m.id === saved)) setAiTextModel(saved);
    else setAiTextModel(undefined);
  }, [aiPlatformId, aiPlatform]);
  useEffect(() => {
    if (aiPlatformId) localStorage.setItem('pt_ai_platform', aiPlatformId); else localStorage.removeItem('pt_ai_platform');
  }, [aiPlatformId]);
  useEffect(() => {
    if (aiTextModel) localStorage.setItem('pt_ai_text_model', aiTextModel); else localStorage.removeItem('pt_ai_text_model');
    if (aiPlatformId && aiTextModel) localStorage.setItem(`pt_ai_txt_${aiPlatformId}`, aiTextModel);
  }, [aiTextModel, aiPlatformId]);

  const handleAiGenerate = async () => {
    if (!aiReference.trim()) { message.warning('请先输入参考提示词'); return; }
    if (aiTextModelError) { message.warning(aiTextModelError); return; }
    if (generation.current) return;
    const controller = new AbortController();
    generation.current = controller;
    follow.current = true;
    setDraft('');
    setAiGenerating(true);
    try {
      const result = await aiService.generateTemplateFromReference(aiReference.trim(), aiPlatformId, aiTextModel, {
        signal: controller.signal, onChunk: setDraft,
      });
      if (controller.signal.aborted) return;
      setAiResult(result);
      message.success('模板生成完成，可预览编辑后保存');
    } catch (e: any) {
      if (!controller.signal.aborted) message.error(e?.message || '模板生成失败，请检查模型配置');
    } finally {
      generation.current = null;
      setDraft('');
      setAiGenerating(false);
    }
  };

  const handleAiImportFile = (file: File) => {
    if (file.size > 2 * 1024 * 1024) { message.warning('文件不能超过 2MB'); return false; }
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = (e.target?.result as string) || '';
      setAiReference(prev => prev ? `${prev}\n\n${text}` : text);
      message.success('已导入参考提示词');
    };
    reader.readAsText(file, 'utf-8');
    return false;
  };

  const handleAiSaveToLibrary = async () => {
    if (!aiResult) return;
    if (!aiResult.positive_prompt.trim()) { message.warning('正向提示词为空，无法保存'); return; }
    if (!aiResult.name.trim()) { message.warning('请填写模板名称'); return; }
    const now = new Date();
    const newTemplate: PromptTemplate = {
      id: uuidv4(),
      name: aiResult.name.trim(),
      type: aiResultType,
      positive_prompt: aiResult.positive_prompt.trim(),
      negative_prompt: aiResult.negative_prompt.trim() || undefined,
      summary: aiResult.summary.trim() || undefined,
      created_at: now,
      updated_at: now,
    };
    await savePromptTemplate(newTemplate);
    setTemplates((prev) => [newTemplate, ...prev]);
    message.success('模板已保存到提示词库');
    setAiModalOpen(false);
  };

  const [formData, setFormData] = useState({
    name: '',
    type: 'image' as PromptTemplate['type'],
    summary: '',
    positive_prompt: '',
    negative_prompt: '',
  });

  const typeCount = useMemo(() => {
    const kinds = new Set(templates.map((template) => template.type));
    return kinds.size;
  }, [templates]);

  useEffect(() => {
    loadTemplates();
  }, []);

  const loadTemplates = async () => {
    try {
      setLoading(true);
      const data = await getAllPromptTemplates();
      setTemplates([...data].reverse());
    } catch {
      message.error('加载提示词模板失败');
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setFormData({
      name: '',
      type: 'image',
      summary: '',
      positive_prompt: '',
      negative_prompt: '',
    });
    setEditingTemplate(null);
  };

  const handleSave = async () => {
    if (!formData.name.trim()) {
      message.warning('请输入模板名称');
      return;
    }
    if (!formData.positive_prompt.trim()) {
      message.warning('请输入正向提示词');
      return;
    }

    const now = new Date();

    if (editingTemplate) {
      const updated: PromptTemplate = {
        ...editingTemplate,
        name: formData.name.trim(),
        type: formData.type,
        summary: formData.summary.trim() || undefined,
        positive_prompt: formData.positive_prompt,
        negative_prompt: formData.negative_prompt.trim() || undefined,
        updated_at: now,
      };
      await savePromptTemplate(updated);
      setTemplates((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
      message.success('模板已更新');
    } else {
      const newTemplate: PromptTemplate = {
        id: uuidv4(),
        name: formData.name.trim(),
        type: formData.type,
        summary: formData.summary.trim() || undefined,
        positive_prompt: formData.positive_prompt,
        negative_prompt: formData.negative_prompt.trim() || undefined,
        created_at: now,
        updated_at: now,
      };
      await savePromptTemplate(newTemplate);
      setTemplates((prev) => [newTemplate, ...prev]);
      message.success('模板已创建');
    }

    setModalVisible(false);
    resetForm();
  };

  const handleDelete = useCallback(async (id: string) => {
    try {
      await deletePromptTemplate(id);
      setTemplates((prev) => prev.filter((t) => t.id !== id));
      message.success('模板已删除');
    } catch {
      message.error('删除失败');
    }
  }, []);

  const openCreateModal = () => {
    resetForm();
    setModalVisible(true);
  };

  const openEditModal = useCallback((template: PromptTemplate) => {
    setEditingTemplate(template);
    setFormData({
      name: template.name,
      type: template.type,
      summary: template.summary || '',
      positive_prompt: template.positive_prompt,
      negative_prompt: template.negative_prompt || '',
    });
    setModalVisible(true);
  }, []);

  if (loading) {
    return (
      <div className={styles.loadingContainer}>
        <ThinkingIndicator />
      </div>
    );
  }

  return (
    <LibraryPage
      title="提示词库" count={templates.length}
      description="统一管理图片、视频、导演、故事板、角色与音色模板"
      summary={<>模板类型<strong>{typeCount}</strong></>}
      actions={<>
        <Button icon={<RobotOutlined />} onClick={() => { setAiModalOpen(true); setAiResult(null); setAiResultType('image'); }}>AI生成模板</Button>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>新增模板</Button>
      </>}
    >
      {templates.length === 0 ? (
        <EmptyPanel kind="prompt" description="还没有任何提示词模板" action="创建第一个模板" onCreate={openCreateModal} />
      ) : (
        <div className={styles.templateGrid}>
          {templates.map((template) => (
            <TemplateCardItem
              key={template.id}
              template={template}
              onEdit={openEditModal}
              onDelete={handleDelete}
              onPreview={setPreviewTemplate}
            />
          ))}
        </div>
      )}

      <Modal
        className={styles.editorModal}
        title={null}
        open={modalVisible}
        onCancel={() => {
          setModalVisible(false);
          resetForm();
        }}
        footer={
          <div className={styles.editorModalFooter}>
            <Button
              onClick={() => {
                setModalVisible(false);
                resetForm();
              }}
            >
              取消
            </Button>
            <Button type="primary" onClick={handleSave}>
              保存模板
            </Button>
          </div>
        }
        width={920}
        centered
        destroyOnHidden
      >
        <div className={styles.editorModalHead}>
          <EditOutlined className={styles.modalHeadIcon} />
          <div className={styles.modalHeadText}>
            <div className={styles.modalHeadTitle}>{editingTemplate ? '编辑提示词模板' : '新建提示词模板'}</div>
            <div className={styles.modalHeadSubtitle}>统一维护模板名称、类型与正反向提示词内容</div>
          </div>
        </div>
        <div className={styles.editorModalBody}>
          <div className={`${styles.formItem} ${styles.formCard} ${styles.editorMetaCard}`}>
            <div className={styles.editorSectionHead}>
              <div className={styles.editorSectionTitle}>基础信息</div>
              <div className={styles.editorSectionHint}>先确定模板名称与类型，再编辑正反向提示词</div>
            </div>
            <div className={styles.formGrid}>
              <div className={styles.formGridField}>
                <label>模板名称</label>
                <Input
                  placeholder="请输入模板名称"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>
              <div className={styles.formGridField}>
                <label>模板类型</label>
                <Select
                  label="模板类型"
                  value={formData.type}
                  onChange={(value) => setFormData({ ...formData, type: value })}
                  options={TEMPLATE_TYPE_OPTIONS}
                  style={{ width: '100%' }}
                />
              </div>
              <div className={styles.formGridFieldFull}>
                <label>模板用途（可选）</label>
                <Input
                  placeholder="一句话说明该模板的适用场景"
                  value={formData.summary}
                  onChange={(e) => setFormData({ ...formData, summary: e.target.value })}
                />
              </div>
            </div>
          </div>

          <div className={styles.editorPromptGrid}>
            <div className={`${styles.formItem} ${styles.formCard} ${styles.promptPrimaryCard}`}>
              <div className={styles.formLabelRow}>
                <label>正向提示词</label>
                <Button
                  type="text"
                  size="small"
                  icon={<ExpandOutlined />}
                  onClick={() => setFullscreenField('positive')}
                  className={styles.expandBtn}
                >
                  放大编辑
                </Button>
              </div>
              <TextArea
                placeholder="请输入正向提示词"
                value={formData.positive_prompt}
                onChange={(e) => setFormData({ ...formData, positive_prompt: e.target.value })}
                rows={10}
              />
            </div>

            <div className={`${styles.formItem} ${styles.formCard} ${styles.promptSecondaryCard}`}>
              <div className={styles.formLabelRow}>
                <label>反向提示词</label>
                <Button
                  type="text"
                  size="small"
                  icon={<ExpandOutlined />}
                  onClick={() => setFullscreenField('negative')}
                  className={styles.expandBtn}
                >
                  放大编辑
                </Button>
              </div>
              <TextArea
                placeholder="请输入反向提示词（可选）"
                value={formData.negative_prompt}
                onChange={(e) => setFormData({ ...formData, negative_prompt: e.target.value })}
                rows={8}
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* AI 模板生成器弹窗（80% 大窗） */}
      <Modal
        className={styles.aiGeneratorModal}
        title={null}
        open={aiModalOpen}
        onCancel={() => { generation.current?.abort(); setAiModalOpen(false); }}
        footer={
          <div className={styles.aiGeneratorFooter}>
            {aiGenerating && <Button onClick={() => generation.current?.abort()}>停止生成</Button>}
            {aiResult && !aiGenerating && (
              <Button icon={<SaveOutlined />} type="primary" onClick={handleAiSaveToLibrary} className={styles.aiSaveBtn}>
                保存到提示词库
              </Button>
            )}
            <Button icon={<SyncOutlined />} loading={aiGenerating} disabled={!aiReference.trim() || !!aiTextModelError} onClick={handleAiGenerate}>
              {aiResult ? '重新生成' : '生成模板'}
            </Button>
          </div>
        }
        width="80vw"
        centered
        destroyOnHidden={false}
        styles={{ body: { height: '78vh', overflow: 'hidden', padding: 0 } }}
      >
        <div className={styles.aiGeneratorHead}>
          <div className={styles.aiGeneratorHeadIcon}><RobotOutlined /></div>
          <div className={styles.aiGeneratorHeadText}>
            <div className={styles.aiGeneratorHeadTitle}>AI 模板生成器</div>
            <div className={styles.aiGeneratorHeadSub}>粘贴一段参考提示词，AI 提炼为可复用的提示词模板</div>
          </div>
        </div>
        <div className={styles.aiGeneratorBody}>
          <div className={styles.aiGeneratorSection}>
            <div className={styles.aiGeneratorSectionTitle}>调用模型</div>
            <div className={styles.aiGeneratorModelRow}>
              <Select
                label="API 平台"
                className={styles.aiGeneratorSelect}
                placeholder="选择 API 平台"
                disabled={aiGenerating}
                value={aiPlatformId}
                onChange={setAiPlatformId}
                options={aiProviders}
              />
              <Select
                label="文本模型"
                className={styles.aiGeneratorSelect}
                placeholder="选择文本模型"
                value={aiTextModel}
                onChange={setAiTextModel}
                disabled={!aiPlatform || aiGenerating}
                options={aiTextModels}
              />
            </div>
          </div>
          <div className={styles.aiGeneratorSection} style={aiGenerating ? { display: "none" } : undefined}>
            <div className={styles.aiGeneratorSectionTitle}>
              参考提示词
              <Button
                size="small"
                type="text"
                icon={<UploadOutlined />}
                onClick={() => document.getElementById('ai-ref-file')?.click()}
              >
                导入 .txt
              </Button>
              <input
                id="ai-ref-file"
                type="file"
                accept=".txt,.md"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleAiImportFile(file);
                  e.target.value = '';
                }}
              />
            </div>
            <Input.TextArea
              className={styles.aiGeneratorInput}
              autoSize={{ minRows: 10, maxRows: 18 }}
              showCount
              maxLength={8000}
              placeholder="粘贴你看到的优秀提示词（图片/视频/角色/脚本等均可）。AI 会将其重构为指令型可复用模板：保留全部规则条款，把可变内容抽象为占位符，并生成最终输出格式。"
              value={aiReference}
              onChange={e => setAiReference(e.target.value)}
            />
          </div>
          {aiGenerating && (
            <div className={styles.aiResultSection}>
              <div className={styles.aiGeneratorSectionTitle}>
                <Spin size="small" /> {draft ? `正在生成 · ${draft.length} 字符` : '等待模型返回模板…'}
              </div>
              <div className={styles.aiGeneratingState} ref={preview} onScroll={event => {
                const el = event.currentTarget;
                follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
              }}>{draft}</div>
            </div>
          )}
          {aiResult && !aiGenerating && (
            <div className={styles.aiResultSection}>
              <div className={styles.aiResultInfoTip}>
                <RobotOutlined /> 指令型模板：包含角色声明、规则条款、用户输入占位符与最终输出格式，套用时填入占位符内容即可按模板规则生成成品提示词
              </div>
              <label className={styles.aiResultFieldLabel}>模板名称</label>
              <Input
                className={styles.aiGeneratorInput}
                value={aiResult.name}
                onChange={e => setAiResult({ ...aiResult, name: e.target.value })}
                placeholder="模板名称"
              />
              <label className={styles.aiResultFieldLabel}>模板用途</label>
              <Input
                className={styles.aiGeneratorInput}
                value={aiResult.summary}
                onChange={e => setAiResult({ ...aiResult, summary: e.target.value })}
                placeholder="一句话说明该模板的适用场景"
              />
              <label className={styles.aiResultFieldLabel}>模板类型</label>
              <Select
                label="生成结果类型"
                className={styles.aiGeneratorSelect}
                value={aiResultType}
                onChange={v => setAiResultType(v)}
                options={TEMPLATE_TYPE_OPTIONS}
              />
              <label className={styles.aiResultFieldLabel}>指令模板（正向）</label>
              <Input.TextArea
                className={styles.aiGeneratorInput}
                autoSize={{ minRows: 10, maxRows: 22 }}
                value={aiResult.positive_prompt}
                onChange={e => setAiResult({ ...aiResult, positive_prompt: e.target.value })}
                placeholder="完整的指令型模板文本"
              />
              <label className={styles.aiResultFieldLabel}>负向提示词（可选）</label>
              <Input.TextArea
                className={styles.aiGeneratorInput}
                autoSize={{ minRows: 3, maxRows: 10 }}
                value={aiResult.negative_prompt}
                onChange={e => setAiResult({ ...aiResult, negative_prompt: e.target.value })}
                placeholder="汇总禁止类条款"
              />
            </div>
          )}
        </div>
      </Modal>

      {/* 全屏放大编辑弹窗 */}
      <FullscreenPromptEditor
        open={fullscreenField !== null}
        title={fullscreenField === 'positive' ? '正向提示词' : '反向提示词'}
        value={fullscreenField === 'positive' ? formData.positive_prompt : formData.negative_prompt}
        placeholder={fullscreenField === 'positive' ? '请输入正向提示词' : '请输入反向提示词（可选）'}
        onChange={(val) => {
          if (fullscreenField === 'positive') {
            setFormData({ ...formData, positive_prompt: val });
          } else if (fullscreenField === 'negative') {
            setFormData({ ...formData, negative_prompt: val });
          }
        }}
        onClose={() => setFullscreenField(null)}
      />

      {/* 预览提示词弹窗 */}
      <Modal
        open={previewTemplate !== null}
        onCancel={() => setPreviewTemplate(null)}
        footer={
          <div className={styles.previewModalFooter}>
            <Button onClick={() => setPreviewTemplate(null)}>关闭</Button>
          </div>
        }
        width={760}
        centered
        className={styles.previewModal}
        title={null}
      >
        {previewTemplate && (
          <div className={styles.previewContent}>
            <div className={styles.previewHeader}>
              <div className={styles.modalHeadGroup}>
                <CopyOutlined className={styles.modalHeadIcon} />
                <div className={styles.modalHeadText}>
                  <div className={styles.modalHeadTitle}>{previewTemplate.name}</div>
                  <div className={styles.modalHeadSubtitle}>模板预览与提示词复制</div>
                </div>
              </div>
              <span className={styles.previewTypeBadge}>{TYPE_LABELS[previewTemplate.type]}</span>
            </div>
            <div className={styles.previewMetaRow}>
              <span className={styles.previewMetaChip}>正向 {previewTemplate.positive_prompt.trim().length}</span>
              <span className={styles.previewMetaChip}>
                {previewTemplate.negative_prompt?.trim() ? '含反向提示词' : '无反向提示词'}
              </span>
            </div>
            <div className={styles.previewSection}>
              <div className={styles.previewLabelRow}>
                <div className={styles.previewLabel}>正向提示词</div>
                <Button
                  type="text" size="small"
                  icon={<CopyOutlined />}
                  onClick={() => handleCopyPrompt(previewTemplate.positive_prompt, '正向提示词')}
                >复制</Button>
              </div>
              <div className={styles.previewText}>{previewTemplate.positive_prompt}</div>
            </div>
            {previewTemplate.negative_prompt && (
              <div className={styles.previewSection}>
                <div className={styles.previewLabelRow}>
                  <div className={styles.previewLabel}>反向提示词</div>
                  <Button
                    type="text" size="small"
                    icon={<CopyOutlined />}
                    onClick={() => handleCopyPrompt(previewTemplate.negative_prompt || '', '反向提示词')}
                  >复制</Button>
                </div>
                <div className={styles.previewText}>{previewTemplate.negative_prompt}</div>
              </div>
            )}
          </div>
        )}
      </Modal>
    </LibraryPage>
  );
};

export default PromptTemplates;
