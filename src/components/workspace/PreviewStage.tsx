import * as React from 'react';
import { Progress } from 'antd';
import {
  CheckOutlined,
  CloudUploadOutlined,
  DownloadOutlined,
  LoadingOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  RadarChartOutlined,
  ReloadOutlined,
  RocketOutlined,
  SendOutlined,
  VideoCameraOutlined,
} from '@ant-design/icons';
import styles from './PreviewStage.module.css';

export type PreviewStageKind = 'image' | 'video';
export type PreviewFlowStage = 'boot' | 'guest' | 'upload' | 'canvas' | 'submit' | 'polling' | 'done' | string;

export interface PreviewStageProps {
  kind: PreviewStageKind;
  src?: string;
  generating?: boolean;
  progress?: number;
  taskType?: 'image' | 'video';
  /** 当前阶段键：boot/guest/upload/canvas/submit/polling/done */
  stage?: PreviewFlowStage;
  /** 阶段文案（来自后端进度回调） */
  detail?: string;
  /** 是否上传了参考图/素材（决定是否显示「上传素材」这一步） */
  withImages?: boolean;
  /** 任务开始时间（ISO），用于显示实时用时 */
  startedAt?: string;
  /** 任务失败原因 */
  error?: string;
  onImageClick?: () => void;
  /** 视频加载失败时重试 */
  onRetry?: () => void;
}

interface FlowStep {
  key: 'upload' | 'submit' | 'polling' | 'done';
  label: string;
  hint: string;
  icon: React.ReactNode;
}

const buildSteps = (withImages: boolean, taskType: 'image' | 'video'): FlowStep[] => {
  if (taskType === 'image') {
    return [
      { key: 'submit', label: '提交任务', hint: '提示词已下发', icon: <SendOutlined /> },
      { key: 'polling', label: '模型绘制', hint: '逐帧生成画面', icon: <RadarChartOutlined /> },
      { key: 'done', label: '返回结果', hint: '回传并保存分镜', icon: <DownloadOutlined /> },
    ];
  }
  const steps: FlowStep[] = [];
  if (withImages) {
    steps.push({ key: 'upload', label: '上传素材', hint: '参考图直传豆包', icon: <CloudUploadOutlined /> });
  }
  steps.push({ key: 'submit', label: '提交任务给豆包', hint: '创建画布 · 下发提示词', icon: <RocketOutlined /> });
  steps.push({ key: 'polling', label: '豆包正在生成', hint: '逐帧合成视频', icon: <RadarChartOutlined /> });
  steps.push({ key: 'done', label: '生成成功返回', hint: '拉取无水印原片', icon: <DownloadOutlined /> });
  return steps;
};

const ACTIVE_BY_STAGE: Record<string, 'upload' | 'submit' | 'polling' | 'done'> = {
  boot: 'submit',
  guest: 'submit',
  upload: 'upload',
  canvas: 'submit',
  submit: 'polling',
  polling: 'polling',
  done: 'done',
};

const PHASE_TITLE: Record<string, string> = {
  boot: '正在准备生成环境',
  guest: '正在获取豆包游客身份',
  upload: '正在上传参考素材',
  canvas: '正在创建豆包画布',
  submit: '正在提交生成任务',
  polling: '豆包正在生成视频',
  done: '正在返回无水印原片',
};

const formatElapsed = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

/** 1 秒一跳的用时计时器：只在生成中运行 */
const useElapsed = (startedAt: string | undefined, running: boolean): number => {
  const start = React.useMemo(() => {
    if (!startedAt) return Date.now();
    const t = new Date(startedAt).getTime();
    return Number.isFinite(t) ? t : Date.now();
  }, [startedAt]);
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running, start]);
  return Math.max(0, now - start);
};

