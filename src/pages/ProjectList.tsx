import * as React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Modal, Input, Tooltip } from 'antd';
import { Select } from '../components/common/GlassSelect';
import { Button, LensTabs, GlassPane, ThinkingIndicator } from '../components/common/LiquidGlass';
import { appMessage as message } from '../utils/antdApp';
import {
  PlusOutlined, EditOutlined, ArrowUpOutlined, VideoCameraOutlined, RobotOutlined, BulbOutlined, ThunderboltOutlined,
} from '@ant-design/icons';
import { useNavigate } from 'react-router-dom';
import { useRecoilState } from 'recoil';
import { v4 as uuidv4 } from 'uuid';
import { projectListState, currentProjectState } from '../store/projectStore';
import { getAllProjects, getProject, saveProject, deleteProject as deleteProjectFromDB } from '../services/database';
import { Project, Scene, ApiProvider, PromptTemplate } from '../types';
import type { ScriptScene, ScriptMode } from '../services/aiService';
import ScriptGenerationModal, { ContinuitySwitch, TemplateDetails, type ScriptRequest } from '../components/ScriptGenerationModal';
import { loadApiProviders } from '../services/secureStorage';
import { getAllPromptTemplates } from '../services/database';
import ScriptEditorModal from '../components/ScriptEditorModal';
import { normalizeImportedScenePrompt } from '../utils/scenePrompt';
import {
  DEFAULT_SCRIPT_QUICK_PROMPT, getScriptQuickPrompt, saveScriptQuickPrompt,
  isCustomScriptQuickPrompt, insertQuickPrompt,
} from '../utils/scriptQuickPrompt';
import ScriptQuickPromptModal from '../components/ScriptQuickPromptModal';
import { LibraryPage, EmptyPanel } from '../components/layout/LibraryPage';
import { LibraryCard } from '../components/layout/LibraryCard';
import dawn from '../assets/covers/dawn.svg';
import moon from '../assets/covers/moon.svg';
import ridges from '../assets/covers/ridges.svg';
import styles from './ProjectList.module.css';

const { TextArea } = Input;
const CREATE_DRAFT_STORAGE_KEYS = {
  name: 'pl_name',
  novel: 'pl_novel',
  mode: 'pl_mode',
  requirement: 'pl_req',
  template: 'pl_template',
  provider: 'pl_provider',
  model: 'pl_model',
} as const;

const loadCreateDraft = () => ({
  name: localStorage.getItem(CREATE_DRAFT_STORAGE_KEYS.name) || '',
  novel: localStorage.getItem(CREATE_DRAFT_STORAGE_KEYS.novel) || '',
  mode: (localStorage.getItem(CREATE_DRAFT_STORAGE_KEYS.mode) as ScriptMode) || 'dialogue',
  requirement: localStorage.getItem(CREATE_DRAFT_STORAGE_KEYS.requirement) || '',
  template: localStorage.getItem(CREATE_DRAFT_STORAGE_KEYS.template) || undefined,
  provider: localStorage.getItem(CREATE_DRAFT_STORAGE_KEYS.provider) || undefined,
  model: localStorage.getItem(CREATE_DRAFT_STORAGE_KEYS.model) || undefined,
});

const normalizeImportedScene = (scene: Scene): Scene => normalizeImportedScenePrompt(scene);

const landscapes = [ridges, moon, dawn];

function ProjectCover({ project }: { project: Project }) {
  const [failedCover, setFailedCover] = useState<string>();
  const [failedFrame, setFailedFrame] = useState<string>();
  const cover = project.cover !== failedCover ? project.cover : undefined;
  const frame = !cover && project.script.find(scene => scene.images?.keyFrame)?.images.keyFrame;
  const seed = Array.from(project.id).reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const fallback = landscapes[seed % landscapes.length];

  return (
    <img className={styles.cover} alt="" loading="lazy" decoding="async" draggable={false}
      src={cover || (frame && frame !== failedFrame ? frame : fallback)}
      onError={() => {
        if (cover) setFailedCover(cover);
        else if (frame) setFailedFrame(frame);
      }} />
  );
}

const updatedDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' });

function formatUpdateDate(value: Date) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? updatedDate.format(date) : '日期未知';
}

