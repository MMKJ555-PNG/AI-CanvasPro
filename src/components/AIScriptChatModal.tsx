/**
 * AI 对话生成脚本弹窗
 *
 * 功能：
 *  1. 正常聊天对话（多轮、流式、可中断）
 *  2. 核心：脚本生成模式 ——
 *     - 选择提示词库「脚本」模板 → 模板内容作为"文档"发送给 AI
 *     - 上传 .txt/.md 文档 → 内容按文档形式发送给 AI
 *     - 输入框文本自动转换为文档发送给 AI
 *     - 最终通过 脚本模板 + 原文内容 + 对话输入的要求提示词 → 流式生成完整脚本
 *  3. 每条 AI 气泡配有「解析」按钮 → 超强通用解析 → 导入工作台为独立分镜项目
 */
import * as React from 'react';
import { useEffect, useRef, useState, useMemo, useCallback } from 'react';
import { Modal, Input, Upload, Spin, Tooltip, Popconfirm, message } from 'antd';
import { Select } from './common/GlassSelect';
import { Button } from './common/LiquidGlass';
import {
  RobotOutlined, SendOutlined, UploadOutlined, FileTextOutlined,
  StopOutlined, ImportOutlined, ClearOutlined, UserOutlined, CloseOutlined, CopyOutlined,
} from '@ant-design/icons';

import { aiService } from '../services/aiService';
import { loadApiProviders } from '../services/secureStorage';
import { getAllPromptTemplates } from '../services/database';
import { parseScriptTextUniversal, parsedScenesToSceneObjects, extractScriptBody } from '../utils/scriptParser';
import { normalizeImportedScenePrompt } from '../utils/scenePrompt';
import { v4 as uuidv4 } from 'uuid';
import type { ApiProvider, ProviderModel, PromptTemplate } from '../types';
import styles from './AIScriptChatModal.module.css';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  failed?: boolean;
  isScript?: boolean;   // AI 生成内容被判定为脚本（显示解析按钮）
  parseSuccess?: boolean;
  parseInfo?: string;
}

interface AIScriptChatModalProps {
  open: boolean;
  onClose: () => void;
  onImportScenes: (scenes: import('../types').Scene[], projectName: string) => void;
}

// 脚本生成模式下的专用系统提示词：让 AI 输出结构化分镜脚本
const SCRIPT_GENERATION_SYSTEM = `你是一位专业的 AI 漫剧编剧。你的任务是：严格依据用户提供的【脚本模板】和【原文文档】（或原文内容），生成一份完整的漫剧分镜脚本。

【脚本模板】
{模板内容}

【生成规则】
1. 严格遵循脚本模板的格式结构与要求，不得改动模板的章节规则
2. 必须完整覆盖原文的剧情，不得省略关键场景、人物关系和情节推进
3. 每个分镜必须用清晰的分镜标记开头，推荐格式：【分镜 1】、【分镜 2】…（或使用模板指定的标记）
4. 每个分镜内必须包含以下字段（中文字段名）：
   - 场景：<场景描述>
   - 角色：<出现角色>
   - 动作：<动作描述>
   - 对白：<台词内容>
   - 旁白：<解说词（如需要）>
5. 对白必须有情感/语气（可选）：角色名（情绪；语速）："对白内容"
6. 使用中文输出

【输出格式 — 必须严格遵守】
a. 如需说明/分析（如创作思路、简要说明），请在开头用不超过 2 句话表达。
b. 说明之后必须另起一行，输出独立一行标记：【脚本正题】
c. 【脚本正题】行之后，只能输出纯脚本正文（各个【分镜 N】），禁止再出现任何说明、分析、总结、问候语。
d. 脚本正文结束前不得输出任何多余文字；无需输出【脚本正题结束】标记。
e. 【脚本正题】这个标记必须原样输出，不能改写、不能省略。`;

