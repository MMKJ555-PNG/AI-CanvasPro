import * as React from 'react';
import { Spin } from 'antd';
import { CloseCircleOutlined, PlayCircleOutlined } from '@ant-design/icons';
import { CardSelection, GlassChoiceGroup } from '../common/LiquidGlass';
import { observeNearby } from '../../utils/observeNearby';
import styles from './PreviewTaskRail.module.css';

export interface PreviewTaskItem {
  id: string;
  type: 'image' | 'video';
  url: string;
  status?: 'generating' | 'completed' | 'failed';
  progress?: number;
  stage?: string;
  detail?: string;
  createdAt: string;
  prompt?: string;
  /** 该任务属于哪个分镜 */
  sceneId?: string;
}

export interface PreviewTaskRailProps {
  tasks: PreviewTaskItem[];
  activeId?: string | null;
  runningCount?: number;
  onSelect: (task: PreviewTaskItem) => void;
  /** 当前正在看的分镜；不属于它的任务会标出所属分镜（跨分镜运行中任务也照样展示） */
  currentSceneId?: string;
  sceneTitles?: Record<string, string>;
}

const STAGE_LABELS: Record<string, string> = {
  boot: '准备环境',
  guest: '账号环境',
  upload: '上传素材',
  canvas: '创建画布',
  submit: '提交任务',
  polling: '生成中',
  done: '返回结果',
};

const TaskCard = React.memo(function TaskCard({ task, active, badge, onSelect }: {
  task: PreviewTaskItem;
  active: boolean;
  badge?: string;
  onSelect: PreviewTaskRailProps['onSelect'];
}) {
  const card = React.useRef<HTMLDivElement>(null);
  const [nearby, setNearby] = React.useState(false);
  React.useEffect(() => {
    if (task.type === 'video' && task.url) return observeNearby(card.current!, setNearby);
  }, [task.type, task.url]);
  const generating = task.status === 'generating';
  const progress = Math.max(0, Math.min(100, Math.round(task.progress ?? 0)));
  const stageLabel = STAGE_LABELS[String(task.stage || '')] || (generating ? '生成中' : '');
  return (
    <div
      ref={card}
      role="button"
      tabIndex={0}
      className={`${styles.card} ${active ? styles.cardActive : ''}`}
      aria-current={active ? true : undefined}
      onClick={() => onSelect(task)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onSelect(task); }}
      title={task.detail || task.prompt || ''}
    >
      {active && <CardSelection />}
      {badge && (
        <span className={styles.sceneBadge}>
          {badge}
        </span>
      )}
      <div className={styles.thumb}>
        {generating ? (
          <>
            <span className={styles.state}>
              <Spin size="small" />
              {progress}%
            </span>
            <span className={styles.stage}>{stageLabel}</span>
            <span className={styles.miniBar} aria-hidden="true">
              <i style={{ width: `${Math.max(4, progress)}%` }} />
            </span>
          </>
        ) : task.status === 'failed' ? (
          <span className={styles.stateError}><CloseCircleOutlined /></span>
        ) : task.url ? (
          task.type === 'image'
            ? <img src={task.url} alt="" loading="lazy" decoding="async" />
            : (
              <>
                {nearby && <video src={task.url} muted preload="metadata" />}
                <span className={styles.playBadge}><PlayCircleOutlined /></span>
              </>
            )
        ) : <span className={styles.state}>无预览</span>}
      </div>
      <div className={styles.meta}>
        <span className={`${styles.tag} ${task.type === 'video' ? styles.tagVideo : ''}`}>
          {task.type === 'image' ? '图' : '视'}
        </span>
        <span className={styles.time}>
          {new Date(task.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
        </span>
      </div>
    </div>
  );
});

/**
 * 预览区右侧任务列表：只负责展示并发任务卡并上报点击，
 * 不参与画面渲染，与 PreviewStage 完全隔离。
 * 账号选择统一在预览区顶部「账号」胶囊里（这里不再重复放选择器）。
 */
const PreviewTaskRail: React.FC<PreviewTaskRailProps> = ({
  tasks, activeId, runningCount = 0, onSelect, currentSceneId, sceneTitles,
}) => (
  <aside className={styles.rail} data-glass-skip="">
    <div className={styles.title}>
      任务{runningCount > 0 ? ` · ${runningCount} 进行中` : ''}
    </div>
    <GlassChoiceGroup label="预览任务" value={activeId} className={styles.list}>
      {tasks.length === 0 ? (
        <div className={styles.empty}>暂无任务</div>
      ) : tasks.map(task => {
        const badge = currentSceneId && task.sceneId && task.sceneId !== currentSceneId
          ? sceneTitles?.[task.sceneId] || '其他分镜' : undefined;
        return <TaskCard key={task.id} task={task} active={activeId === task.id} badge={badge} onSelect={onSelect} />;
      })}
    </GlassChoiceGroup>
  </aside>
);

export default React.memo(PreviewTaskRail);
