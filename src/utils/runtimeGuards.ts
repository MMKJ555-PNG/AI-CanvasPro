/**
 * 热开发运行时兜底
 * ------------------------------------------------------------------
 * 目的：改代码时出现的运行时异常不要演变成「整个界面白屏 / 窗口退出」。
 *  - 捕获 window 级 error 与 unhandledrejection，记录后继续运行；
 *  - 捕获 Vite HMR 的编译错误与整页重载事件，方便定位「改了代码没生效」；
 *  - 错误写入环形缓冲 window.__HOT_DEV_ERRORS__，控制台可直接查看。
 */

export interface CapturedHotDevError {
  time: string;
  kind: 'error' | 'rejection' | 'hmr' | 'reload';
  message: string;
  stack?: string;
}

const MAX_RECORDS = 50;
const records: CapturedHotDevError[] = [];
let installed = false;

function record(item: CapturedHotDevError) {
  records.push(item);
  if (records.length > MAX_RECORDS) records.shift();
}

function describe(reason: unknown): { message: string; stack?: string } {
  if (reason instanceof Error) {
    return { message: `${reason.name}: ${reason.message}`, stack: reason.stack };
  }
  if (typeof reason === 'string') return { message: reason };
  try {
    return { message: JSON.stringify(reason) };
  } catch {
    return { message: String(reason) };
  }
}

/** 安装全局兜底（幂等，HMR 反复执行也只装一次） */
export function installRuntimeGuards(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;

  (window as any).__HOT_DEV_ERRORS__ = records;

  window.addEventListener('error', (event) => {
    const errorEvent = event as ErrorEvent;
    // 资源加载失败（img/script）没有 error 对象，单独归类，避免噪音
    const detail = describe(errorEvent.error ?? errorEvent.message);
    record({ time: new Date().toISOString(), kind: 'error', ...detail });
    console.error('[hot-dev] 未捕获异常（已记录，界面继续运行）:', errorEvent.error ?? errorEvent.message);
  });

  window.addEventListener('unhandledrejection', (event) => {
    const detail = describe((event as PromiseRejectionEvent).reason);
    record({ time: new Date().toISOString(), kind: 'rejection', ...detail });
    console.error('[hot-dev] 未处理的 Promise 拒绝（已记录，界面继续运行）:', (event as PromiseRejectionEvent).reason);
  });

  const hot = (import.meta as any).hot;
  if (hot?.on) {
    hot.on('vite:error', (payload: any) => {
      const detail = describe(payload?.err ?? payload);
      record({ time: new Date().toISOString(), kind: 'hmr', ...detail });
      console.error('[hot-dev] HMR 编译错误（修好保存后自动恢复）:', payload?.err ?? payload);
    });
    hot.on('vite:beforeFullReload', () => {
      record({ time: new Date().toISOString(), kind: 'reload', message: 'Vite 整页重载' });
      console.warn('[hot-dev] Vite 触发整页重载：页面状态会重置，但进程不会退出');
    });
  }

  console.info('[hot-dev] 运行时兜底已启用：window.__HOT_DEV_ERRORS__ 可查看最近错误');
}
