import * as React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Empty, Input, Modal, Popconfirm, Spin, Tooltip } from 'antd';
import { Button, GlassChoiceGroup, GlassControl, LensTabs } from '../common/LiquidGlass';
import { appMessage as message } from '../../utils/antdApp';
import {
  SoundOutlined, PlusOutlined, DeleteOutlined, EditOutlined, SaveOutlined,
  HistoryOutlined, ThunderboltOutlined, LoadingOutlined, CheckCircleFilled,
  FolderOpenOutlined, CloseOutlined, SearchOutlined, ExpandOutlined,
} from '@ant-design/icons';
import FullscreenPromptEditor from '../common/FullscreenPromptEditor';
import { parseVoiceCards, ParsedVoiceCard } from '../../utils/voiceCardParser';
import { VoiceCard, VoicePreset, VoiceGroup } from '../../types';
import { getAllVoicePresets, saveVoicePreset, deleteVoicePreset, getAllVoiceGroups, saveVoiceGroup, deleteVoiceGroup } from '../../services/database';
import { aiService } from '../../services/aiService';
import {
  createVoiceCard, createVoicePreset, formatVoiceDate, hasSameVoicePreset,
  matchVoiceCards, sanitizeVoiceCards, sanitizeVoicePresets,
  isVoiceCardEnabled, countEnabledVoiceCards,
} from '../../utils/voicePrompt';
import styles from './VoiceManagerModal.module.css';

const { TextArea } = Input;

interface VoiceTemplateRef {
  id: string;
  name: string;
  type?: string;
}

interface VoiceManagerModalProps {
  visible: boolean;
  onClose: () => void;
  /** 本项目音色卡片（排列即生效，无需选择） */
  cards: VoiceCard[];
  /** 项目音色卡片变更（由工作台持久化到项目） */
  onChangeCards: (cards: VoiceCard[]) => void | Promise<void>;
  /** 当前项目名称（写入全局历史时记录来源） */
  projectName?: string;
  /** 工作台项目里的原文（用于 AI 解析生成角色音色卡） */
  novelContent?: string;
  /** 当前分镜剧情提示词：用于标记「本分镜命中」的音色卡片 */
  currentSceneText?: string;
  /** 当前工作台预览模式：图片模式下音色不参与推理，仅作提示 */
  previewMode?: 'image' | 'video';
  /** 工作台资源配置中选中的音色模板（AI 优化的必要前提） */
  voiceTemplate?: VoiceTemplateRef;
  /** 工作台资源配置中选中的文本模型 */
  textModel?: string;
  textModelProviderId?: string;
}

type VoiceTab = 'project' | 'global';

