/**
 * 批量生成队列
 *
 * 为什么需要它：批量生成会同时排几十个「一个分镜 × 一次视频任务」的作业，
 * 每个作业都要启动一个后台浏览器（约 100MB+）。全部并发会把机器拖死，
 * 上传也更容易失败。这里用一个带并发上限的队列串起来：
 *   · 同时在跑的作业不超过 limit 个，其余排队
 *   · 单个作业异常只记失败，不中断整批
 *   · 支持「停止排队」：正在跑的跑完，排队的丢弃
 * 作业本身不读 UI 状态，由调用方把「分镜快照」闭包进 run()，
 * 因此用户随便切分镜都不会影响队列里的任务。
 */

export interface GenerationQueueState {
  /** 总作业数 */
  total: number;
  /** 已完成（成功 + 失败） */
  done: number;
  /** 成功数 */
  succeeded: number;
  /** 失败数 */
  failed: number;
  /** 正在运行 */
  running: number;
  /** 排队中 */
  waiting: number;
  /** 是否已请求停止排队 */
  stopped: boolean;
  /** 是否全部结束 */
  finished: boolean;
}

export interface GenerationJob {
  id: string;
  /** 展示用的说明，例如「分镜 3 · 第 1 个任务」 */
  label?: string;
  /** 返回 false 视为失败（用于统计），抛错同样记为失败 */
  run: () => Promise<boolean>;
}

export interface GenerationQueueOptions {
  limit: number;
  onUpdate?: (state: GenerationQueueState) => void;
  onFinish?: (state: GenerationQueueState) => void;
}

export class GenerationQueue {
  private readonly limit: number;
  private readonly onUpdate?: (state: GenerationQueueState) => void;
  private readonly onFinish?: (state: GenerationQueueState) => void;
  private readonly waiting: GenerationJob[] = [];
  private running = 0;
  private succeeded = 0;
  private failed = 0;
  private total = 0;
  private stopped = false;
  private finished = false;

  constructor(options: GenerationQueueOptions) {
    this.limit = Math.max(1, Math.min(8, Math.round(options.limit) || 1));
    this.onUpdate = options.onUpdate;
    this.onFinish = options.onFinish;
  }

  /** 加入一个作业并尝试启动 */
  push(job: GenerationJob): void {
    if (this.finished) return;
    this.waiting.push(job);
    this.total += 1;
    this.emit();
    this.pump();
  }

  /** 停止排队：正在跑的不打断，排队的直接丢弃 */
  stop(): void {
    if (this.finished) return;
    this.stopped = true;
    this.waiting.length = 0;
    this.emit();
    this.checkFinished();
  }

  snapshot(): GenerationQueueState {
    return {
      total: this.total,
      done: this.succeeded + this.failed,
      succeeded: this.succeeded,
      failed: this.failed,
      running: this.running,
      waiting: this.waiting.length,
      stopped: this.stopped,
      finished: this.finished,
    };
  }

  private emit(): void {
    try {
      this.onUpdate?.(this.snapshot());
    } catch {
      /* 监听器异常不影响队列 */
    }
  }

  private pump(): void {
    while (!this.stopped && this.running < this.limit && this.waiting.length > 0) {
      const job = this.waiting.shift();
      if (!job) break;
      this.running += 1;
      this.emit();
      void this.runJob(job);
    }
    this.checkFinished();
  }

  private async runJob(job: GenerationJob): Promise<void> {
    let ok = false;
    try {
      ok = await job.run();
    } catch (error) {
      console.warn(`[批量生成] 作业 ${job.label || job.id} 失败：`, error);
      ok = false;
    }
    if (ok) this.succeeded += 1;
    else this.failed += 1;
    this.running -= 1;
    this.emit();
    this.pump();
    this.checkFinished();
  }

  private checkFinished(): void {
    if (this.finished) return;
    if (this.running > 0 || this.waiting.length > 0) return;
    this.finished = true;
    this.emit();
    try {
      this.onFinish?.(this.snapshot());
    } catch {
      /* ignore */
    }
  }
}