export const AIScriptChatModal: React.FC<AIScriptChatModalProps> = ({ open, onClose, onImportScenes }) => {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [scriptMode, setScriptMode] = useState(false); // 是否启用脚本生成模式（选择模板后自动开启）

  // 记忆键
  const M_KEY_PLATFORM = 'aisc_platform';
  const M_KEY_MODEL = 'aisc_model';
  const M_KEY_TEMPLATE = 'aisc_template';
  const M_KEY_DOC = 'aisc_doc';
  const M_KEY_DOCNAME = 'aisc_docname';

  // 脚本模板
  const [scriptTemplates, setScriptTemplates] = useState<PromptTemplate[]>([]);
  const [scriptTemplatesLoaded, setScriptTemplatesLoaded] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | undefined>(() => localStorage.getItem(M_KEY_TEMPLATE) || undefined);
  const selectedTemplate = useMemo(() => scriptTemplates.find(t => t.id === selectedTemplateId), [scriptTemplates, selectedTemplateId]);

  // 原文文档
  const [docContent, setDocContent] = useState(() => localStorage.getItem(M_KEY_DOC) || '');
  const [docName, setDocName] = useState(() => localStorage.getItem(M_KEY_DOCNAME) || '用户输入内容.txt');
  const [docModalOpen, setDocModalOpen] = useState(false);
  const [docDraft, setDocDraft] = useState('');
  const [docDraftName, setDocDraftName] = useState('');

  // 模型
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [providersLoaded, setProvidersLoaded] = useState(false);
  const [platformId, setPlatformId] = useState<string | undefined>(() => localStorage.getItem(M_KEY_PLATFORM) || undefined);
  const [textModel, setTextModel] = useState<string | undefined>(() => localStorage.getItem(M_KEY_MODEL) || undefined);
  const platform = useMemo(() => providers.find(p => p.id === platformId), [providers, platformId]);
  const textModels = useMemo(() => {
    if (!platform) return [];
    const seen = new Set<string>(); const r: ProviderModel[] = [];
    platform.models.forEach(m => { if ((m.category === 'text' || m.category === 'other') && !seen.has(m.id)) { seen.add(m.id); r.push(m); } });
    return r;
  }, [platform]);

  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const lastStreamingContentRef = useRef('');

  // 初始化：加载模板与模型（模板列表加载完成后才校验记忆中的模板是否仍存在）
  useEffect(() => {
    getAllPromptTemplates().then(tpls => {
      const list = tpls.filter(t => t.type === 'script');
      setScriptTemplates(list);
      setScriptTemplatesLoaded(true);
      // 记忆的模板已不存在 → 清理
      setSelectedTemplateId(prev => {
        if (prev && !list.some(t => t.id === prev)) {
          localStorage.removeItem(M_KEY_TEMPLATE);
          return undefined;
        }
        return prev;
      });
    }).catch(() => setScriptTemplatesLoaded(true));
    loadApiProviders().then(p => {
      const list = p.filter(x => x.enabled !== false);
      setProviders(list);
      setProvidersLoaded(true);
      // 恢复记忆的平台/模型（若仍存在）
      setPlatformId(prev => {
        const saved = localStorage.getItem(M_KEY_PLATFORM);
        if (saved && list.some(x => x.id === saved)) return saved;
        return prev;
      });
    }).catch(() => setProvidersLoaded(true));
  }, []);
  // 记忆：平台/模型/模板/文档
  useEffect(() => {
    if (selectedTemplateId) localStorage.setItem(M_KEY_TEMPLATE, selectedTemplateId);
    else localStorage.removeItem(M_KEY_TEMPLATE);
  }, [selectedTemplateId]);
  useEffect(() => {
    if (platformId) localStorage.setItem(M_KEY_PLATFORM, platformId);
    else localStorage.removeItem(M_KEY_PLATFORM);
  }, [platformId]);
  useEffect(() => {
    if (textModel) localStorage.setItem(M_KEY_MODEL, textModel);
    else localStorage.removeItem(M_KEY_MODEL);
  }, [textModel]);
  useEffect(() => {
    if (docContent) { localStorage.setItem(M_KEY_DOC, docContent); localStorage.setItem(M_KEY_DOCNAME, docName); }
    else { localStorage.removeItem(M_KEY_DOC); localStorage.removeItem(M_KEY_DOCNAME); }
  }, [docContent, docName]);
  // 模型校验：平台切换后若记忆模型不属于该平台则清空
  useEffect(() => {
    if (!providersLoaded || !platform) return;
    if (textModel && !platform.models.some(m => m.id === textModel)) {
      setTextModel(undefined);
    }
  }, [providersLoaded, platform, textModel]);

  // 打开时：重置对话消息（保留模板/文档/模型记忆）；关闭时中断
  useEffect(() => {
    if (open) {
      setMessages([{
        id: uuidv4(),
        role: 'assistant',
        content: '你好！我是 AI 编剧助手 🤖\n\n· 选择「脚本模板」并上传原文文档后，输入要求即可生成完整分镜脚本\n· 也可以直接正常对话，咨询脚本创作建议\n· 生成脚本后点击气泡上的「解析脚本」按钮即可导入工作台',
      }]);
      setInput('');
      setScriptMode(!!selectedTemplateId || !!docContent.trim());
    } else {
      abortRef.current?.abort();
      abortRef.current = null;
      setStreaming(false);
    }
  }, [open]);

  // 自动滚动到底部
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages]);

  const modelError = !platform ? '请先选择 API 平台' : !textModel ? '请选择文本模型' : null;

  // 文件导入（文档）
  const handleDocUpload = (file: File) => {
    if (file.size > 5 * 1024 * 1024) { message.warning('文档不能超过 5MB'); return false; }
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = (e.target?.result as string) || '';
      setDocContent(text);
      setDocName(file.name);
      message.success(`已导入文档：${file.name}（${text.length} 字）`);
    };
    reader.readAsText(file, 'utf-8');
    return false;
  };

  // 打开文档弹窗（预填当前文档内容）
  const openDocModal = () => {
    setDocDraft(docContent);
    setDocDraftName(docName === '用户输入内容.txt' ? '' : docName);
    setDocModalOpen(true);
  };
  // 确认文档弹窗
  const confirmDocModal = () => {
    const content = docDraft.trim();
    if (!content) {
      setDocContent('');
      setDocName('用户输入内容.txt');
    } else {
      setDocContent(content);
      setDocName(docDraftName.trim() || `输入原文_${Date.now()}.txt`);
    }
    setDocModalOpen(false);
  };

  const appendMessage = (m: ChatMessage) => setMessages(prev => [...prev, m]);
  const updateLastMessage = (id: string, patch: Partial<ChatMessage>) =>
    setMessages(prev => prev.map(m => (m.id === id ? { ...m, ...patch } : m)));

  // 复制消息内容（气泡文本当前可自由选择；提供一键复制）
  const handleCopyMessage = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      message.success('已复制');
    } catch {
      message.error('复制失败');
    }
  };

  // 判断内容是否是脚本（先分离正题，避免分析/说明文字误判）
  const looksLikeScript = useCallback((content: string): boolean => {
    if (!content) return false;
    const body = extractScriptBody(content);
    return /【?\s*分镜\s*[\d一二三四五六七八九十]/.test(body)
      || /【?\s*镜头\s*[\d一二三四五六七八九十]/.test(body)
      || /^\s*\[\s*\{[\s\S]*\}\s*\]\s*$/.test(body.trim())
      || /(场景[：:]|角色[：:]|对白[：:])/.test(body);
  }, []);

  // 发送消息（对话或生成脚本）
  const handleSend = async () => {
    const text = input.trim();
    if (!text) return;
    if (streaming) { message.warning('AI 正在回复中，请先中断或等待完成'); return; }
    if (modelError) { message.warning(modelError); return; }

    // 若为脚本模式且无文档内容，把当前输入作为文档内容
    if (scriptMode && !docContent.trim()) {
      setDocContent(text);
      setDocName('对话内容.txt');
    }

    appendMessage({ id: uuidv4(), role: 'user', content: text });
    setInput('');

    const assistantMsg: ChatMessage = {
      id: uuidv4(),
      role: 'assistant',
      content: '',
      streaming: true,
    };
    appendMessage(assistantMsg);
    setStreaming(true);
    lastStreamingContentRef.current = '';

    const abort = new AbortController();
    abortRef.current = abort;

    try {
      // 构建消息
      let systemPrompt: string;
      let userContent = text;
      const source = scriptMode && selectedTemplate ? docContent.trim() || text : '';
      if (scriptMode && selectedTemplate) {
        const template = selectedTemplate.positive_prompt
          + (selectedTemplate.negative_prompt ? '\n【禁止事项】\n' + selectedTemplate.negative_prompt : '');
        systemPrompt = SCRIPT_GENERATION_SYSTEM.replace('{模板内容}', () => template);
        // Send the document once, even when the first user turn doubles as source material.
        userContent = `【原文文档】\n${source}\n\n【用户要求】\n${source === text ? '按照模板生成完整脚本' : text}`;
      } else {
        // 普通对话
        systemPrompt = '你是一位专业的 AI 漫剧编剧助手。你可以帮用户创作漫剧脚本、提供建议、分析剧情。如果用户要求生成脚本，请使用【分镜 N】标记输出脚本，每个分镜包含：场景、角色、动作、对白、旁白字段。回答使用中文。';
      }

      const history: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
        { role: 'system', content: systemPrompt },
      ];
      // 带上下文：最近 8 条
      const recent = messages.filter(m => !m.failed && !(m.role === 'user' && m.content === source)).slice(-8);
      recent.forEach(m => { history.push({ role: m.role, content: m.content }); });
      history.push({ role: 'user', content: userContent });

      const fullText = await aiService.streamChat({
        messages: history,
        providerId: platformId,
        modelOverride: textModel,
        signal: abort.signal,
        onChunk: (partial) => {
          lastStreamingContentRef.current = partial;
          updateLastMessage(assistantMsg.id, { content: partial });
        },
      });

      const isScript = looksLikeScript(fullText);
      updateLastMessage(assistantMsg.id, { streaming: false, isScript });
    } catch (e: any) {
      if (e?.name === 'AbortError') {
        const partial = lastStreamingContentRef.current;
        updateLastMessage(assistantMsg.id, {
          streaming: false,
          content: partial ? `${partial}\n\n（已中断）` : '（已中断）',
          isScript: looksLikeScript(partial),
        });
      } else {
        const partial = lastStreamingContentRef.current;
        updateLastMessage(assistantMsg.id, {
          streaming: false, failed: true,
          content: (partial ? partial + '\n\n' : '') + `⚠️ 请求失败：${e?.message || '请检查模型配置'}`,
        });
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
  };

  // 解析脚本并导入
  const handleParse = async (msg: ChatMessage) => {
    if (!looksLikeScript(msg.content)) {
      message.warning('该内容未识别为脚本格式');
      return;
    }
    const result = parseScriptTextUniversal(msg.content);
    if (!result.success) {
      updateLastMessage(msg.id, { parseSuccess: false, parseInfo: result.message });
      message.error(result.message);
      return;
    }
    const scenes = parsedScenesToSceneObjects(result.scenes).map(normalizeImportedScenePrompt);
    updateLastMessage(msg.id, {
      parseSuccess: true,
      parseInfo: `解析成功：共 ${scenes.length} 个分镜${result.message ? `（${result.message}）` : ''}`,
    });
    onImportScenes(
      scenes,
      `AI对话脚本_${new Date().toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}_${scenes.length}镜`,
    );
  };

  const handleClear = () => {
    setMessages([{
      id: uuidv4(),
      role: 'assistant',
      content: '对话已清空。选择脚本模板并上传原文文档后，输入要求即可生成脚本。',
    }]);
  };

  // 渲染 AI 内容：分离【脚本正题】与说明文字，正题高亮展示
  const renderAssistantContent = (content: string) => {
    const markerIdx = content.indexOf('【脚本正题】');
    if (markerIdx === -1) {
      return <pre className={styles.msgPre}>{content}</pre>;
    }
    const before = content.slice(0, markerIdx).trim();
    const body = content.slice(markerIdx + '【脚本正题】'.length).trim();
    return (
      <div>
        {before && <pre className={styles.msgPre}>{before}</pre>}
        {body && (
          <div className={styles.scriptBodyBlock}>
            <div className={styles.scriptBodyTag}><FileTextOutlined /> 脚本正题</div>
            <pre className={styles.scriptBodyPre}>{body}</pre>
          </div>
        )}
      </div>
    );
  };

  return (
    <Modal
      className={styles.modal}
      title={null}
      open={open}
      onCancel={() => { if (!streaming) onClose(); else message.warning('AI 正在生成中，请先中断'); }}
      footer={null}
      width={880}
      centered
      destroyOnHidden={false}
      styles={{ body: { height: '76vh', padding: 0 } }}
    >
      <div className={styles.wrap} data-selectable="true">
        {/* 头部 */}
        <div className={styles.head}>
          <div className={styles.headIcon}><RobotOutlined /></div>
          <div className={styles.headText}>
            <div className={styles.headTitle}>AI 对话生成脚本</div>
            <div className={styles.headSub}>选择模板与文档，AI 按模板生成完整分镜脚本</div>
          </div>
          <div className={styles.headActions}>
            <Tooltip title="清空对话">
              <Button type="text" icon={<ClearOutlined />} onClick={handleClear} />
            </Tooltip>
          </div>
        </div>

        {/* 工具区：模板 / 文档 / 模型 */}
        <div className={styles.toolbar}>
          <div className={styles.toolbarItem}>
            <span className={styles.toolbarLabel}>脚本模板</span>
            <Select
              label="脚本模板"
              className={styles.toolbarSelect}
              placeholder="选择提示词库脚本模板"
              value={selectedTemplateId}
              onChange={(v) => {
                setSelectedTemplateId(v);
                if (v) {
                  setScriptMode(true);
                  message.success('已启用脚本生成模式：模板将作为创作依据');
                } else {
                  setScriptMode(false);
                }
              }}
              allowClear
              options={scriptTemplates}
            />
          </div>
          <div className={styles.toolbarItem}>
            <span className={styles.toolbarLabel}>原文文档</span>
            <div className={styles.docBox}>
              {docContent ? (
                <button type="button" className={styles.docChipBtn} onClick={openDocModal}>
                  <FileTextOutlined />
                  <span className={styles.docName} title={docName}>{docName}</span>
                  <span className={styles.docLen}>{docContent.length} 字</span>
                  <Upload accept=".txt,.md" showUploadList={false} beforeUpload={handleDocUpload}>
                    <span className={styles.docReplace} title="更新文档" onClick={(e) => e.stopPropagation()}><UploadOutlined /></span>
                  </Upload>
                  <span className={styles.docRemove} title="清空" onClick={(e) => { e.stopPropagation(); setDocContent(''); setDocName('用户输入内容.txt'); }}><CloseOutlined /></span>
                </button>
              ) : (
                <button type="button" className={styles.docAddBtn} onClick={openDocModal}>
                  <FileTextOutlined /> 文档内容
                </button>
              )}
            </div>
          </div>
          <div className={styles.toolbarItem}>
            <span className={styles.toolbarLabel}>调用模型</span>
            <Select
              label="API 平台"
              className={styles.toolbarSelect}
              placeholder="API 平台"
              value={platformId}
              onChange={setPlatformId}
              options={providers}
            />
          </div>
          <div className={styles.toolbarItem}>
            <span className={styles.toolbarLabel}>文本模型</span>
            <Select
              label="文本模型"
              className={styles.toolbarSelect}
              placeholder="选择文本模型"
              value={textModel}
              onChange={setTextModel}
              disabled={!platform}
              options={textModels}
            />
          </div>
        </div>

        {/* 脚本模式提示 */}
        {scriptMode && selectedTemplate && (
          <div className={styles.scriptModeBar}>
            <FileTextOutlined />
            <span>脚本模式已启用 · 模板「{selectedTemplate.name}」+ 原文文档 {docName}，输入要求即可生成脚本</span>
          </div>
        )}

        {/* 消息列表 */}
        <div className={styles.msgList} ref={listRef}>
          {messages.map(m => (
            <div key={m.id} className={`${styles.msgRow} ${m.role === 'user' ? styles.msgUser : styles.msgAssistant}`}>
              <div className={`${styles.avatar} ${m.role === 'user' ? styles.avatarUser : styles.avatarAi}`}>
                {m.role === 'user' ? <UserOutlined /> : <RobotOutlined />}
              </div>
              <div className={styles.msgBubble}>
                <div className={styles.msgContent}>
                  {m.content ? (
                    m.role === 'assistant' ? renderAssistantContent(m.content) : (
                      <pre className={styles.msgPre}>{m.content}</pre>
                    )
                  ) : m.streaming ? (
                    <Spin size="small" />
                  ) : null}
                  {m.streaming && m.content && <span className={styles.cursor} />}
                </div>
                {!m.streaming && m.content && (
                  <div className={styles.msgActions}>
                    <Button
                      size="small"
                      type="text"
                      icon={<CopyOutlined />}
                      className={styles.copyBtn}
                      onClick={() => handleCopyMessage(m.content)}
                    >
                      复制
                    </Button>
                    {m.role === 'assistant' && looksLikeScript(m.content) && (
                      <Popconfirm
                        title="将该脚本解析并导入工作台？"
                        okText="解析导入"
                        cancelText="取消"
                        onConfirm={() => handleParse(m)}
                      >
                        <Button size="small" type="text" icon={<ImportOutlined />} className={styles.parseBtn}>
                          解析脚本 → 导入工作台
                        </Button>
                      </Popconfirm>
                    )}
                    {m.parseSuccess && (
                      <span className={styles.parseOk}><FileTextOutlined /> {m.parseInfo}</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* 输入区 */}
        <div className={styles.inputArea}>
          {scriptMode && (
            <div className={styles.inputHint}>
              <FileTextOutlined /> 未上传文档时，输入内容将自动作为原文文档发送给 AI
            </div>
          )}
          <div className={styles.inputRow}>
            <Input.TextArea
              className={styles.input}
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder={scriptMode
                ? '输入你的要求（如：按模板生成脚本，主角是……），未上传文档时此内容将作为原文…'
                : '输入消息，或选择脚本模板与文档后输入要求生成脚本…'}
              autoSize={{ minRows: 1, maxRows: 5 }}
              onPressEnter={(e) => {
                if (!e.shiftKey) { e.preventDefault(); handleSend(); }
              }}
            />
            {streaming ? (
              <Button danger className={styles.stopBtn} icon={<StopOutlined />} onClick={handleStop}>
                <span className={styles.stopBtnText}>停止</span>
              </Button>
            ) : (
              <Button type="primary" className={styles.sendBtn} icon={<SendOutlined />} onClick={handleSend} disabled={!input.trim() || !!modelError}>
                <span className={styles.sendBtnText}>发送</span>
              </Button>
            )}
          </div>
        </div>
      </div>

      {/* 文档内容弹窗：上传文档 / 输入原文 */}
      <Modal
        className={styles.docModal}
        title={null}
        open={docModalOpen}
        onCancel={() => setDocModalOpen(false)}
        footer={[
          <Button key="cancel" onClick={() => setDocModalOpen(false)}>取消</Button>,
          <Button key="ok" type="primary" onClick={confirmDocModal} className={styles.docModalOk}>确定</Button>,
        ]}
        width={620}
        centered
        destroyOnHidden={false}
      >
        <div className={styles.docModalHead}>
          <FileTextOutlined />
          <div>
            <div className={styles.docModalTitle}>原文文档</div>
            <div className={styles.docModalSub}>上传 .txt/.md 文档，或在下方直接输入原文内容</div>
          </div>
        </div>
        <div className={styles.docModalBody}>
          <div className={styles.docModalTabs}>
            <div className={styles.docModalTab} onClick={() => { document.getElementById('doc-file-input')?.click(); }}>
              <UploadOutlined />
              <span>上传文档</span>
            </div>
            <div className={styles.docModalTab}>
              <FileTextOutlined />
              <span>输入原文</span>
            </div>
          </div>
          <input
            id="doc-file-input"
            type="file"
            accept=".txt,.md"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) handleDocUpload(file);
              e.target.value = '';
            }}
          />
          <Input
            className={styles.docModalName}
            placeholder="文档名称（可选，如：小说第一章）"
            value={docDraftName}
            onChange={e => setDocDraftName(e.target.value)}
          />
          <Input.TextArea
            className={styles.docModalTextarea}
            autoSize={{ minRows: 10, maxRows: 20 }}
            showCount
            maxLength={30000}
            placeholder="在此输入原文内容（小说/剧本/大纲等），发送给 AI 作为创作素材…"
            value={docDraft}
            onChange={e => setDocDraft(e.target.value)}
          />
        </div>
      </Modal>
    </Modal>
  );
};

export default AIScriptChatModal;
