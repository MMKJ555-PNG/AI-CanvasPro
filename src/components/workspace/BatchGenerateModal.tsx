import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, InputNumber, Progress } from 'antd';
import { GlassControl, Switch } from '../common/LiquidGlass';
import { ThunderboltOutlined, VideoCameraOutlined, AppstoreAddOutlined, CheckCircleOutlined, CloseCircleOutlined } from '@ant-design/icons';
import type { GenerationQueueState } from '../../services/generationQueue';
import styles from './BatchGenerateModal.module.css';

export interface BatchGenerateModalProps {
  open: boolean;
  /** 本工作台分镜总数 */
  sceneCount: number;
  /** 其中已填写视频提示词、可以批量生成的分镜数 */
  readyCount: number;
  /** 这些分镜一共挂了多少张参考素材（用于提示上传耗时） */
  imageTotal: number;
  /** 是否有分镜没有提示词（点击开始时可提示） */
  skippedCount: number;
  /** 队列是否在跑 */
  running: boolean;
  /** 队列实时状态 */
  progress: GenerationQueueState | null;
  onClose: () => void;
  onStart: (perScene: number, concurrency: number, skipEmpty: boolean) => void;
  onStop: () => void;
}

/**
 * 批量生成弹窗：
 *  · 显示本工作台的分镜数量
 *  · 选择「每个分镜启动几个视频任务」
 *  · 选择同时并发几个（越多越吃机器，上传更易失败）
 *  · 一键对全部分镜派发任务
 */