// Keep the card grid and its confirmation popovers stable while editing a draft.
const ProjectGrid = React.memo(function ProjectGrid({ projects, handleOpenProject, openEditModal, handleDeleteProject }: {
  projects: Project[];
  handleOpenProject: (project: Project) => void;
  openEditModal: (project: Project) => void;
  handleDeleteProject: (id: string) => Promise<void>;
}) {
  return (
    <div className={styles.projectGrid}>
      {projects.map(project => (
        <LibraryCard key={project.id} className={styles.projectCard} kind="project" name={project.name}
          onOpen={() => handleOpenProject(project)} onEdit={() => openEditModal(project)}
          onDelete={() => handleDeleteProject(project.id)}>
          <ProjectCover project={project} />
          <span className={styles.cardBody}>
            <GlassPane frosted />
            <span className={styles.cardText}>
              <span className={styles.cardTitle} title={project.name}>{project.name}</span>
              <span className={styles.cardMeta}>
                <span><VideoCameraOutlined /> {project.script.length} 分镜</span>
                <span>{formatUpdateDate(project.updatedAt)}</span>
              </span>
            </span>
            <span className={styles.openHint} title="打开工作台" aria-hidden="true"><ArrowUpOutlined rotate={45} /></span>
          </span>
        </LibraryCard>
      ))}
    </div>
  );
});