const VoiceManagerModal: React.FC<VoiceManagerModalProps> = ({
  visible, onClose, cards, onChangeCards, projectName, novelContent,
  currentSceneText, previewMode, voiceTemplate, textModel, textModelProviderId,
}) => {
  const [tab, setTab] = useState<VoiceTab>('project');
  const [presets, setPresets] = useState<VoicePreset[]>([]);
  const [presetsLoading, setPresetsLoading] = useState(false);
  const [search, setSearch] = useState('');

  // ==================== 编辑弹窗状态 ====================
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formPrompt, setFormPrompt] = useState('');
  const [optimizing, setOptimizing] = useState(false);
  const editorTextareaRef = useRef<any>(null);

  const scrollEditorToBottom = () => {
    const el = editorTextareaRef.current?.resizableTextArea?.textArea as HTMLTextAreaElement | undefined;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const optimizeAbortRef = useRef<AbortController | null>(null);

  // ==================== 全局历史 ====================
  const loadPresets = React.useCallback(async () => {
    setPresetsLoading(true);
    try {
      const list = await getAllVoicePresets();
      setPresets(sanitizeVoicePresets(list));
    } catch (error) {
      console.warn('[VoiceModal] 读取全局音色历史失败:', error);
      setPresets([]);
    } finally {
      setPresetsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    void loadPresets();
  }, [visible, loadPresets]);

  useEffect(() => {
    if (visible) return;
    // 关闭主弹窗时收起编辑态与生成中状态，避免下次打开残留
    optimizeAbortRef.current?.abort();
    optimizeAbortRef.current = null;
    setEditorOpen(false);
    setFullscreenOpen(false);
    setEditingId(null);
    setFormName('');
    setFormPrompt('');
    setOptimizing(false);
    setSearch('');
  }, [visible]);

  useEffect(() => () => { optimizeAbortRef.current?.abort(); }, []);

  const safeCards = useMemo(() => sanitizeVoiceCards(cards), [cards]);
  const matchedIds = useMemo(
    () => new Set(matchVoiceCards(currentSceneText, safeCards).map(item => item.id)),
    [currentSceneText, safeCards],
  );
  const savedKeys = useMemo(
    () => new Set(presets.map(p => `${p.name.trim()}::${p.prompt.trim()}`)),
    [presets],
  );
  const isCardInHistory = (card: VoiceCard) => savedKeys.has(`${card.name.trim()}::${card.prompt.trim()}`);

  const filteredPresets = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return presets;
    return presets.filter(p =>
      p.name.toLowerCase().includes(keyword) || p.prompt.toLowerCase().includes(keyword));
  }, [presets, search]);

  const unsavedCount = useMemo(
    () => safeCards.filter(card => card.name.trim() && card.prompt.trim() && !isCardInHistory(card)).length,
    [safeCards, savedKeys],
  );

  // ==================== 项目音色卡片 ====================
  const openCreateEditor = () => {
    optimizeAbortRef.current?.abort();
    setEditingId(null);
    setFormName('');
    setFormPrompt('');
    setOptimizing(false);
    setEditorOpen(true);
  };

  const openEditEditor = (card: VoiceCard) => {
    optimizeAbortRef.current?.abort();
    setEditingId(card.id);
    setFormName(card.name);
    setFormPrompt(card.prompt);
    setOptimizing(false);
    setEditorOpen(true);
  };

  const closeEditor = () => {
    optimizeAbortRef.current?.abort();
    optimizeAbortRef.current = null;
    setOptimizing(false);
    setFullscreenOpen(false);
    setEditorOpen(false);
    setEditingId(null);
    setFormName('');
    setFormPrompt('');
  };

  const handleSubmit = async () => {
    const name = formName.trim();
    const prompt = formPrompt.trim();
    if (!name) { message.warning('请输入角色名称'); return; }
    if (!prompt) { message.warning('请输入角色音色提示词'); return; }
    const duplicated = safeCards.some(card => card.id !== editingId
      && card.name.trim() === name && card.prompt.trim() === prompt);
    if (duplicated) { message.warning('已存在相同的角色音色卡片'); return; }

    let next: VoiceCard[];
    if (editingId) {
      next = safeCards.map(card => (card.id === editingId
        ? { ...card, name, prompt, updatedAt: new Date() }
        : card));
    } else {
      next = [...safeCards, createVoiceCard(name, prompt)];
    }
    await onChangeCards(next);
    message.success(editingId ? '音色卡片已更新' : '音色卡片已创建，将在本项目视频推理中自动生效');
    closeEditor();
  };

  const handleRemoveCard = async (card: VoiceCard) => {
    await onChangeCards(safeCards.filter(item => item.id !== card.id));
    if (editingId === card.id) closeEditor();
    message.success('音色卡片已删除');
  };

  /** 上场 / 下场切换：下场卡片不参与本项目推理匹配 */
  const handleToggleActive = async (card: VoiceCard) => {
    const nextEnabled = !isVoiceCardEnabled(card);
    const next = safeCards.map(item => (item.id === card.id
      ? { ...item, enabled: nextEnabled, updatedAt: new Date() }
      : item));
    await onChangeCards(next);
    message.success(nextEnabled
      ? `「${card.name || '未命名角色'}」已上场，将参与本项目推理匹配`
      : `「${card.name || '未命名角色'}」已下场，本项目推理不再匹配该音色`);
  };

  // ==================== AI 优化（流式写入输入框） ====================
  const canOptimize = !!voiceTemplate && !!textModel;

  const handleOptimize = async () => {
    if (!voiceTemplate) {
      message.warning('请先在工作台「提示词模板」中选择音色模板，再使用AI优化');
      return;
    }
    if (!textModel) {
      message.warning('请先在右侧「模型设置」中选择文本模型');
      return;
    }
    const rawInput = formPrompt.trim() || formName.trim();
    if (!rawInput) {
      message.warning('请输入音色提示词内容或角色名称，再使用AI优化');
      return;
    }
    const seed = formPrompt.trim();
    optimizeAbortRef.current?.abort();
    const controller = new AbortController();
    optimizeAbortRef.current = controller;
    setOptimizing(true);
    setFormPrompt('');
    try {
      const userInput = formName.trim()
        ? `角色名称：${formName.trim()}\n音色描述：${seed || '（由你根据角色名称生成合适的音色）'}`
        : `音色描述：${seed}`;
      const result = await aiService.optimizeVoicePrompt(
        userInput,
        { id: voiceTemplate.id, type: 'voice' },
        textModelProviderId,
        textModel,
        (chunk) => {
          setFormPrompt(chunk);
          scrollEditorToBottom();
        },
        controller.signal,
      );
      const finalText = (result || '').trim();
      if (!finalText) {
        setFormPrompt(seed);
        message.warning('未获取到有效音色提示词，请重试');
      } else {
        setFormPrompt(finalText);
        message.success('音色提示词已生成，可继续手动微调');
      }
    } catch (error: any) {
      setFormPrompt(seed);
      const aborted = error?.name === 'AbortError' || /abort/i.test(String(error?.message || ''));
      if (aborted) message.info('已取消AI优化');
      else message.error(error?.message || '音色优化失败，请检查模型与音色模板配置');
    } finally {
      optimizeAbortRef.current = null;
      setOptimizing(false);
    }
  };

  const cancelOptimize = () => {
    optimizeAbortRef.current?.abort();
    optimizeAbortRef.current = null;
    setOptimizing(false);
  };

  // ==================== 全局历史操作 ====================
  const saveCardToHistory = async (card: VoiceCard): Promise<boolean> => {
    const name = card.name.trim();
    const prompt = card.prompt.trim();
    if (!name || !prompt) { message.warning('角色名称与音色提示词都不能为空'); return false; }
    if (hasSameVoicePreset(presets, name, prompt)) { message.info('该音色已在全局历史中'); return false; }
    const preset = createVoicePreset(name, prompt, projectName);
    await saveVoicePreset(preset);
    setPresets(prev => [preset, ...prev]);
    return true;
  };

  const handleSaveOne = async (card: VoiceCard) => {
    const saved = await saveCardToHistory(card);
    if (saved) message.success('已保存到全局历史，其它项目可直接选用');
  };

  const handleSaveAll = async () => {
    const targets = safeCards.filter(card => card.name.trim() && card.prompt.trim() && !isCardInHistory(card));
    if (targets.length === 0) { message.info('当前没有需要保存的音色卡片'); return; }
    let count = 0;
    for (const card of targets) {
      // eslint-disable-next-line no-await-in-loop
      if (await saveCardToHistory(card)) count += 1;
    }
    if (count > 0) message.success(`已保存 ${count} 张音色卡片到全局历史`);
  };

  const handleUsePreset = async (preset: VoicePreset) => {
    const name = preset.name.trim();
    const prompt = preset.prompt.trim();
    if (!name || !prompt) { message.warning('该历史记录内容不完整，无法使用'); return; }
    if (safeCards.some(card => card.name.trim() === name && card.prompt.trim() === prompt)) {
      message.info('本项目已存在该音色卡片');
      return;
    }
    await onChangeCards([...safeCards, createVoiceCard(name, prompt)]);
    message.success(`已将「${name}」添加到本项目音色`);
    setTab('project');
  };

  const handleRemovePreset = async (preset: VoicePreset) => {
    await deleteVoicePreset(preset.id);
    setPresets(prev => prev.filter(item => item.id !== preset.id));
    message.success('已从全局历史移除');
  };


  // ==================== 分组 / 预览 ====================
  const [groups, setGroups] = useState<VoiceGroup[]>([]);
  const [activeGroupId, setActiveGroupId] = useState<string>('all');
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [groupNameDraft, setGroupNameDraft] = useState('');

  const [previewItem, setPreviewItem] = useState<{ kind: 'card' | 'preset'; id: string } | null>(null);
  const [previewTab, setPreviewTab] = useState<'preview' | 'edit'>('preview');
  const [previewName, setPreviewName] = useState('');
  const [previewDraft, setPreviewDraft] = useState('');

  const [saveCards, setSaveCards] = useState<VoiceCard[] | null>(null);
  const [saveGroupId, setSaveGroupId] = useState<string>('');
  const [saveGroupNameDraft, setSaveGroupNameDraft] = useState('');

  const loadGroups = React.useCallback(async () => {
    try {
      const list = await getAllVoiceGroups();
      setGroups(list);
    } catch (error) {
      console.warn('[VoiceModal] 读取音色分组失败:', error);
      setGroups([]);
    }
  }, []);

  useEffect(() => { if (visible) void loadGroups(); }, [visible, loadGroups]);

  const createGroup = async (name: string): Promise<VoiceGroup | null> => {
    const trimmed = name.trim();
    if (!trimmed) { message.warning('请输入分组名称'); return null; }
    if (groups.some(g => g.name.trim() === trimmed)) { message.info('已存在同名分组'); return null; }
    const group: VoiceGroup = { id: 'vg_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: trimmed, createdAt: new Date() };
    await saveVoiceGroup(group);
    setGroups(prev => [...prev, group]);
    return group;
  };

  const handleCreateGroup = async () => {
    const created = await createGroup(groupNameDraft);
    if (created) {
      setGroupNameDraft('');
      setGroupDialogOpen(false);
      message.success('已创建分组：' + created.name);
    }
  };

  const handleDeleteGroup = async (group: VoiceGroup) => {
    const used = presets.filter(p => p.groupId === group.id).length;
    if (used > 0) { message.warning('该分组下还有 ' + used + ' 张音色，请先移出后再删除'); return; }
    await deleteVoiceGroup(group.id);
    setGroups(prev => prev.filter(g => g.id !== group.id));
    if (activeGroupId === group.id) setActiveGroupId('all');
    message.success('分组已删除');
  };

  const openPreview = (kind: 'card' | 'preset', id: string, initialTab: 'preview' | 'edit' = 'preview') => {
    const item = kind === 'card' ? safeCards.find(c => c.id === id) : presets.find(x => x.id === id);
    if (!item) return;
    setPreviewItem({ kind, id });
    setPreviewTab(initialTab);
    setPreviewName(item.name || '');
    setPreviewDraft(item.prompt || '');
  };

  const closePreview = () => {
    setPreviewItem(null);
    setPreviewTab('preview');
    setPreviewName('');
    setPreviewDraft('');
  };

  const previewTarget = previewItem
    ? (previewItem.kind === 'card' ? safeCards.find(c => c.id === previewItem.id) : presets.find(x => x.id === previewItem.id))
    : null;

  const savePreview = async () => {
    if (!previewItem || !previewTarget) return;
    const name = previewName.trim();
    const prompt = previewDraft.trim();
    if (!name) { message.warning('角色名称不能为空'); return; }
    if (!prompt) { message.warning('音色提示词不能为空'); return; }
    if (previewItem.kind === 'card') {
      await onChangeCards(safeCards.map(c => c.id === previewItem.id ? { ...c, name, prompt, updatedAt: new Date() } : c));
    } else {
      const preset = previewTarget as VoicePreset;
      const next: VoicePreset = { ...preset, name, prompt, updatedAt: new Date() };
      await saveVoicePreset(next);
      setPresets(prev => prev.map(x => x.id === next.id ? next : x));
    }
    message.success('已保存修改');
    setPreviewTab('preview');
  };

  const openSaveDialog = (cardsToSave: VoiceCard[]) => {
    if (cardsToSave.length === 0) { message.info('当前没有需要保存的音色卡片'); return; }
    setSaveCards(cardsToSave);
    setSaveGroupId(groups[0]?.id || '');
    setSaveGroupNameDraft('');
  };

  const confirmSaveToGlobal = async () => {
    if (!saveCards || saveCards.length === 0) return;
    let groupId = saveGroupId;
    if (groupId === '__new__') {
      const created = await createGroup(saveGroupNameDraft);
      if (!created) return;
      groupId = created.id;
    }
    if (!groupId) { message.warning('请先创建并选择一个分组'); return; }
    let count = 0;
    for (const card of saveCards) {
      const name = card.name.trim();
      const prompt = card.prompt.trim();
      if (!name || !prompt) continue;
      if (hasSameVoicePreset(presets, name, prompt)) continue;
      const preset = { ...createVoicePreset(name, prompt, projectName), groupId };
      // eslint-disable-next-line no-await-in-loop
      await saveVoicePreset(preset);
      setPresets(prev => [preset, ...prev]);
      count += 1;
    }
    setSaveCards(null);
    if (count > 0) message.success('已保存 ' + count + ' 张音色到全局分组');
    else message.info('所选音色已在全局中');
  };

  const groupNameOf = (groupId?: string) => groups.find(g => g.id === groupId)?.name || '';

  const visiblePresets = useMemo(() => {
    if (activeGroupId === 'all') return filteredPresets;
    if (activeGroupId === 'ungrouped') return filteredPresets.filter(x => !x.groupId);
    return filteredPresets.filter(x => x.groupId === activeGroupId);
  }, [filteredPresets, activeGroupId]);

  // ==================== AI 解析原文 ====================
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [analysisText, setAnalysisText] = useState('');
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [analysisCards, setAnalysisCards] = useState<ParsedVoiceCard[]>([]);
  const [analysisError, setAnalysisError] = useState('');
  const [analysisPicked, setAnalysisPicked] = useState<Set<string>>(new Set());
  const [previewOptimizing, setPreviewOptimizing] = useState(false);
  const [analysisSource, setAnalysisSource] = useState('');
  const analysisAbortRef = useRef<AbortController | null>(null);

  const cardKeyOf = (item: ParsedVoiceCard) => item.name + '::' + item.prompt;

  const runAnalysis = async (sourceOverride?: string) => {
    const source = (sourceOverride ?? analysisSource ?? '').trim();
    if (!source) { message.warning('请先粘贴小说原文，或先在作品区录入原文'); return; }
    if (!voiceTemplate) { message.warning('请先在工作台「提示词模板」中选择音色模板'); return; }
    if (!textModel) { message.warning('请先在工作台「模型设置」中选择文本模型'); return; }
    analysisAbortRef.current?.abort();
    const controller = new AbortController();
    analysisAbortRef.current = controller;
    setAnalysisLoading(true);
    setAnalysisText('');
    setAnalysisCards([]);
    setAnalysisError('');
    setAnalysisPicked(new Set());
    try {
      const raw = await aiService.analyzeNovelForVoiceCards(source, {
        voiceTemplate: voiceTemplate as any,
        providerId: textModelProviderId,
        model: textModel,
        onChunk: (text) => setAnalysisText(text),
        signal: controller.signal,
        onModelFallback: (model, label) => message.info('当前模型不可用，已自动改用：' + label),
      });
      const parsed = parseVoiceCards(raw);
      setAnalysisCards(parsed);
      setAnalysisPicked(new Set(parsed.map(cardKeyOf)));
      if (parsed.length === 0) {
        setAnalysisError('未能解析出角色卡，可重试或换用其它文本模型');
      }
    } catch (error: any) {
      const aborted = error?.name === 'AbortError' || /abort/i.test(String(error?.message || ''));
      if (aborted) message.info('已取消解析');
      else setAnalysisError(error?.message || 'AI 解析失败');
    } finally {
      analysisAbortRef.current = null;
      setAnalysisLoading(false);
    }
  };

  const openAnalysis = () => {
    const source = (novelContent || '').trim();
    setAnalysisSource(source);
    setAnalysisOpen(true);
    if (source) void runAnalysis(source);
    else setAnalysisText('');
  };

  const stopAnalysis = () => {
    analysisAbortRef.current?.abort();
    analysisAbortRef.current = null;
    setAnalysisLoading(false);
  };

  const togglePick = (item: ParsedVoiceCard) => {
    const key = cardKeyOf(item);
    setAnalysisPicked(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const addPickedCards = async () => {
    const picked = analysisCards.filter(c => analysisPicked.has(cardKeyOf(c)));
    if (picked.length === 0) { message.warning('请先勾选要添加的角色卡'); return; }
    const existing = new Set(safeCards.map(c => c.name.trim() + '::' + c.prompt.trim()));
    const additions = picked.filter(c => !existing.has(c.name.trim() + '::' + c.prompt.trim()));
    if (additions.length === 0) { message.info('所选角色卡都已存在于本项目'); return; }
    await onChangeCards([...safeCards, ...additions.map(c => createVoiceCard(c.name, c.prompt))]);
    message.success('已添加 ' + additions.length + ' 张角色音色卡');
    setAnalysisOpen(false);
  };

  const optimizePreview = async () => {
    if (!voiceTemplate) { message.warning('请先选择音色模板'); return; }
    if (!textModel) { message.warning('请先选择文本模型'); return; }
    const seed = previewDraft.trim();
    const input = '角色名称：' + (previewName.trim() || '未命名角色') + '\n现有音色描述：' + (seed || '（无，请根据角色名称重新设计）');
    setPreviewOptimizing(true);
    try {
      const result = await aiService.optimizeVoicePrompt(
        input, voiceTemplate as any, textModelProviderId, textModel,
        (chunk) => setPreviewDraft(chunk),
      );
      // 若服务端返回余额/权限问题，服务层会自动切换平台重试，这里提示最终使用的模型
      if (result && result.trim()) setPreviewDraft(result.trim());
      message.success('AI 优化完成，可继续微调');
    } catch (error: any) {
      message.error(error?.message || 'AI 优化失败');
    } finally {
      setPreviewOptimizing(false);
    }
  };

  // ==================== 渲染 ====================
  const renderVoiceCard = (card: VoiceCard) => {
    const enabled = isVoiceCardEnabled(card);
    const hit = enabled && matchedIds.has(card.id);
    const inHistory = isCardInHistory(card);
    return (
      <div
        key={card.id}
        data-choice-tile={enabled}
        className={[styles.sqCard, hit ? styles.sqCardHit : '', enabled ? styles.sqCardOn : styles.sqCardOff].filter(Boolean).join(' ')}
        onClick={() => void handleToggleActive(card)}
        title={enabled ? '点击让该音色下场' : '点击让该音色上场'}
      >
        <div className={styles.sqTop}>
          <span className={styles.sqAvatar}>{(card.name || '?').trim().slice(0, 1)}</span>
          <span className={[styles.sqState, enabled ? styles.sqStateOn : styles.sqStateOff].join(' ')}>
            <i />{enabled ? '上场中' : '已下场'}
          </span>
        </div>
        <div className={styles.sqName}>{card.name || '未命名角色'}</div>
        <div className={styles.sqPrompt}>{card.prompt || '（未填写音色提示词）'}</div>
        <div className={styles.sqMetaRow}>
          {hit && <span className={styles.sqBadgeHit}>本分镜命中</span>}
          {inHistory && <span className={styles.sqBadgeSaved}>已存全局</span>}
        </div>
        <div className={styles.sqActions} onClick={(e) => e.stopPropagation()}>
          <Tooltip title={inHistory ? '已在全局中' : '保存到全局分组'}>
            <button type="button" className={styles.sqIconBtn} disabled={inHistory} onClick={() => openSaveDialog([card])}>
              <SaveOutlined />
            </button>
          </Tooltip>
          <Tooltip title="编辑音色提示词">
            <button type="button" className={styles.sqIconBtn} onClick={() => openPreview('card', card.id, 'edit')}>
              <EditOutlined />
            </button>
          </Tooltip>
          <Popconfirm title="删除这张音色卡片？" okText="删除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void handleRemoveCard(card)}>
            <Tooltip title="删除">
              <button type="button" className={styles.sqIconBtn + ' ' + styles.sqIconDanger}><DeleteOutlined /></button>
            </Tooltip>
          </Popconfirm>
        </div>
      </div>
    );
  };

  const renderPresetCard = (preset: VoicePreset) => (
    <div key={preset.id} className={styles.sqCard + ' ' + styles.sqCardGlobal} onClick={() => openPreview('preset', preset.id)}>
      <div className={styles.sqTop}>
        <span className={styles.sqAvatar + ' ' + styles.sqAvatarGlobal}>{(preset.name || '?').trim().slice(0, 1)}</span>
        <span className={styles.sqState + ' ' + styles.sqStateGlobal}>
          <i />{groupNameOf(preset.groupId) || '未分组'}
        </span>
      </div>
      <div className={styles.sqName}>{preset.name || '未命名角色'}</div>
      <div className={styles.sqPrompt}>{preset.prompt || '（未填写音色提示词）'}</div>
      <div className={styles.sqMetaRow}>
        <span className={styles.sqBadgeGroup}>全局</span>
      </div>
      <div className={styles.sqActions} onClick={(e) => e.stopPropagation()}>
        <Tooltip title="加入本项目">
          <button type="button" className={styles.sqIconBtn + ' ' + styles.sqIconPrimary} onClick={() => void handleUsePreset(preset)}>
            <PlusOutlined />
          </button>
        </Tooltip>
        <Tooltip title="编辑音色提示词">
          <button type="button" className={styles.sqIconBtn} onClick={() => openPreview('preset', preset.id, 'edit')}>
            <EditOutlined />
          </button>
        </Tooltip>
        <Popconfirm title="从全局移除？" okText="移除" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => void handleRemovePreset(preset)}>
          <Tooltip title="移除">
            <button type="button" className={styles.sqIconBtn + ' ' + styles.sqIconDanger}><DeleteOutlined /></button>
          </Tooltip>
        </Popconfirm>
      </div>
    </div>
  );

  const renderProjectTab = () => (
    <>
      <div className={styles.wideToolbar}>
        <Button type="primary" icon={<PlusOutlined />} className={styles.primaryBtn} onClick={openCreateEditor}>新建音色</Button>
        <Button icon={<ThunderboltOutlined />} className={styles.aiParseBtn} onClick={openAnalysis}>
          AI 解析原文
        </Button>
        <Button icon={<SaveOutlined />} className={styles.ghostBtn} disabled={unsavedCount === 0} onClick={() => openSaveDialog(safeCards.filter(c => c.name.trim() && c.prompt.trim() && !isCardInHistory(c)))}>
          存入全局{unsavedCount > 0 ? '（' + unsavedCount + '）' : ''}
        </Button>
        <span className={styles.wideToolbarHint}>本项目 {safeCards.length} 张 · {countEnabledVoiceCards(safeCards)} 张上场 · 点击卡片可预览</span>
      </div>
      {safeCards.length === 0 ? (
        <div className={styles.emptyWrap}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span className={styles.emptyText}>暂无音色卡片{'\n'}创建后仅在本项目生效，视频推理时按角色名称自动匹配</span>} />
        </div>
      ) : (
        <div className={styles.sqGrid}>{safeCards.map(renderVoiceCard)}</div>
      )}
    </>
  );

  const renderGlobalTab = () => (
    <>
      <div className={styles.groupBar}>
        <GlassChoiceGroup label="音色分组" value={activeGroupId} className={styles.groupChips}>
          <GlassControl className={styles.groupChip} aria-pressed={activeGroupId === 'all'} onClick={() => setActiveGroupId('all')}>全部 · {presets.length}</GlassControl>
          <GlassControl className={styles.groupChip} aria-pressed={activeGroupId === 'ungrouped'} onClick={() => setActiveGroupId('ungrouped')}>未分组</GlassControl>
          {groups.map(g => (
            <span key={g.id} className={styles.groupChipWrap}>
              <GlassControl className={styles.groupChip} aria-pressed={activeGroupId === g.id} onClick={() => setActiveGroupId(g.id)}>
                {g.name} · {presets.filter(p => p.groupId === g.id).length}
              </GlassControl>
              <Popconfirm title="删除该分组？" okText="删除" cancelText="取消" onConfirm={() => void handleDeleteGroup(g)}>
                <button type="button" className={styles.groupChipDel} aria-label={'删除分组 ' + g.name}><CloseOutlined /></button>
              </Popconfirm>
            </span>
          ))}
        </GlassChoiceGroup>
        <Button size="small" icon={<FolderOpenOutlined />} className={styles.ghostBtn} onClick={() => setGroupDialogOpen(true)}>新建分组</Button>
      </div>
      <div className={styles.wideToolbar}>
        <Input
          size="small"
          className={styles.searchInput}
          prefix={<SearchOutlined className={styles.searchIcon} />}
          placeholder="搜索角色名称或音色提示词"
          value={search}
          allowClear
          onChange={e => setSearch(e.target.value)}
        />
        <span className={styles.wideToolbarHint}>全局 {presets.length} 条 · 当前分组 {visiblePresets.length} 条</span>
      </div>
      {presetsLoading ? (
        <div className={styles.emptyWrap}><Spin /></div>
      ) : visiblePresets.length === 0 ? (
        <div className={styles.emptyWrap}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={<span className={styles.emptyText}>{presets.length === 0 ? '暂无全局音色\n在工作台音色中把卡片存入全局分组' : '该分组下没有匹配的音色'}</span>} />
        </div>
      ) : (
        <div className={styles.sqGrid}>{visiblePresets.map(renderPresetCard)}</div>
      )}
    </>
  );

  return (
    <>
      <Modal
        title={null}
        open={visible}
        onCancel={onClose}
        footer={null}
        width="85vw"
        centered
        destroyOnHidden
        zIndex={1100}
        className={styles.voiceModalWide}
        styles={{ body: { padding: 0 } }}
      >
        <div className={styles.wideHead}>
          <span className={styles.wideHeadLogo}><SoundOutlined /></span>
          <div className={styles.wideHeadText}>
            <div className={styles.wideHeadTitle}>角色音色</div>
            <div className={styles.wideHeadSub}>音色卡片按「角色名称」与分镜剧情自动匹配；点击卡片可预览或直接编辑提示词</div>
          </div>
          <LensTabs label="音色来源" value={tab} onChange={v => setTab(v as VoiceTab)}
            options={[{ value: 'project', label: '本项目 · ' + safeCards.length }, { value: 'global', label: '全局音色 · ' + presets.length }]} />
        </div>

        <div className={styles.wideBody}>
          {tab === 'project' ? renderProjectTab() : renderGlobalTab()}
        </div>

        <div className={styles.wideFoot}>
          <span className={styles.footDot} />
          {previewMode === 'image' && matchedIds.size > 0
            ? '当前为「图片」模式：已命中 ' + matchedIds.size + ' 张音色卡片，切换到「视频」并推理后自动固定音色'
            : '仅对「视频提示词推理」生效：分镜剧情中出现角色名称时自动匹配'}
        </div>
      </Modal>

      <Modal title={null} open={!!previewItem} onCancel={closePreview} footer={null} width={720} centered zIndex={1200} className={styles.previewModal}>
        {previewTarget && (
          <div className={styles.pvWrap}>
            <div className={styles.pvHead}>
              <span className={styles.pvAvatar}>{(previewName || '?').trim().slice(0, 1)}</span>
              <div className={styles.pvHeadText}>
                <div className={styles.pvName}>{previewName || '未命名角色'}</div>
                <div className={styles.pvSub}>{previewItem && previewItem.kind === 'card' ? '本项目音色卡片' : '全局音色'}{groupNameOf((previewTarget as VoicePreset).groupId) ? ' · ' + groupNameOf((previewTarget as VoicePreset).groupId) : ''}</div>
              </div>
              <LensTabs label="音色内容" value={previewTab} onChange={v => setPreviewTab(v as typeof previewTab)}
                options={[{ value: 'preview', label: '预览' }, { value: 'edit', label: '编辑' }]} />
            </div>
            <div className={styles.pvBody}>
              {previewTab === 'preview' ? (
                <>
                  <div className={styles.pvSectionLabel}>角色名称</div>
                  <div className={styles.pvNameBox}>{previewName}</div>
                  <div className={styles.pvSectionLabel}>音色提示词</div>
                  <div className={styles.pvPromptBox}>{previewDraft || '（未填写音色提示词）'}</div>
                </>
              ) : (
                <>
                  <div className={styles.pvSectionLabel}>角色名称</div>
                  <Input value={previewName} onChange={e => setPreviewName(e.target.value)} maxLength={40} />
                  <div className={styles.pvSectionLabel}>音色提示词</div>
                  <TextArea value={previewDraft} onChange={e => setPreviewDraft(e.target.value)} autoSize={{ minRows: 8, maxRows: 16 }} />
                </>
              )}
            </div>
            <div className={styles.pvFoot}>
              {previewTab === 'edit' ? (
                <>
                  <Button className={styles.aiParseBtn} icon={previewOptimizing ? <LoadingOutlined /> : <ThunderboltOutlined />} disabled={previewOptimizing} onClick={() => void optimizePreview()}>
                    {previewOptimizing ? 'AI 优化中…' : 'AI 优化'}
                  </Button>
                  <span className={styles.footSpacer} />
                  <Button className={styles.ghostBtn} onClick={() => { setPreviewTab('preview'); setPreviewName(previewTarget.name || ''); setPreviewDraft(previewTarget.prompt || ''); }}>还原</Button>
                  <Button type="primary" className={styles.primaryBtn} onClick={() => void savePreview()}>保存修改</Button>
                </>
              ) : (
                <>
                  <Button className={styles.ghostBtn} onClick={closePreview}>关闭</Button>
                  <Button type="primary" className={styles.primaryBtn} onClick={() => setPreviewTab('edit')}>编辑提示词</Button>
                </>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* AI 解析原文 → 角色音色卡 */}
      <Modal
        title={null}
        open={analysisOpen}
        onCancel={() => { stopAnalysis(); setAnalysisOpen(false); }}
        footer={null}
        width={940}
        centered
        zIndex={1300}
        getContainer={() => document.body}
        className={styles.analysisModal}
        maskClosable={!analysisLoading}
      >
        <div className={styles.anHead}>
          <span className={styles.anIcon}><ThunderboltOutlined /></span>
          <div className={styles.anHeadText}>
            <div className={styles.anTitle}>AI 解析原文生成角色音色</div>
            <div className={styles.anSub}>
              结合当前音色模板{voiceTemplate ? '「' + voiceTemplate.name + '」' : ''}与文本模型，逐字流式分析原文人物，输出可直接使用的角色音色卡
            </div>
          </div>
          {analysisLoading && (
            <Button size="small" danger icon={<CloseOutlined />} className={styles.ghostBtn} onClick={stopAnalysis}>停止</Button>
          )}
        </div>
        <div className={styles.anSource}>
          <div className={styles.anSourceHead}>
            <span className={styles.anSourceLabel}>原文内容</span>
            <span className={styles.anSourceCount}>{analysisSource.length} 字</span>
            {!!novelContent && novelContent.trim() !== analysisSource.trim() && (
              <button type="button" className={styles.anSourceReset} onClick={() => setAnalysisSource((novelContent || '').trim())}>恢复项目原文</button>
            )}
          </div>
          <TextArea
            className={styles.anSourceInput}
            value={analysisSource}
            onChange={e => setAnalysisSource(e.target.value)}
            placeholder="在这里直接粘贴小说原文（可只粘贴需要分析的章节片段），然后点击「重新解析」"
            autoSize={{ minRows: 3, maxRows: 6 }}
            disabled={analysisLoading}
          />
        </div>

        <div className={styles.anBody}>
          <div className={styles.anLeft}>
            <div className={styles.anLabel}>
              {analysisLoading ? '正在流式分析…' : analysisText ? '分析过程' : '等待开始'}
              <span className={styles.anCount}>{analysisText.length} 字符</span>
            </div>
            <pre className={styles.anStream}>{analysisText || (analysisLoading ? '' : '点击右下角「重新解析」开始')}</pre>
            {analysisError && <div className={styles.anError}>{analysisError}</div>}
          </div>
          <div className={styles.anRight}>
            <div className={styles.anLabel}>
              解析结果 · {analysisCards.length} 张
              {analysisCards.length > 0 && <span className={styles.anCount}>已选 {analysisPicked.size}</span>}
            </div>
            <div className={styles.anCards}>
              {analysisCards.length === 0 ? (
                <div className={styles.anEmpty}>{analysisLoading ? '等待模型输出 JSON…' : '暂无结果'}</div>
              ) : analysisCards.map(item => {
                const key = cardKeyOf(item);
                const picked = analysisPicked.has(key);
                return (
                  <div key={key} data-choice-tile={picked} className={[styles.anCard, picked ? styles.anCardOn : ''].filter(Boolean).join(' ')} onClick={() => togglePick(item)}>
                    <div className={styles.anCardTop}>
                      <span className={styles.anCardAvatar}>{(item.name || '?').trim().slice(0, 1)}</span>
                      <span className={styles.anCardName}>{item.name}</span>
                      <span className={styles.anCheck}>{picked ? '✓' : ''}</span>
                    </div>
                    <div className={styles.anCardPrompt}>{item.prompt}</div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        <div className={styles.anFoot}>
          <Button className={styles.ghostBtn} onClick={() => void runAnalysis(analysisSource)} disabled={analysisLoading}>重新解析</Button>
          <span className={styles.footSpacer} />
          <Button className={styles.ghostBtn} onClick={() => { stopAnalysis(); setAnalysisOpen(false); }}>取消</Button>
          <Button type="primary" className={styles.primaryBtn} disabled={analysisPicked.size === 0} onClick={() => void addPickedCards()}>
            添加所选（{analysisPicked.size}）
          </Button>
        </div>
      </Modal>

      <Modal title={null} open={!!saveCards} onCancel={() => setSaveCards(null)} footer={null} width={480} centered zIndex={1250} className={styles.groupModal}>
        <div className={styles.gmHead}>
          <span className={styles.gmIcon}><SaveOutlined /></span>
          <div>
            <div className={styles.gmTitle}>保存到全局分组</div>
            <div className={styles.gmSub}>选择或新建一个分组，便于按作品管理角色音色</div>
          </div>
        </div>
        <div className={styles.gmBody}>
          <div className={styles.gmLabel}>目标分组</div>
          <GlassChoiceGroup label="目标分组" value={saveGroupId} className={styles.gmGroups}>
            {groups.map(g => (
              <GlassControl key={g.id} className={styles.gmGroup} aria-pressed={saveGroupId === g.id} onClick={() => setSaveGroupId(g.id)}>
                <FolderOpenOutlined /> {g.name}
              </GlassControl>
            ))}
            <GlassControl className={styles.gmGroup} aria-pressed={saveGroupId === '__new__'} onClick={() => setSaveGroupId('__new__')}>
              <PlusOutlined /> 新建分组
            </GlassControl>
          </GlassChoiceGroup>
          {saveGroupId === '__new__' && (
            <Input className={styles.gmInput} placeholder="输入新分组名称，例如：列车求生" value={saveGroupNameDraft} onChange={e => setSaveGroupNameDraft(e.target.value)} onPressEnter={() => void createGroup(saveGroupNameDraft)} />
          )}
        </div>
        <div className={styles.gmFoot}>
          <Button className={styles.ghostBtn} onClick={() => setSaveCards(null)}>取消</Button>
          <Button type="primary" className={styles.primaryBtn} onClick={() => void confirmSaveToGlobal()}>保存</Button>
        </div>
      </Modal>

      <Modal title={null} open={groupDialogOpen} onCancel={() => setGroupDialogOpen(false)} footer={null} width={420} centered zIndex={1250} className={styles.groupModal}>
        <div className={styles.gmHead}>
          <span className={styles.gmIcon}><FolderOpenOutlined /></span>
          <div>
            <div className={styles.gmTitle}>新建音色分组</div>
            <div className={styles.gmSub}>按小说 / 项目建立文件夹，集中管理角色音色</div>
          </div>
        </div>
        <div className={styles.gmBody}>
          <Input className={styles.gmInput} placeholder="分组名称，例如：列车求生" value={groupNameDraft} onChange={e => setGroupNameDraft(e.target.value)} onPressEnter={() => void handleCreateGroup()} />
        </div>
        <div className={styles.gmFoot}>
          <Button className={styles.ghostBtn} onClick={() => setGroupDialogOpen(false)}>取消</Button>
          <Button type="primary" className={styles.primaryBtn} onClick={() => void handleCreateGroup()}>创建</Button>
        </div>
      </Modal>

      <Modal
        title={null}
        open={editorOpen}
        onCancel={closeEditor}
        footer={null}
        width={680}
        centered
        destroyOnHidden
        zIndex={1250}
        maskClosable={!optimizing}
        keyboard={!optimizing}
        className={styles.editorModal}
      >
        <div className={styles.editorHead}>
          <span className={styles.headIcon}><SoundOutlined /></span>
          <div className={styles.headText}>
            <div className={styles.headTitle}>{editingId ? '编辑音色卡片' : '新建音色卡片'}</div>
            <div className={styles.headSub}>{voiceTemplate ? 'AI 优化将严格按当前音色模板生成，并实时流式写入输入框' : '未选择音色模板：AI 优化已禁用'}</div>
          </div>
          {voiceTemplate && <span className={styles.templateChip}><SoundOutlined style={{ fontSize: 11 }} /> {voiceTemplate.name}</span>}
        </div>
        <div className={styles.editorBody}>
          <div className={styles.editorField}>
            <label className={styles.editorLabel}>角色名称</label>
            <Input size="small" placeholder="例如：张三（用于匹配分镜剧情中的角色名）" value={formName} maxLength={40} onChange={e => setFormName(e.target.value)} />
          </div>
          <div className={styles.editorField}>
            <div className={styles.editorLabelRow}>
              <label className={styles.editorLabel}>角色音色提示词</label>
              <div className={styles.editorTools}>
                <Tooltip title={voiceTemplate ? (textModel ? '按音色模板流式生成' : '请先选择文本模型') : '请先选择音色模板'}>
                  <span>
                    <Button type="text" size="small" className={styles.optimizeBtn} icon={optimizing ? <LoadingOutlined /> : <ThunderboltOutlined />} disabled={!canOptimize || optimizing} onClick={handleOptimize}>
                      {optimizing ? 'AI优化中...' : 'AI优化'}
                    </Button>
                  </span>
                </Tooltip>
                <Tooltip title="放大预览编辑">
                  <Button type="text" size="small" className={styles.iconBtn} icon={<ExpandOutlined />} onClick={() => setFullscreenOpen(true)} />
                </Tooltip>
              </div>
            </div>
            <TextArea
              ref={editorTextareaRef}
              placeholder="输入音色描述后点击「AI优化」"
              value={formPrompt}
              onChange={e => setFormPrompt(e.target.value)}
              autoSize={{ minRows: 5, maxRows: 10 }}
            />
            {optimizing && (
              <div className={styles.streamBar}>
                <span className={styles.streamDot} />
                <span className={styles.streamLabel}>AI 正在流式生成音色提示词</span>
                <span className={styles.streamChars}>{formPrompt.length} 字</span>
              </div>
            )}
          </div>
        </div>
        <div className={styles.editorFoot}>
          {optimizing && <Button size="small" danger icon={<CloseOutlined />} className={styles.ghostBtn} onClick={cancelOptimize}>取消生成</Button>}
          <span className={styles.footSpacer} />
          <Button size="small" className={styles.ghostBtn} onClick={closeEditor} disabled={optimizing}>取消</Button>
          <Button size="small" type="primary" className={styles.primaryBtn} onClick={handleSubmit} disabled={optimizing}>{editingId ? '保存修改' : '创建音色'}</Button>
        </div>
      </Modal>

      <FullscreenPromptEditor open={fullscreenOpen} title="编辑角色音色提示词" value={formPrompt} placeholder="在这里完整编辑音色提示词..." onChange={setFormPrompt} onClose={() => setFullscreenOpen(false)} />
    </>
  );
};

export default VoiceManagerModal;
