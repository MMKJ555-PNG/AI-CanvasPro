import { memo, useEffect, useRef, useState } from 'react';
import { Modal } from 'antd';
import { Button, Switch, LensTabs, ThinkingIndicator } from './common/LiquidGlass';
import { ArrowDownOutlined, CheckCircleOutlined, CopyOutlined, VideoCameraOutlined } from '@ant-design/icons';
import type { PromptTemplate } from '../types';
import { aiService, type ScriptMode, type ScriptScene } from '../services/aiService';
import { createScenePreview } from '../utils/scriptGeneration';
import { appMessage } from '../utils/antdApp';
import styles from './ScriptGenerationModal.module.css';

export interface ScriptRequest {
  title: string;
  source: string;
  mode: ScriptMode;
  requirement: string;
  template: PromptTemplate;
  providerId?: string;
  model?: string;
  continuity: boolean;
  rewrite?: boolean;
}

export function ContinuitySwitch({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  return <div className={styles.switch}>
    <Switch showLabel size="small" checked={value} onChange={onChange} aria-label="镜头连贯性" />
    承接动作、视线和道具状态，保留有意转场
  </div>;
}

export function TemplateDetails({ template }: { template?: PromptTemplate }) {
  if (!template) return null;
  return <details className={styles.details}>
    <summary>查看模板规则 · {template.positive_prompt?.trim().length || 0} 字</summary>
    <div>{template.positive_prompt || '模板为空，请更换模板'}
      {template.negative_prompt && <><strong>禁止事项</strong>{template.negative_prompt}</>}
    </div>
  </details>;
}

const Card = memo(({ scene, number }: { scene: ScriptScene; number: number }) =>
  <article className={styles.card}>
    <header>分镜 {String(number).padStart(2, '0')} <span>{scene.character}</span></header>
    <h4>{scene.sceneDescription}</h4>
    {scene.actionDescription && <p>动作　{scene.actionDescription}</p>}
    {scene.dialogue && <blockquote>{scene.dialogue}</blockquote>}
    {scene.narration && <p>旁白　{scene.narration}</p>}
  </article>
);

type Phase = 'waiting' | 'writing' | 'ready' | 'error' | 'stopped' | 'saving';
const labels = { waiting: '等待模型响应', writing: '正在生成', ready: '待确认', error: '生成失败', stopped: '已停止', saving: '正在保存' };

export default function ScriptGenerationModal({ request, onAccept, onClose }: {
  request: ScriptRequest;
  onAccept: (scenes: ScriptScene[]) => Promise<void> | void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('waiting');
  const [attempt, setAttempt] = useState(0);
  const [retry, setRetry] = useState('');
  const [error, setError] = useState('');
  const [raw, setRaw] = useState('');
  const [scenes, setScenes] = useState<ScriptScene[]>([]);
  const [view, setView] = useState('分镜预览');
  const [follow, setFollow] = useState(true);
  const viewport = useRef<HTMLDivElement>(null);
  const controller = useRef<AbortController>();
  const saving = useRef(false);
  const busy = phase === 'waiting' || phase === 'writing';
  const [pair, setPair] = useState(0);
  const comparing = view === '相邻对照';
  const cards = view !== '原始返回';

  useEffect(() => {
    const task = new AbortController();
    controller.current = task;
    const { signal } = task;
    let preview = createScenePreview();
    let latest = '';
    function flush() {
      setRaw(latest);
      setScenes(preview(latest));
    }
    function reset() {
      latest = '';
      preview = createScenePreview();
      flush();
      setPhase('waiting');
      setFollow(true);
      setPair(0);
      setView('分镜预览');
      setError('');
    }
    reset();
    setRetry('');
    async function run() {
      try {
        const result = await aiService.generateScript(request.source, request.mode, request.requirement, {
          template: request.template, providerId: request.providerId, model: request.model,
          rewrite: request.rewrite, continuity: request.continuity, signal,
          onRetry: reason => {
            if (signal.aborted) return;
            reset();
            setRetry(reason);
          },
          onChunk: text => {
            if (signal.aborted) return;
            latest = text;
            flush();
            setPhase('writing');
          },
        });
        if (signal.aborted) return;
        setRaw(latest);
        setScenes(result);
        setPhase('ready');
        // Keep the reader's position when they have scrolled back during generation.
        setFollow(false);
      } catch (e) {
        if (signal.aborted) return;
        flush();
        setPhase('error');
        setError(e instanceof Error ? e.message : '请检查模型配置');
      }
    }
    signal.onabort = () => { flush(); setPhase('stopped'); };
    void run();
    return () => {
      signal.onabort = null;
      task.abort();
    };
  }, [request, attempt]);

  useEffect(() => {
    const el = viewport.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  }, [raw, follow, view]);

  async function accept() {
    if (saving.current || phase !== 'ready') return;
    saving.current = true;
    setPhase('saving');
    setError('');
    try {
      await onAccept(scenes);
    } catch (e) {
      saving.current = false;
      setPhase('ready');
      setError('写入失败，可直接再次确认。' + (e instanceof Error ? e.message : ''));
    }
  }

  const { rewrite, title, template, mode, model } = request;
  return <Modal open className={styles.modal} centered width={800} maskClosable={false} closable={false} keyboard={false}
    title={<div className={styles.title}><VideoCameraOutlined />{rewrite ? '重写脚本' : '生成分镜'}<span>{title}</span></div>}
    footer={null} zIndex={1200}>
    <div className={styles.meta}>{template.name}　/　{rewrite ? '脚本优化' : mode === 'dialogue' ? '纯对话' : '解说与对话'}　/　{model || '默认模型'}</div>
    <div className={styles.row}>
      <LensTabs label="脚本预览" value={view} options={scenes.length > 1 && phase === 'ready' ? ['分镜预览', '相邻对照', '原始返回'] : ['分镜预览', '原始返回']} onChange={v => {
        setView(String(v));
        if (viewport.current) viewport.current.scrollTop = 0;
      }} />
      <div className={styles.stats}>
        {busy ? <ThinkingIndicator size={24} label="正在生成脚本" /> : phase === 'ready' && <CheckCircleOutlined />}
        <span role="status">{labels[phase]}</span>　{scenes.length} 镜 · {raw.length.toLocaleString()} 字符
      </div>
    </div>
    {retry && phase !== 'ready' && <div className={styles.note}>首次校验未通过（{retry}），已发起一次格式重试。</div>}
    {comparing && <div className={styles.row}>
      <Button size="small" disabled={!pair} onClick={() => { setPair(pair - 1); viewport.current?.scrollTo(0, 0); }}>上一组</Button>
      <span className={styles.note}>第 {pair + 1} → {pair + 2} 镜 · 核对动作、视线与道具</span>
      <Button size="small" disabled={pair + 2 >= scenes.length} onClick={() => { setPair(pair + 1); viewport.current?.scrollTo(0, 0); }}>下一组</Button>
    </div>}
    <div className={styles.stage}>
      <div className={comparing ? styles.compareViewport : styles.viewport} ref={viewport} tabIndex={0} onScroll={e => {
        const el = e.currentTarget;
        setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 32);
      }}>
        {comparing ? <div className={styles.pair}>
          {scenes.slice(pair, pair + 2).map((scene, i) => <Card key={pair + i} scene={scene} number={pair + i + 1} />)}
        </div> : cards && scenes.length ? scenes.map((scene, i) => <Card key={i} scene={scene} number={i + 1} />)
          : raw && !cards ? <pre>{raw}</pre>
          : <div className={styles.empty}><VideoCameraOutlined />
              {busy ? raw ? '正在编写首镜，可切换到原始返回查看' : '等待首镜 · 完整分镜会逐条显示'
                : raw ? '未识别出完整分镜，可查看原始返回' : '暂无分镜'}
            </div>}
      </div>
      {busy && !follow && <Button shape="round" className={styles.follow} icon={<ArrowDownOutlined />} onClick={() => setFollow(true)}>跟随最新</Button>}
    </div>
    {error ? <div role="alert" className={styles.error}>{error}</div>
      : <div className={styles.note}>{busy ? '格式校验失败时会自动重试一次，可能产生额外费用。'
        : phase === 'ready' ? rewrite ? '仅填入编辑器，导入后才保存。增删或调序后请核对原有媒体。' : '请核对对白和末镜，确认后创建作品。'
        : phase === 'stopped' ? '已停止接收，未保存。关闭前可复制已返回内容。' : labels[phase]}</div>}
    <div className={styles.row}>
      <Button type="text" disabled={!raw} icon={<CopyOutlined />} onClick={async () => {
        try { await navigator.clipboard.writeText(raw); appMessage.success('已复制原始返回'); }
        catch { setView('原始返回'); appMessage.warning('请手动选择并复制原始返回'); }
      }}>复制原始返回</Button>
      {busy ? <Button danger onClick={() => controller.current?.abort()}>停止生成</Button>
        : <div className={styles.actions}>
          <Button disabled={phase === 'saving'} onClick={onClose}>返回修改</Button>
          {phase === 'ready' || phase === 'saving'
            ? <Button type="primary" loading={phase === 'saving'} onClick={accept}>{rewrite ? '填入编辑器' : '创建并进入工作台'}</Button>
            : <Button type="primary" onClick={() => setAttempt(a => a + 1)}>重新生成</Button>}
        </div>}
    </div>
  </Modal>;
}