/** 阶段 → 建议进度（后端没给 progress 时的兜底动画） */
const derivedProgress = (stage: PreviewFlowStage | undefined, elapsedMs: number): number => {
  const base: Record<string, number> = {
    boot: 6, guest: 10, upload: 16, canvas: 20, submit: 24, polling: 28, done: 100,
  };
  const start = base[String(stage || '')] ?? 8;
  if (stage === 'done') return 100;
  const creep = Math.min(66, Math.floor(elapsedMs / 900));
  return Math.min(94, start + creep);
};

const GeneratingFlow: React.FC<{
  taskType: 'image' | 'video';
  stage?: PreviewFlowStage;
  detail?: string;
  progress?: number;
  withImages: boolean;
  startedAt?: string;
}> = ({ taskType, stage, detail, progress, withImages, startedAt }) => {
  const steps = React.useMemo(() => buildSteps(withImages, taskType), [withImages, taskType]);
  const elapsed = useElapsed(startedAt, true);
  const activeKey = ACTIVE_BY_STAGE[String(stage || '')] || (taskType === 'video' ? 'submit' : 'polling');
  const activeIndex = Math.max(0, steps.findIndex(step => step.key === activeKey));
  const percent = Math.max(
    1,
    Math.min(100, Math.round(typeof progress === 'number' && progress > 0 ? progress : derivedProgress(stage, elapsed))),
  );
  const phaseTitle = PHASE_TITLE[String(stage || '')]
    || (taskType === 'video' ? '豆包正在生成视频' : '图片生成中');
  const subtitle = (detail || '').trim() || (
    taskType === 'video'
      ? (withImages ? '参考素材已就绪，正在调用豆包生成视频' : '提示词已下发，正在调用豆包生成视频')
      : '提示词已下发，正在绘制画面'
  );
  const currentStep = steps[Math.min(activeIndex, steps.length - 1)];

  return (
    <div className={styles.flow}>
      <div className={styles.aurora} aria-hidden="true" />
      <div className={styles.flowGrid}>
        <div className={styles.orbWrap}>
          <span className={styles.orbHalo} aria-hidden="true" />
          <span className={styles.orbRing} aria-hidden="true" />
          <Progress
            type="circle"
            percent={percent}
            size={104}
            strokeWidth={7}
            strokeColor="var(--progress-ink)"
            trailColor="var(--progress-track, rgba(255,255,255,0.09))"
            className={styles.orbProgress}
            format={() => (
              <span className={styles.orbInner}>
                {taskType === 'video' ? <VideoCameraOutlined /> : <PictureOutlined />}
                <em>{percent}%</em>
              </span>
            )}
          />
        </div>

        <div className={styles.flowMain}>
          <div className={styles.flowHead}>
            <span className={styles.flowBadge}>
              <span className={styles.liveDot} />
              {taskType === 'video' ? '视频生成中' : '图片生成中'}
            </span>
            <span className={styles.flowTimer}>已用时 {formatElapsed(elapsed)}</span>
          </div>

          <h3 className={styles.flowTitle}>
            <span className={styles.flowTitleText}>{phaseTitle}</span>
            <span className={styles.flowDots} aria-hidden="true" />
          </h3>
          <p className={styles.flowDetail}>{subtitle}</p>

          <div className={styles.flowMeta}>
            <span className={styles.flowMetaItem}>
              <LoadingOutlined spin /> {currentStep?.label}
            </span>
            <span className={styles.flowMetaDivider} />
            <span className={styles.flowMetaItem}>可切换到其他分镜，任务会在后台继续</span>
          </div>
        </div>
      </div>

      <ol className={styles.stepList}>
        {steps.map((step, index) => {
          const state = index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'todo';
          return (
            <li key={step.key} className={`${styles.step} ${styles[`step_${state}`]}`}>
              <span className={styles.stepNode}>
                {state === 'done'
                  ? <CheckOutlined />
                  : state === 'active' ? <LoadingOutlined spin /> : step.icon}
              </span>
              <span className={styles.stepText}>
                <span className={styles.stepLabel}>{step.label}</span>
                <span className={styles.stepHint}>{state === 'done' ? '已完成' : state === 'active' ? step.hint : '等待中'}</span>
              </span>
              {index < steps.length - 1 && <span className={styles.stepLink} aria-hidden="true" />}
            </li>
          );
        })}
      </ol>
    </div>
  );
};

