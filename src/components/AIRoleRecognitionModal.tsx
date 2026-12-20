import * as React from 'react';
import { useEffect, useRef, useState } from 'react';
import { Empty, Input, Modal, Tooltip } from 'antd';
import { Button, LensTabs } from './common/LiquidGlass';

const { TextArea } = Input;
import { appMessage as message } from '../utils/antdApp';
import {
  ThunderboltOutlined, CloseOutlined, LoadingOutlined, DeleteOutlined,
  EditOutlined, PlusOutlined, UserOutlined, ArrowRightOutlined,
} from '@ant-design/icons';
import { aiService } from '../services/aiService';
import { parseVoiceCards, ParsedVoiceCard } from '../utils/voiceCardParser';
import styles from './AIRoleRecognitionModal.module.css';

interface AIRoleRecognitionModalProps {
  open: boolean;
  onClose: () => void;
  /** 点击角色卡：把提示词导入 AI 角色主输入框 */
  onApplyPrompt: (prompt: string, name: string) => void;
  textModel?: string;
  textModelProviderId?: string;
  /** 当前项目的原文（预填） */
  novelContent?: string;
}

const STORAGE_KEY = 'ai_role_recognition_cards';

const AIRoleRecognitionModal: React.FC<AIRoleRecognitionModalProps> = ({
  open, onClose, onApplyPrompt, textModel, textModelProviderId, novelContent,
}) => {
  const [tab, setTab] = useState<'input' | 'library'>('input');
  const [source, setSource] = useState('');
  const [streamText, setStreamText] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [cards, setCards] = useState<ParsedVoiceCard[]>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((x: any) => x && x.name && x.prompt) : [];
    } catch { return []; }
  });
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editPrompt, setEditPrompt] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (open) {
      setTab('input');
      setSource(prev => prev || (novelContent || '').trim());
    }
  }, [open, novelContent]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cards)); } catch { /* ignore */ }
  }, [cards]);

  const stop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
  };

  const run = async () => {
    const text = source.trim();
    if (!text) { message.warning('请先粘贴要识别的小说原文'); return; }
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError('');
    setStreamText('');
    try {
      const raw = await aiService.analyzeNovelForCharacters(text, {
        providerId: textModelProviderId,
        model: textModel,
        onChunk: (chunk) => setStreamText(chunk),
        signal: controller.signal,
        onModelFallback: (m, label) => message.info('当前模型不可用，已自动改用：' + label),
      });
      const parsed = parseVoiceCards(raw);
      if (parsed.length === 0) {
        setError('未能解析出角色，可重试或换一个文本模型');
        setTab('input');
      } else {
        setCards(prev => {
          const seen = new Set(prev.map(c => c.name + '::' + c.prompt));
          const additions = parsed.filter(c => !seen.has(c.name + '::' + c.prompt));
          return [...additions, ...prev];
        });
        setTab('library');
        message.success('识别到 ' + parsed.length + ' 个角色');
      }
    } catch (e: any) {
      const aborted = e?.name === 'AbortError' || /abort/i.test(String(e?.message || ''));
      if (aborted) message.info('已取消识别');
      else setError(e?.message || 'AI 识别失败');
    } finally {
      abortRef.current = null;
      setLoading(false);
    }
  };

  const removeCard = (index: number) => {
    setCards(prev => prev.filter((_, i) => i !== index));
    message.success('已删除角色卡');
  };

  const openEdit = (index: number) => {
    setEditingIndex(index);
    setEditName(cards[index].name);
    setEditPrompt(cards[index].prompt);
  };

  const saveEdit = () => {
    if (editingIndex === null) return;
    const name = editName.trim();
    const prompt = editPrompt.trim();
    if (!name || !prompt) { message.warning('角色名与提示词都不能为空'); return; }
    setCards(prev => prev.map((c, i) => (i === editingIndex ? { name, prompt } : c)));
    setEditingIndex(null);
    message.success('角色卡已更新');
  };

  const applyCard = (card: ParsedVoiceCard) => {
    onApplyPrompt(card.prompt, card.name);
    message.success('已把「' + card.name + '」的提示词导入到输入框');
  };

  return (
    <>
      <Modal
        title={null}
        open={open}
        onCancel={() => { stop(); onClose(); }}
        footer={null}
        width={880}
        centered
        zIndex={1200}
        className={styles.modal}
      >
        <div className={styles.head}>
          <span className={styles.headIcon}><UserOutlined /></span>
          <div className={styles.headText}>
            <div className={styles.headTitle}>AI 角色识别</div>
            <div className={styles.headSub}>从原文中提取角色形象与穿着特征，生成可直接用于出图的角色提示词</div>
          </div>
          <LensTabs label="角色识别视图" value={tab} onChange={v => setTab(v as typeof tab)}
            options={[{ value: 'input', label: '输入原文' }, { value: 'library', label: '角色库 · ' + cards.length }]} />
        </div>

        <div className={styles.body}>
          {tab === 'input' ? (
            <div className={styles.inputPane}>
              <div className={styles.labelRow}>
                <span className={styles.label}>小说原文</span>
                <span className={styles.count}>{source.length} 字</span>
              </div>
              <TextArea
                className={styles.source}
                value={source}
                onChange={e => setSource(e.target.value)}
                placeholder="粘贴小说原文（可只粘贴需要识别的章节片段）"
                autoSize={{ minRows: 8, maxRows: 14 }}
                disabled={loading}
              />
              <div className={styles.labelRow}>
                <span className={styles.label}>{loading ? '正在识别…' : streamText ? '识别输出' : '识别结果'}</span>
                {loading && (
                  <Button size="small" danger icon={<CloseOutlined />} className={styles.ghostBtn} onClick={stop}>停止</Button>
                )}
                {!loading && (
                  <Button size="small" type="primary" icon={loading ? <LoadingOutlined /> : <ThunderboltOutlined />} className={styles.primaryBtn} onClick={() => void run()}>开始识别</Button>
                )}
              </div>
              <pre className={styles.stream}>{streamText || (loading ? '' : '点击「开始识别」，解析出的角色会进入「角色库」页签')}</pre>
              {error && <div className={styles.error}>{error}</div>}
            </div>
          ) : (
            <div className={styles.listPane}>
              {cards.length === 0 ? (
                <div className={styles.empty}>
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无角色卡，先在「输入原文」页签识别" />
                </div>
              ) : (
                cards.map((card, index) => (
                  <div key={card.name + index} className={styles.card} onClick={() => applyCard(card)}>
                    <span className={styles.avatar}>{(card.name || '?').trim().slice(0, 1)}</span>
                    <div className={styles.cardBody}>
                      <div className={styles.cardName}>{card.name}</div>
                      <div className={styles.cardPrompt}>{card.prompt}</div>
                    </div>
                    <div className={styles.cardActions} onClick={(e) => e.stopPropagation()}>
                      <Tooltip title="导入到输入框">
                        <button type="button" className={styles.iconBtn} onClick={() => applyCard(card)}><ArrowRightOutlined /></button>
                      </Tooltip>
                      <Tooltip title="编辑角色提示词">
                        <button type="button" className={styles.iconBtn} onClick={() => openEdit(index)}><EditOutlined /></button>
                      </Tooltip>
                      <Tooltip title="删除角色卡">
                        <button type="button" className={styles.iconBtn + ' ' + styles.iconDanger} onClick={() => removeCard(index)}><DeleteOutlined /></button>
                      </Tooltip>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        <div className={styles.foot}>
          <span className={styles.footHint}>{textModel ? '使用文本模型：' + textModel : '请先在工作台 / AI角色 中选择文本模型'}</span>
          <span className={styles.spacer} />
          {tab === 'library' && cards.length > 0 && (
            <Button className={styles.ghostBtn} icon={<PlusOutlined />} onClick={() => setTab('input')}>继续识别</Button>
          )}
          <Button className={styles.ghostBtn} onClick={() => { stop(); onClose(); }}>关闭</Button>
        </div>
      </Modal>

      <Modal
        title={null}
        open={editingIndex !== null}
        onCancel={() => setEditingIndex(null)}
        footer={null}
        width={640}
        centered
        zIndex={1300}
        className={styles.modal}
      >
        <div className={styles.head}>
          <span className={styles.headIcon}><EditOutlined /></span>
          <div className={styles.headText}>
            <div className={styles.headTitle}>编辑角色卡</div>
            <div className={styles.headSub}>修改角色名与形象提示词，保存后立即生效</div>
          </div>
        </div>
        <div className={styles.editBody}>
          <div className={styles.label}>角色名称</div>
          <Input value={editName} onChange={e => setEditName(e.target.value)} maxLength={40} />
          <div className={styles.label}>角色提示词</div>
          <TextArea value={editPrompt} onChange={e => setEditPrompt(e.target.value)} autoSize={{ minRows: 8, maxRows: 16 }} />
        </div>
        <div className={styles.foot}>
          <span className={styles.spacer} />
          <Button className={styles.ghostBtn} onClick={() => setEditingIndex(null)}>取消</Button>
          <Button type="primary" className={styles.primaryBtn} onClick={saveEdit}>保存</Button>
        </div>
      </Modal>
    </>
  );
};

export default AIRoleRecognitionModal;
