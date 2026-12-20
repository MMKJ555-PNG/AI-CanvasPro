import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Tooltip } from 'antd';
import { CheckCircleFilled, DownOutlined, PictureOutlined, UpOutlined } from '@ant-design/icons';
import { CardSelection } from '../common/LiquidGlass';
import { useGlassSelection } from '../../utils/liquidGlass';
import type { Scene } from '../../types';
import finish from '../layout/CardFinish.module.css';
import styles from './WorkspaceSceneList.module.css';

interface Props {
  projectId: string;
  scenes: Scene[];
  activeId: string | null;
  mode: 'image' | 'video';
  prompt: string;
  onSelect: (id: string) => void;
  onMerge: (id: string, direction: 'up' | 'down') => void;
}

type RowProps = Pick<Props, 'mode' | 'onSelect' | 'onMerge'> & {
  scene: Scene;
  index: number;
  last: boolean;
  livePrompt?: string;
};

function readPreference(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

const SceneRow = memo(function SceneRow({ scene, index, last, livePrompt, mode, onSelect, onMerge }: RowProps) {
  const active = livePrompt !== undefined;
  const [failedFrame, setFailedFrame] = useState<string>();
  const frame = scene.images?.keyFrame;
  let description = livePrompt?.trim();
  if (!description) {
    const savedMode = readPreference('ws_pmode_' + scene.id) || mode;
    const saved = savedMode === 'image' ? scene.imagePrompt : scene.videoPrompt;
    description = String(saved || scene.imagePrompt || scene.videoPrompt || scene.prompt || scene.description || '').trim();
  }
  return (
    <div className={styles.sceneThumb} aria-current={active || undefined}>
      {active && <CardSelection />}
      <button type="button" className={styles.select} onClick={() => onSelect(scene.id)}
        aria-label={`分镜 ${index + 1}`} aria-pressed={active}>
        <span className={styles.frame} aria-hidden="true">
          {frame && frame !== failedFrame
            ? <img src={frame} alt="" loading="lazy" decoding="async" onError={() => setFailedFrame(frame)} />
            : <span className={finish.tile}><PictureOutlined /></span>}
        </span>
        <span className={styles.info}>
          <span className={styles.title}>
            分镜 {String(index + 1).padStart(2, '0')}
            {active && <CheckCircleFilled aria-hidden="true" />}
          </span>
          <span className={styles.description}>{description || '无描述'}</span>
        </span>
      </button>
      {(index > 0 || !last) && <div className={styles.sceneMergeCol}>
        {index > 0 && <Tooltip title="向上整合到上一个分镜">
          <button type="button" className={styles.sceneMergeBtn} aria-label="向上整合到上一个分镜"
            onClick={() => onMerge(scene.id, 'up')}><UpOutlined /></button>
        </Tooltip>}
        {!last && <Tooltip title="向下整合到下一个分镜">
          <button type="button" className={styles.sceneMergeBtn} aria-label="向下整合到下一个分镜"
            onClick={() => onMerge(scene.id, 'down')}><DownOutlined /></button>
        </Tooltip>}
      </div>}
    </div>
  );
});

// Keep one block above and below the viewport. Spacers preserve native scrolling,
// the existing card selection animation and the saved offset in CSS pixels.
const BLOCK = 5;
const STRIDE = 106; // 96px card + 10px gap, including borders
const INITIAL_ROWS = 20;

export default memo(function WorkspaceSceneList({ projectId, scenes, activeId, mode, prompt, onSelect, onMerge }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: INITIAL_ROWS });
  const count = scenes.length;
  const start = Math.min(range.start, Math.max(0, count - 1));
  const end = Math.min(count, range.end);
  useGlassSelection(list, activeId);

  useLayoutEffect(() => {
    const element = list.current!;
    const key = 'ws_scroll_' + projectId;
    const offset = Number(readPreference(key));
    element.scrollTop = Number.isFinite(offset) ? offset : 0;
    let timer: number | undefined;
    const flush = () => {
      if (timer === undefined) return;
      clearTimeout(timer);
      timer = undefined;
      try { localStorage.setItem(key, String(element.scrollTop)); } catch { /* storage disabled */ }
    };
    const updateRange = () => {
      const top = element.scrollTop;
      const start = Math.max(0, (Math.floor(top / (BLOCK * STRIDE)) - 1) * BLOCK);
      const end = (Math.ceil((top + element.clientHeight) / (BLOCK * STRIDE)) + 1) * BLOCK;
      setRange(prev => prev.start === start && prev.end === end ? prev : { start, end });
    };
    const onScroll = () => {
      updateRange();
      clearTimeout(timer);
      timer = window.setTimeout(flush, 150);
    };
    updateRange();
    const resize = new ResizeObserver(updateRange);
    resize.observe(element);
    element.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pagehide', flush);
    return () => {
      resize.disconnect();
      element.removeEventListener('scroll', onScroll);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [projectId]);

  return (
    <div ref={list} className={styles.leftColList} data-choice-group="" data-glass-skip="">
      {start > 0 && <div aria-hidden="true" style={{ height: start * STRIDE }} />}
      {scenes.slice(start, end).map((scene, i) => (
        <SceneRow key={scene.id} scene={scene} index={start + i} last={start + i === count - 1}
          livePrompt={scene.id === activeId ? prompt : undefined} mode={mode} onSelect={onSelect} onMerge={onMerge} />
      ))}
      {end < count && <div aria-hidden="true" style={{ height: (count - end) * STRIDE }} />}
    </div>
  );
});