const ProjectList: React.FC = () => {
  const navigate = useNavigate();
  const [projects, setProjects] = useRecoilState(projectListState);
  const [currentProject, setCurrentProject] = useRecoilState(currentProjectState);
  const [loading, setLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [initialDraft] = useState(loadCreateDraft);
  const [newProjectName, setNewProjectName] = useState(initialDraft.name);
  const [novelContent, setNovelContent] = useState(initialDraft.novel);
  const [scriptMode, setScriptMode] = useState<ScriptMode>(initialDraft.mode);
  const [customRequirement, setCustomRequirement] = useState(initialDraft.requirement);
  // 快速提示词（自定义创作要求）：左键写入输入框，右键编辑并持久化
  const [quickPrompt, setQuickPrompt] = useState<string>(() => getScriptQuickPrompt());
  const [quickPromptCustom, setQuickPromptCustom] = useState<boolean>(() => isCustomScriptQuickPrompt());
  const [quickEditOpen, setQuickEditOpen] = useState(false);
  const [request, setRequest] = useState<ScriptRequest>();
  const [continuity, setContinuity] = useState(true);
  const [editingProject, setEditingProject] = useState<Project | null>(null);
  const [scriptEditorVisible, setScriptEditorVisible] = useState(false);
  const [scriptEditorProject, setScriptEditorProject] = useState<Project | null>(null);
  // 常用原文（快速输入）
  const [quickNovelOpen, setQuickNovelOpen] = useState(false);
  const [quickNovelText, setQuickNovelText] = useState(() => {
    try { return localStorage.getItem('quick_novel_text') || ''; } catch { return ''; }
  });
  const [quickNovelDraft, setQuickNovelDraft] = useState('');

  // 脚本模板
  const [scriptTemplates, setScriptTemplates] = useState<PromptTemplate[]>([]);
  const [scriptTemplatesLoaded, setScriptTemplatesLoaded] = useState(false);
  const [selectedScriptTemplateId, setSelectedScriptTemplateId] = useState<string | undefined>(initialDraft.template);
  const selectedScriptTemplate = useMemo(
    () => scriptTemplates.find(t => t.id === selectedScriptTemplateId),
    [scriptTemplates, selectedScriptTemplateId],
  );
  const totalScenes = useMemo(
    () => projects.reduce((sum, project) => sum + project.script.length, 0),
    [projects],
  );

  useEffect(() => {
    getAllPromptTemplates().then(d => {
      setScriptTemplates(d.filter(t => t.type === 'script'));
      setScriptTemplatesLoaded(true);
    }).catch(() => setScriptTemplatesLoaded(true));
  }, []);
  useEffect(() => {
    // 仅当模板列表真正加载完成后才校验清理，避免空列表阶段误清空记忆
    if (!scriptTemplatesLoaded) return;
    if (selectedScriptTemplateId && !scriptTemplates.some(t => t.id === selectedScriptTemplateId)) {
      setSelectedScriptTemplateId(undefined);
    }
  }, [scriptTemplates, selectedScriptTemplateId, scriptTemplatesLoaded]);
  // 弹窗字段持久化
  const persistCreateDraftValue = (key: string, value?: string) => {
    if (editingProject) return;
    if (value && value.length > 0) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  };
  useEffect(() => { persistCreateDraftValue(CREATE_DRAFT_STORAGE_KEYS.name, newProjectName); }, [newProjectName, editingProject]);
  useEffect(() => { persistCreateDraftValue(CREATE_DRAFT_STORAGE_KEYS.novel, novelContent); }, [novelContent, editingProject]);
  useEffect(() => { persistCreateDraftValue(CREATE_DRAFT_STORAGE_KEYS.mode, scriptMode); }, [scriptMode, editingProject]);
  useEffect(() => { persistCreateDraftValue(CREATE_DRAFT_STORAGE_KEYS.requirement, customRequirement); }, [customRequirement, editingProject]);
  useEffect(() => { persistCreateDraftValue(CREATE_DRAFT_STORAGE_KEYS.template, selectedScriptTemplateId); }, [selectedScriptTemplateId, editingProject]);
  const applyCreateDraft = () => {
    const draft = loadCreateDraft();
    setNewProjectName(draft.name);
    setNovelContent(draft.novel);
    setScriptMode(draft.mode);
    setCustomRequirement(draft.requirement);
    setSelectedScriptTemplateId(draft.template);
    setSelectedProviderId(draft.provider);
    setSelectedModel(draft.model);
  };
  const clearCreateDraft = () => {
    setNewProjectName('');
    setNovelContent('');
    setScriptMode('dialogue');
    setCustomRequirement('');
    setSelectedScriptTemplateId(undefined);
    setSelectedProviderId(undefined);
    setSelectedModel(undefined);
    Object.values(CREATE_DRAFT_STORAGE_KEYS).forEach((key) => localStorage.removeItem(key));
  };

  // 模型选择
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [selectedProviderId, setSelectedProviderId] = useState<string | undefined>(initialDraft.provider);
  const [selectedModel, setSelectedModel] = useState<string | undefined>(initialDraft.model);

  useEffect(() => {
    (async () => {
      try {
        const list = await loadApiProviders();
        const enabledProviders = list.filter(p => p.enabled !== false);
        setProviders(enabledProviders);

        if (enabledProviders.length === 0) {
          setSelectedProviderId(undefined);
          setSelectedModel(undefined);
          return;
        }

        const draft = loadCreateDraft();
        const restoredProviderId = draft.provider && enabledProviders.some(p => p.id === draft.provider)
          ? draft.provider
          : enabledProviders[0].id;
        const restoredProvider = enabledProviders.find(p => p.id === restoredProviderId);
        const restoredModel = draft.model && restoredProvider?.models.some(m => m.id === draft.model)
          ? draft.model
          : undefined;

        setSelectedProviderId(restoredProviderId);
        setSelectedModel(restoredModel);
      } finally {
        setProvidersLoaded(true);
      }
    })();
  }, []);

  // 当前选中provider的模型列表
  const selectedProvider = providers.find(p => p.id === selectedProviderId);
  const availableModels = selectedProvider?.models || [];
  useEffect(() => {
    persistCreateDraftValue(CREATE_DRAFT_STORAGE_KEYS.provider, selectedProviderId);
  }, [selectedProviderId, editingProject]);
  useEffect(() => {
    if (editingProject || !providersLoaded) return;
    if (!selectedProvider) {
      if (selectedModel) setSelectedModel(undefined);
      return;
    }
    if (selectedModel && !selectedProvider.models.some(m => m.id === selectedModel)) {
      setSelectedModel(undefined);
    }
  }, [selectedProvider, selectedModel, editingProject, providersLoaded]);
  useEffect(() => {
    persistCreateDraftValue(CREATE_DRAFT_STORAGE_KEYS.model, selectedModel);
  }, [selectedModel, editingProject]);

  useEffect(() => {
    let cancelled = false;
    const loadProjects = async () => {
      try {
        setLoading(true);
        const loadedProjects = await getAllProjects();
        if (cancelled) return;
        setProjects([...loadedProjects].reverse());
      } catch (error) {
        if (cancelled) return;
        message.error('加载项目失败');
        console.error(error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    loadProjects();
    return () => { cancelled = true; };
  }, []);

  const handleCreateProject = async () => {
    if (!newProjectName.trim()) {
      message.warning('请输入项目名称');
      return;
    }

    if (!novelContent.trim()) {
      message.warning('请输入小说原文');
      return;
    }

    if (!selectedScriptTemplate) {
      message.warning('请先从提示词库选择有效的脚本模板，未选择时不允许开始生成');
      return;
    }

    setRequest({
      title: newProjectName.trim(), source: novelContent.trim(), mode: scriptMode, continuity,
      requirement: customRequirement.trim(), template: selectedScriptTemplate,
      providerId: selectedProviderId, model: selectedModel,
    });
  };

  const saveGeneratedProject = async (result: ScriptScene[]) => {
    if (!request) return;
    const project: Project = {
      id: uuidv4(), name: request.title, novelContent: request.source,
      createdAt: new Date(), updatedAt: new Date(),
      script: result.map(s => normalizeImportedScene({
        id: uuidv4(), order: s.order, description: s.sceneDescription,
        prompt: s.sceneDescription, generationMode: 'text-to-image',
        images: {}, videos: [], status: 'pending',
        dialogue: s.dialogue, character: s.character, narration: s.narration,
        actionDescription: s.actionDescription,
      })),
    };
    await saveProject(project);
    setProjects(prev => [project, ...prev]);
    setRequest(undefined);
    setModalVisible(false);
    clearCreateDraft();
    setCurrentProject(project);
    navigate(`/workspace/${project.id}`);
  };

  const handleUpdateProject = async () => {
    if (!editingProject || !newProjectName.trim()) {
      message.warning('请输入项目名称');
      return;
    }

    try {
      // 关键：以数据库中的最新项目为基准，仅更新名称，避免冲刷工作台里的分镜 / 音色等改动
      const latest = (await getProject(editingProject.id)) || editingProject;
      const updatedProject: Project = {
        ...latest,
        name: newProjectName.trim(),
        updatedAt: new Date(),
      };
      await saveProject(updatedProject);
      setProjects(projects.map(p => p.id === updatedProject.id ? updatedProject : p));
      setEditingProject(null);
      setModalVisible(false);
      applyCreateDraft();
      message.success('项目更新成功');
    } catch (error) {
      message.error('更新项目失败');
      console.error(error);
    }
  };

  const handleDeleteProject = useCallback(async (projectId: string) => {
    const wasCurrent = currentProject?.id === projectId;
    if (wasCurrent) setCurrentProject(null as any);
    try {
      await deleteProjectFromDB(projectId);
      setProjects(prev => prev.filter(p => p.id !== projectId));
      message.success('项目已删除');
    } catch (error) {
      if (wasCurrent) setCurrentProject(currentProject);
      message.error('删除项目失败');
      console.error(error);
    }
  }, [currentProject, setCurrentProject, setProjects]);

  const handleOpenProject = useCallback((project: Project) => {
    setCurrentProject(project);
    navigate(`/workspace/${project.id}`);
  }, [navigate, setCurrentProject]);

  const openEditModal = useCallback((project: Project) => {
    setQuickPrompt(getScriptQuickPrompt());
    setQuickPromptCustom(isCustomScriptQuickPrompt());
    // 如果项目已有脚本，打开脚本编辑弹窗
    if (project.script && project.script.length > 0) {
      setScriptEditorProject(project);
      setScriptEditorVisible(true);
    } else {
      // 否则打开原有的编辑弹窗
      setEditingProject(project);
      setNewProjectName(project.name);
      setNovelContent(project.novelContent || '');
      setModalVisible(true);
    }
  }, []);

  // 处理脚本导入（同步修改项目名称）
  const handleScriptImport = async (scenes: Scene[], newProjectName?: string) => {
    if (!scriptEditorProject) return;
    
    const updatedProject: Project = {
      ...scriptEditorProject,
      script: scenes.map(normalizeImportedScene),
      ...(newProjectName && newProjectName.trim() ? { name: newProjectName.trim() } : {}),
      updatedAt: new Date(),
    };
    
    try {
      await saveProject(updatedProject);
      setProjects(projects.map(p => p.id === updatedProject.id ? updatedProject : p));
      setScriptEditorProject(null);
      setScriptEditorVisible(false);
      message.success(newProjectName && newProjectName.trim() && newProjectName.trim() !== scriptEditorProject.name
        ? `脚本已导入，项目已重命名为 ${newProjectName.trim()}`
        : '脚本已导入到项目');
    } catch (error) {
      message.error('保存脚本失败');
      console.error(error);
    }
  };

  const openCreateModal = () => {
    setEditingProject(null);
    applyCreateDraft();
    // 同步最新的快速提示词（可能在上次使用后被右键编辑过）
    setQuickPrompt(getScriptQuickPrompt());
    setQuickPromptCustom(isCustomScriptQuickPrompt());
    setModalVisible(true);
  };

  /** 左键：把内置快速提示词写入「自定义创作要求」输入框 */
  const handleInsertQuickPrompt = () => {
    const text = getScriptQuickPrompt();
    setQuickPrompt(text);
    setCustomRequirement(prev => insertQuickPrompt(prev, text));
  };

  /** 右键编辑弹窗保存：持久化并刷新按钮状态 */
  const handleSaveQuickPrompt = (text: string) => {
    saveScriptQuickPrompt(text);
    setQuickPrompt(getScriptQuickPrompt());
    setQuickPromptCustom(isCustomScriptQuickPrompt());
    setQuickEditOpen(false);
    message.success('快速提示词已保存，左键点击即可直接输入');
  };

  const insertQuickNovel = () => {
    const saved = (quickNovelText || '').trim();
    if (!saved) {
      setQuickNovelDraft('');
      setQuickNovelOpen(true);
      message.info('还没有保存常用原文，请先在弹窗中编辑并保存');
      return;
    }
    setNovelContent(prev => (prev && prev.trim() ? prev.replace(/\s+$/, '') + '\n\n' + saved : saved));
    message.success('已插入常用原文');
  };

  const openQuickNovelEditor = () => {
    setQuickNovelDraft(quickNovelText);
    setQuickNovelOpen(true);
  };

  const saveQuickNovel = () => {
    const text = quickNovelDraft.trim();
    setQuickNovelText(text);
    try { localStorage.setItem('quick_novel_text', text); } catch { /* ignore */ }
    setQuickNovelOpen(false);
    message.success(text ? '常用原文已保存，左键点击即可插入' : '已清空常用原文');
  };

  if (loading) {
    return (
      <div className={styles.loadingContainer}>
        <ThinkingIndicator />
      </div>
    );
  }

  return (
    <LibraryPage
      title="作品区"
      summary={<>{projects.length} 个项目 · {totalScenes} 个分镜</>}
      actions={<>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>新建项目</Button>
      </>}
    >
      {projects.length === 0 ? (
        <EmptyPanel kind="project" description="还没有任何项目" action="创建第一个项目" onCreate={openCreateModal} />
      ) : (
        <ProjectGrid projects={projects} handleOpenProject={handleOpenProject}
          openEditModal={openEditModal} handleDeleteProject={handleDeleteProject} />
      )}

      <Modal
        className={styles.projectEditorModal}
        title={null}
        open={modalVisible}
        onCancel={() => {
          setModalVisible(false);
          setEditingProject(null);
          if (editingProject) applyCreateDraft();
        }}
        footer={
          <div className={styles.projectEditorFooter}>
            <Button onClick={() => {
              setModalVisible(false);
              if (editingProject) {
                setEditingProject(null);
                applyCreateDraft();
              }
            }}
            >
              取消
            </Button>
            {editingProject ? (
              <Button type="primary" onClick={handleUpdateProject}>
                保存项目
              </Button>
            ) : (
              <Button
                type="primary"
                icon={<RobotOutlined />}
                loading={!!request}
                disabled={!selectedScriptTemplate?.positive_prompt?.trim()}
                onClick={handleCreateProject}
              >
                AI 生成脚本
              </Button>
            )}
          </div>
        }
        width={1120}
        centered
        styles={{ body: { height: '86vh', overflow: 'auto', padding: 0 } }}
        forceRender
        destroyOnHidden={false}
      >
        <div className={styles.projectEditorHead}>
          <EditOutlined className={styles.projectEditorHeadIcon} />
          <div className={styles.projectEditorHeadText}>
            <div className={styles.projectEditorHeadTitle}>
              {editingProject ? '编辑项目信息' : '新建作品项目'}
            </div>
            <div className={styles.projectEditorHeadSubtitle}>
              {editingProject
                ? '快速调整参数，并把更多空间留给正文编辑'
                : '顶部参数简洁配置，主体区域专注原文与要求编辑'}
            </div>
          </div>
        </div>
        <div className={styles.projectEditorBody}>
          <div className={`${styles.formCard} ${styles.projectMetaCard}`}>
            <div className={styles.projectSectionHead}>
              <div>
                <div className={styles.projectSectionTitle}>生成参数</div>
                <div className={styles.projectSectionHint}>参数区保持简洁，主空间留给下方输入框</div>
              </div>
            </div>
            <div className={styles.projectMetaTopRow}>
              <div className={`${styles.formItem} ${styles.projectNameField}`}>
                <label>项目名称</label>
                <Input
                  placeholder="请输入项目名称，例如：第一集 分镜脚本"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  autoFocus
                />
              </div>
              <div className={styles.projectMetaStatus}>
                <span className={styles.projectSectionBadge}>{editingProject ? '编辑中' : '待生成'}</span>
                <span className={styles.projectSectionBadge}>
                  {scriptMode === 'dialogue' ? '纯对话剧本' : '解说对话模式'}
                </span>
              </div>
            </div>
            <div className={styles.projectMetaGrid}>
              <div className={styles.projectConfigBlock}>
                <div className={styles.projectConfigBlockHead}>
                  <span className={styles.projectConfigTitle}>脚本模式</span>
                  <span className={styles.projectConfigHint}>选择输出结构</span>
                </div>
                <LensTabs label="脚本模式" value={scriptMode}
                  onChange={value => setScriptMode(value as ScriptMode)}
                  options={[{ value: 'dialogue', label: '纯对话剧本' }, { value: 'narration', label: '解说对话模式' }]} />
                <ContinuitySwitch value={continuity} onChange={setContinuity} />
              </div>
              <div className={styles.projectConfigBlock}>
                <div className={styles.projectConfigBlockHead}>
                  <span className={styles.projectConfigTitle}>
                    脚本模板 <em className={styles.badgeRequired}>必选</em>
                  </span>
                  <span className={styles.projectConfigHint}>控制生成风格</span>
                </div>
                {scriptTemplates.length > 0 ? (
                  <Select
                    label="脚本模板"
                    placeholder="必须选择提示词库中的脚本模板"
                    value={selectedScriptTemplateId}
                    onChange={setSelectedScriptTemplateId}
                    options={scriptTemplates}
                  />
                ) : (
                  <div className={styles.projectInlineNotice}>
                    当前没有可用脚本模板，请先去提示词库创建。
                  </div>
                )}
                <TemplateDetails template={selectedScriptTemplate} />
              </div>
              {providers.length > 0 && (
                <div className={`${styles.projectConfigBlock} ${styles.projectModelBlock}`}>
                  <div className={styles.projectConfigBlockHead}>
                    <span className={styles.projectConfigTitle}>AI模型</span>
                    <span className={styles.projectConfigHint}>平台与模型组合</span>
                  </div>
                  <div className={styles.modelSelectorRow}>
                    <Select
                      label="API 平台"
                      placeholder="选择API平台"
                      value={selectedProviderId}
                      onChange={(val) => {
                        setSelectedProviderId(val);
                        setSelectedModel(undefined);
                      }}
                      className={styles.providerSelect}
                      options={providers}
                    />
                    <Select
                      label="模型"
                      placeholder="选择模型"
                      value={selectedModel}
                      onChange={setSelectedModel}
                      className={styles.modelSelect}
                      options={availableModels}
                      showSearch
                    />
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className={styles.projectContentGrid}>
            <div className={`${styles.formCard} ${styles.projectNovelCard}`}>
              <div className={styles.projectSectionHead}>
                <div>
                  <div className={styles.projectSectionTitle}>小说原文</div>
                  <div className={styles.projectSectionHint}>主编辑区，优先保证更大的连续输入空间</div>
                </div>
              </div>
              <div className={styles.formItem}>
                <div className={styles.findReplaceBar}>
                  <Tooltip title="左键：插入已保存的常用原文；右键：编辑常用原文">
                    <Button
                      size="small"
                      icon={<ThunderboltOutlined />}
                      className={styles.quickNovelBtn}
                      onClick={insertQuickNovel}
                      onContextMenu={(e) => { e.preventDefault(); openQuickNovelEditor(); }}
                    >快速输入原文</Button>
                  </Tooltip>
                  <span className={styles.quickNovelHint}>左键插入 · 右键编辑</span>
                </div>
                <TextArea
                  placeholder="请输入小说原文内容，AI 将根据原文自动生成分镜脚本..."
                  value={novelContent}
                  onChange={(e) => setNovelContent(e.target.value)}
                  className={styles.novelInput}
                  rows={18}
                />
              </div>
            </div>

            <div className={`${styles.formCard} ${styles.projectRequirementCard}`}>
              <div className={styles.projectSectionHead}>
                <div>
                  <div className={styles.projectSectionTitle}>自定义创作要求</div>
                  <div className={styles.projectSectionHint}>补充风格、节奏、对白和镜头偏好</div>
                </div>
              </div>
              <div className={styles.formItem}>
                <div className={styles.customReqHeader}>
                  <BulbOutlined className={styles.customReqIcon} />
                  <label>创作要求 <em className={styles.badgeOptional}>可选</em></label>
                </div>
                <div className={styles.quickPromptRow}>
                  <button
                    type="button"
                    className={styles.quickPromptBtn}
                    onClick={handleInsertQuickPrompt}
                    onContextMenu={(e) => { e.preventDefault(); setQuickEditOpen(true); }}
                    title="左键：把内置提示词写入创作要求输入框 · 右键：编辑提示词内容"
                  >
                    <ThunderboltOutlined />
                    <span>快速提示词</span>
                  </button>
                  <span className={styles.quickPromptPreview} title={quickPrompt}>
                    {quickPrompt.length > 30 ? `${quickPrompt.slice(0, 30)}…` : quickPrompt}
                  </span>
                  <span className={styles.quickPromptTip}>左键插入 · 右键编辑</span>
                  {quickPromptCustom && <span className={styles.quickPromptCustomTag}>自定义</span>}
                </div>
                <TextArea
                  placeholder="例如：主角说话要更有霸气，不要出现旁白解说，控制每集分镜在15个以内，多写动作描写..."
                  value={customRequirement}
                  onChange={(e) => setCustomRequirement(e.target.value)}
                  className={styles.customReqInput}
                  rows={8}
                  showCount
                  maxLength={500}
                />
              </div>
            </div>
          </div>
        </div>
      </Modal>

      {request && <ScriptGenerationModal request={request} onAccept={saveGeneratedProject}
        onClose={() => setRequest(undefined)} />}

      {/* 快速提示词编辑弹窗（右键创作要求上方的按钮打开） */}
      <ScriptQuickPromptModal
        open={quickEditOpen}
        value={quickPrompt}
        defaultText={DEFAULT_SCRIPT_QUICK_PROMPT}
        isCustom={quickPromptCustom}
        onCancel={() => setQuickEditOpen(false)}
        onSubmit={handleSaveQuickPrompt}
      />

      {/* 常用原文编辑弹窗 */}
      <Modal
        title={null}
        open={quickNovelOpen}
        onCancel={() => setQuickNovelOpen(false)}
        footer={null}
        width={760}
        centered
        className={styles.quickNovelModal}
      >
        <div className={styles.quickNovelHead}>
          <span className={styles.quickNovelIcon}><ThunderboltOutlined /></span>
          <div className={styles.quickNovelHeadText}>
            <div className={styles.quickNovelTitle}>常用原文</div>
            <div className={styles.quickNovelSub}>保存后，左键点击「快速输入原文」即可一键插入到小说原文输入框</div>
          </div>
        </div>
        <div className={styles.quickNovelBody}>
          <TextArea
            value={quickNovelDraft}
            onChange={(e) => setQuickNovelDraft(e.target.value)}
            placeholder="粘贴你常用的设定 / 世界观 / 章节开头，保存后可反复一键插入"
            autoSize={{ minRows: 12, maxRows: 20 }}
            className={styles.quickNovelInput}
          />
        </div>
        <div className={styles.quickNovelFoot}>
          <Button onClick={() => setQuickNovelOpen(false)}>取消</Button>
          <Button type="primary" onClick={saveQuickNovel}>保存</Button>
        </div>
      </Modal>

      <ScriptEditorModal
        visible={scriptEditorVisible}
        scenes={scriptEditorProject?.script || []}
        projectName={scriptEditorProject?.name}
        onClose={() => {
          setScriptEditorVisible(false);
          setScriptEditorProject(null);
        }}
        onImport={handleScriptImport}
      />
    </LibraryPage>
  );
};

export default ProjectList;