/**
 * 预览画布：显示当前任务返回的图像 / 视频，或生成中的分步流程动画。
 * 与右侧任务列表完全解耦。
 */
const PreviewStage: React.FC<PreviewStageProps> = ({
  kind,
  src,
  generating,
  progress,
  taskType,
  stage,
  detail,
  withImages,
  startedAt,
  error,
  onImageClick,
  onRetry,
}) => {
  const effectiveType: 'image' | 'video' = taskType || (kind === 'video' ? 'video' : 'image');
  const [reloadKey, setReloadKey] = React.useState(0);
  const [mediaError, setMediaError] = React.useState('');

  React.useEffect(() => {
    setMediaError('');
    setReloadKey(0);
  }, [src]);

  if (generating) {
    return (
      <div className={styles.stage}>
        <GeneratingFlow
          taskType={effectiveType}
          stage={stage}
          detail={detail}
          progress={progress}
          withImages={Boolean(withImages)}
          startedAt={startedAt}
        />
      </div>
    );
  }

  if (kind === 'image' && src) {
    return (
      <div className={styles.stage}>
        <div className={styles.viewer}>
          <img
            src={src}
            className={`${styles.media} ${styles.image} ${onImageClick ? styles.clickable : ''}`}
            alt="分镜画面"
            onClick={onImageClick}
            title={onImageClick ? '点击预览大图' : undefined}
          />
          <span className={styles.mediaTag}><PictureOutlined /> 分镜画面</span>
        </div>
      </div>
    );
  }

  if (kind === 'video' && src) {
    const failed = Boolean(mediaError);
    return (
      <div className={styles.stage}>
        <div className={styles.viewer}>
          <video
            key={`${src}-${reloadKey}`}
            src={src}
            className={`${styles.media} ${styles.video}`}
            controls
            playsInline
            preload="metadata"
            onError={() => {
              console.warn('[preview] 视频加载失败：', String(src).slice(0, 160));
              setMediaError('视频暂时无法解码播放，可重试或重新生成');
            }}
            onLoadedData={() => setMediaError('')}
          />
          {!failed && <span className={styles.mediaTag}><PlayCircleOutlined /> 成片预览</span>}
          {failed && (
            <div className={styles.mediaError}>
              <span className={styles.mediaErrorTitle}>{mediaError}</span>
              <div className={styles.mediaErrorActions}>
                <button
                  type="button"
                  className={styles.retryBtn}
                  onClick={() => {
                    setMediaError('');
                    setReloadKey(prev => prev + 1);
                    onRetry?.();
                  }}
                >
                  <ReloadOutlined /> 重新加载
                </button>
              </div>
              <span className={styles.mediaErrorHint}>视频已保存在本地缓存，重新生成或保存到文件夹后可永久保留</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className={styles.stage}>
        <div className={styles.empty}>
          <span className={`${styles.emptyIcon} ${styles.emptyIconError}`}><ReloadOutlined /></span>
          <span className={styles.emptyTitle}>本次生成没有拿到结果</span>
          <span className={styles.emptyDesc}>{error}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.stage}>
      <div className={styles.empty}>
        <span className={styles.emptyIcon}>
          {kind === 'image' ? <PictureOutlined /> : <PlayCircleOutlined />}
        </span>
        <span className={styles.emptyTitle}>{kind === 'image' ? '还没有分镜画面' : '还没有视频成片'}</span>
        <span className={styles.emptyDesc}>
          {kind === 'image' ? '输入提示词后点「生成图片」，结果会显示在这里' : '输入提示词后点「生成视频」，进度与成片会显示在这里'}
        </span>
      </div>
    </div>
  );
};

export default React.memo(PreviewStage);
