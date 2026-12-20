import { useEffect, useRef, useState } from 'react';
import { Modal, Tag } from 'antd';
import { Select } from './common/GlassSelect';
import { Button } from './common/LiquidGlass';
import type { ApiProvider } from '../types';
import type { StreamMetrics } from '../utils/chatCompletion';
import { aiService } from '../services/aiService';
import styles from './StreamCheck.module.css';

const ms = (time: number) => Math.round(time) + ' ms';

export function StreamCheck({ provider }: { provider: ApiProvider }) {
  const models = provider.models.filter(m => m.category === 'text');
  const [open, setOpen] = useState(false);
  const [model, setModel] = useState('');
  const [sample, setSample] = useState<StreamMetrics>();
  const [preview, setPreview] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  if (provider.enabled === false || !models.length) return null;

  function reset(id: string) {
    setModel(id);
    setSample(undefined);
    setError('');
    setPreview('');
  }
  function stop() {
    task.current?.abort();
    task.current = null;
    setBusy(false);
    setError('已停止检测');
  }
  async function run() {
    if (task.current) return;
    reset(model);
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    try {
      await aiService.streamChat({
        providerId: provider.id, requireExactProvider: true, modelOverride: model,
        signal: controller.signal,
        messages: [{ role: 'user', content: '请只原样输出以下句子，不要解释。清晨的列车驶入山谷，阳光穿过云层，照亮了远处的湖面。' }],
        onChunk: setPreview, onMetrics: setSample,
      });
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '检测失败，请检查平台配置');
    } finally {
      if (task.current === controller) {
        task.current = null;
        setBusy(false);
      }
    }
  }

  return <>
    <Button size="small" type="text" onClick={() => { reset(models[0].id); setOpen(true); }}>流式检测</Button>
    <Modal title={'流式检测 · ' + provider.name} open={open} width={520}
      onCancel={() => { stop(); setOpen(false); }}
      footer={<Button type="primary" onClick={busy ? stop : run}>{busy ? '停止检测' : '开始检测'}</Button>}>
      <div className={styles.body}>
        <Select label="待检测文本模型" showSearch disabled={busy} value={model} onChange={reset}
          options={models.map(m => ({ value: m.id, label: m.id }))} />
        <span>每次发送一条固定短句，可能产生模型费用。不会发送作品内容。</span>
        <div className={styles.preview}>{preview || (busy ? '等待首段正文…' : '模型回复将在这里实时显示')}</div>
        {error && <div role="alert" className={styles.error}>{error}</div>}
        {sample && <>
          <div><Tag>{sample.format}</Tag>{sample.format === 'JSON' ? '接口一次性返回了完整回复'
            : sample.deliveries > 1 ? '已收到多批正文' : '正文集中到达，未观察到分批输出'}</div>
          <div className={styles.metrics}>
            {[
              ['首段正文', ms(sample.firstTextMs)], ['总耗时', ms(sample.totalMs)],
              ['响应头', ms(sample.headersMs)], ['正文帧数', sample.frames],
              ['正文到达批次', sample.deliveries], ['最长帧间隔', sample.frames > 1 ? ms(sample.maxGapMs) : '—'],
            ].map(([label, value]) => <div key={label}>{label}<strong>{value}</strong></div>)}
          </div>
        </>}
      </div>
    </Modal>
  </>;
}