const BatchGenerateModal = ({
  open,
  sceneCount,
  readyCount,
  imageTotal,
  skippedCount,
  running,
  progress,
  onClose,
  onStart,
  onStop,
}: BatchGenerateModalProps) => {
  const [perScene, setPerScene] = useState(1);
  const [concurrency, setConcurrency] = useState(2);
  const [skipEmpty, setSkipEmpty] = useState(true);
  const wasOpenRef = useRef(false);

  // 只在「重新打开弹窗」时回到默认值：批次结束、后台运行等状态变化都不重置输入
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setPerScene(1);
      setConcurrency(2);
      setSkipEmpty(true);
    }
    wasOpenRef.current = open;
  }, [open]);

  const targetScenes = skipEmpty ? readyCount : sceneCount;
  const totalTasks = Math.max(0, targetScenes * perScene);
  const done = progress?.done ?? 0;
  const percent = progress && progress.total > 0 ? Math.round((done / progress.total) * 100) : 0;
  const pendingStop = Boolean(progress?.stopped) && running;
  /** 批次已经结束（成功或失败都算），弹窗保持结果显示，不再跳回配置页 */
  const finished = Boolean(progress && progress.finished && progress.total > 0);
  const showProgress = running || finished;

  const estimate = useMemo(() => {
    if (totalTasks === 0) return '';
    // 单个任务大致 3~6 分钟（启动浏览器 + 上传 + 生成 + 轮询），按并发折算
    const waves = Math.ceil(totalTasks / Math.max(1, concurrency));
    const low = Math.max(1, Math.round((waves * 3.5) / 1));
    const high = Math.max(low, Math.round(waves * 6.5));
    return `按同时 ${concurrency} 个任务估算：约 ${low}~${high} 分钟`;
  }, [totalTasks, concurrency]);

  return (
    <Modal
      open={open}
      onCancel={() => { if (!running) onClose(); }}
      footer={null}
      centered
      width={520}
      closable={!running}
      maskClosable={!running}
      className={styles.batchModal}
      destroyOnHidden
    >
      <div className={styles.panel}>
        <div className={styles.head}>
          <span className={styles.headIcon}><ThunderboltOutlined /></span>
          <div className={styles.headText}>
            <div className={styles.title}>批量生成视频</div>
            <div className={styles.subtitle}>对本工作台的分镜一次性派发视频生成任务，任务在后台排队执行，期间可自由切换分镜</div>
          </div>
        </div>

        <div className={styles.statRow}>
          <div className={styles.statCard}>
            <span className={styles.statValue}>{sceneCount}</span>
            <span className={styles.statLabel}>分镜总数</span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statValue}>{readyCount}</span>
            <span className={styles.statLabel}>有视频提示词</span>
          </div>
          <div className={styles.statCard}>
            <span className={styles.statValue}>{imageTotal}</span>
            <span className={styles.statLabel}>参考素材张数</span>
          </div>
        </div>

        {!showProgress && (
          <div className={styles.form}>
            <div className={styles.field}>
              <div className={styles.fieldLabel}>
                <span>每个分镜启动任务数</span>
                <span className={styles.fieldHint}>每个分镜都会启动这么多个独立的视频任务</span>
              </div>
              <InputNumber
                min={1}
                max={10}
                value={perScene}
                onChange={(value) => setPerScene(Math.max(1, Math.min(10, Number(value) || 1)))}
                style={{ width: 120 }}
                addonAfter="个"
              />
            </div>

            <div className={styles.field}>
              <div className={styles.fieldLabel}>
                <span>同时进行任务数</span>
                <span className={styles.fieldHint}>每个任务会开一个后台浏览器，建议 2~3 个，太多会拖慢上传</span>
              </div>
              <InputNumber
                min={1}
                max={4}
                value={concurrency}
                onChange={(value) => setConcurrency(Math.max(1, Math.min(4, Number(value) || 1)))}
                style={{ width: 120 }}
                addonAfter="个"
              />
            </div>

            {skippedCount > 0 && (
              <div className={styles.field}>
                <div className={styles.fieldLabel}>
                  <span data-choice-caption="">跳过没有视频提示词的分镜</span>
                  <span className={styles.fieldHint}>共 {skippedCount} 个分镜未填写视频提示词</span>
                </div>
                <Switch aria-label="跳过空提示词" checked={skipEmpty} onChange={setSkipEmpty} size="small" />
              </div>
            )}

            <div className={styles.summary}>
              <VideoCameraOutlined className={styles.summaryIcon} />
              <div className={styles.summaryText}>
                <div className={styles.summaryMain}>
                  本次将启动 <b>{totalTasks}</b> 个视频任务
                  {targetScenes > 0 && perScene > 0 ? `（${targetScenes} 个分镜 × ${perScene}）` : ''}
                </div>
                {estimate && <div className={styles.summarySub}>{estimate}</div>}
                <div className={styles.summarySub}>
                  每个任务都会使用该分镜自己的视频提示词与参考素材（最多 20 张），与当前选中的分镜无关
                </div>
              </div>
            </div>
          </div>
        )}

        {showProgress && (
          <div className={styles.running}>
            <div className={styles.runningHead}>
              <span className={styles.runningTitle}>{finished ? '批量生成已结束' : '正在批量生成'}</span>
              <span className={styles.runningMeta}>
                {done} / {progress?.total ?? 0} · 成功 {progress?.succeeded ?? 0} · 失败 {progress?.failed ?? 0}
                {running && progress ? ` · 运行中 ${progress.running} · 排队 ${progress.waiting}` : ''}
              </span>
            </div>
            <Progress
              percent={percent}
              strokeColor={finished && (progress?.failed ?? 0) > 0 ? 'var(--progress-warning, #ff9f0a)' : 'var(--progress-ink)'}
              trailColor="var(--progress-track, rgba(255,255,255,0.12))"
            />
            {finished ? (
              <div className={styles.resultRow}>
                <span className={styles.resultOk}><CheckCircleOutlined /> 成功 {progress?.succeeded ?? 0}</span>
                <span className={styles.resultFail}><CloseCircleOutlined /> 失败 {progress?.failed ?? 0}</span>
                <span className={styles.runningHint}>
                  {(progress?.failed ?? 0) === 0
                    ? '全部任务已提交成功，可在各分镜的任务列表里查看进度'
                    : '失败的任务会在对应分镜留下失败任务卡，可单独重试'}
                </span>
              </div>
            ) : (
              <div className={styles.runningHint}>
                {pendingStop
                  ? '已停止排队：正在跑的任务会继续完成，排队中的已取消'
                  : '任务在后台逐个执行；切换分镜、编辑其他分镜都不会打断它'}
              </div>
            )}
          </div>
        )}

        <div className={styles.foot}>
          {running ? (
            <>
              <GlassControl type="button" className={styles.ghostBtn} onClick={onClose}>后台运行</GlassControl>
              <button type="button" className={styles.dangerBtn} onClick={onStop} disabled={pendingStop}>
                {pendingStop ? '已停止排队' : '停止排队'}
              </button>
            </>
          ) : finished ? (
            <>
              <GlassControl type="button" className={styles.ghostBtn} onClick={onClose}>关闭</GlassControl>
              <GlassControl primary
                type="button"
                className={styles.primaryBtn}
                onClick={() => onStart(perScene, concurrency, skipEmpty)}
                disabled={totalTasks === 0}
              >
                <AppstoreAddOutlined />
                <span>再跑一批</span>
              </GlassControl>
            </>
          ) : (
            <>
              <GlassControl type="button" className={styles.ghostBtn} onClick={onClose}>取消</GlassControl>
              <GlassControl primary
                type="button"
                className={styles.primaryBtn}
                onClick={() => onStart(perScene, concurrency, skipEmpty)}
                disabled={totalTasks === 0}
              >
                <AppstoreAddOutlined />
                <span>开始批量生成</span>
              </GlassControl>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
};

export default BatchGenerateModal;
