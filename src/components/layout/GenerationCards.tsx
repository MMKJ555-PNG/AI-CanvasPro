import { forwardRef, useEffect, useRef, useState, type ReactNode } from 'react';
import { Tooltip } from 'antd';
import { CloseOutlined, ExclamationCircleOutlined, PictureOutlined, UserOutlined } from '@ant-design/icons';
import { GlassPane, ThinkingIndicator } from '../common/LiquidGlass';
import finish from './CardFinish.module.css';
import styles from './GenerationCards.module.css';

interface RailProps {
  subject: '角色' | '场景';
  count: number;
  running: number;
  completed: number;
  children: ReactNode;
}

export function TaskRail({ subject, count, running, completed, children }: RailProps) {
  const strip = useRef<HTMLDivElement>(null);
  const empty = count === 0;
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      const end = el.scrollWidth - el.clientWidth;
      if (event.deltaY > 0 ? el.scrollLeft >= end - 1 : el.scrollLeft <= 0) return;
      event.preventDefault();
      el.scrollLeft += event.deltaY;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [empty]);

  return (
    <section className={styles.rail} aria-label={subject + '任务'}>
      <div className={styles.heading}>
        <h2>{subject}任务</h2>
        <span>{count} 个</span>
        {running > 0 && <span className={styles.running}>生成中 {running}</span>}
        {!empty && <span className={styles.done}>已完成 {completed}</span>}
        {count > 1 && <small>滚轮可左右浏览</small>}
      </div>
      {empty ? (
        <div className={styles.empty}>
          <div className={styles.emptyCard}>
            <span className={finish.wash} aria-hidden="true" />
            <GlassPane />
            <span className={finish.tile} aria-hidden="true">{subject === '角色' ? <UserOutlined /> : <PictureOutlined />}</span>
            <div>
              <strong>还没有生成{subject}</strong>
              <p>输入{subject}描述后点击「生成{subject}」，结果会出现在这里</p>
            </div>
          </div>
        </div>
      ) : (
        <div ref={strip} className={styles.strip}>{children}</div>
      )}
    </section>
  );
}

interface TaskProps {
  status: 'completed' | 'failed' | 'generating';
  image?: string;
  prompt: string;
  date: string;
  format: string;
  error?: string;
  progress?: number;
  onPreview: () => void;
  children: ReactNode;
}

export const TaskCard = forwardRef<HTMLDivElement, TaskProps>(function TaskCard({
  status, image, prompt, date, format, error, progress, onPreview, children,
}, ref) {
  const [broken, setBroken] = useState<string>();
  const previewable = status === 'completed' && image && broken !== image;
  return (
    <div ref={ref} className={styles.task} data-status={status}>
      {previewable ? (
        <button type="button" className={styles.preview} title={prompt} aria-label={`查看大图 ${prompt}`} onClick={onPreview}>
          <img src={image} alt="" loading="lazy" decoding="async" onError={() => setBroken(image)} />
        </button>
      ) : (
        <div className={styles.state}>
          {status === 'generating' ? (
            <><ThinkingIndicator size={30} label="生成中" />{progress ? progress + '%' : '生成中…'}</>
          ) : status === 'failed' ? (
            <><ExclamationCircleOutlined />生成失败</>
          ) : (
            <><PictureOutlined />暂无预览图</>
          )}
        </div>
      )}
      <span className={styles.status} data-glass-skip="">
        {status === 'completed' ? '已完成' : status === 'failed' ? '已失败' : '生成中'}
      </span>
      <div className={styles.tools} data-glass-skip="">{children}</div>
      <div className={styles.caption}>
        <GlassPane frosted />
        <div className={styles.prompt} title={prompt}>{prompt}</div>
        {status === 'failed' && error && <div className={styles.error} title={error}>{error}</div>}
        <div className={styles.meta}><span>{date}</span><span>{format}</span></div>
      </div>
    </div>
  );
});

export function TaskAction({ label, onClick, disabled, danger, children }: {
  label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: ReactNode;
}) {
  return (
    <Tooltip title={label}>
      <button type="button" aria-label={label} onClick={onClick} disabled={disabled} data-danger={danger}>
        {children}
      </button>
    </Tooltip>
  );
}

export function ReferenceTile({ image, index, onRemove, onPreview }: {
  image: string; index: number; onRemove: () => void; onPreview?: () => void;
}) {
  const thumb = <img src={image} alt={`参考图 ${index + 1}`} />;
  return (
    <div className={styles.reference}>
      {onPreview ? <button type="button" className={styles.preview} onClick={onPreview}>{thumb}</button> : thumb}
      <button type="button" className={styles.remove} onClick={onRemove}
        title="移除参考图" aria-label={`移除参考图 ${index + 1}`}><CloseOutlined /></button>
      <span>参考 {index + 1}</span>
    </div>
  );
}
