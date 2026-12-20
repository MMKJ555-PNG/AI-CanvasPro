import * as React from 'react';
import { createPortal } from 'react-dom';

interface Props {
  children: React.ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string;
  count: number;
}

/**
 * 顶层错误边界：任何页面渲染异常都只降级成一张错误卡片，
 * 不会让 React 卸载整棵树导致白屏（用户视角的「闪退」）。
 * 热更新到来时自动清除错误并重试渲染，改完代码保存即可恢复。
 */
export default class AppErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null, componentStack: '', count: 0 };

  private hmrHandler?: () => void;

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    this.setState((prev) => ({
      componentStack: info.componentStack || '',
      count: prev.count + 1,
    }));
    console.error('[AppErrorBoundary] 渲染异常已拦截，窗口未退出：', error, info.componentStack);
  }

  componentDidMount() {
    const hot = (import.meta as any).hot;
    if (hot?.on) {
      this.hmrHandler = () => {
        if (this.state.error) {
          console.info('[AppErrorBoundary] 检测到热更新，清除错误并重试渲染');
          this.reset();
        }
      };
      hot.on('vite:afterUpdate', this.hmrHandler);
    }
  }

  componentWillUnmount() {
    const hot = (import.meta as any).hot;
    if (hot?.off && this.hmrHandler) hot.off('vite:afterUpdate', this.hmrHandler);
  }

  private reset = () => this.setState({ error: null, componentStack: '' });

  private reload = () => {
    window.location.reload();
  };

  private copyDetail = async () => {
    const { error, componentStack } = this.state;
    const text = [
      `错误: ${error?.name ?? 'Error'}: ${error?.message ?? ''}`,
      error?.stack ?? '',
      componentStack ? `组件栈:${componentStack}` : '',
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      console.info('[AppErrorBoundary] 错误详情已复制到剪贴板');
    } catch {
      console.warn('[AppErrorBoundary] 复制失败，请从控制台查看完整错误');
    }
  };

  render() {
    const { error, componentStack, count } = this.state;
    if (!error) return this.props.children;

    // 挂到 body：避免被 #root 的 transform: scale（界面缩放）影响定位
    return createPortal(
      <div style={styles.mask}>
        <div style={styles.card}>
          <div style={styles.badge}>界面未退出 · 已拦截渲染异常</div>
          <h2 style={styles.title}>这个模块加载时出错了</h2>
          <p style={styles.hint}>
            应用仍在运行，没有闪退。修好代码保存后会自动重试渲染，也可以点下面的按钮立即恢复。
          </p>
          <div style={styles.message}>{error.name}: {error.message}</div>
          <details style={styles.details}>
            <summary style={styles.summary}>查看调用栈（累计 {count} 次）</summary>
            <pre style={styles.pre}>{error.stack || '(无 stack)'}</pre>
            {componentStack ? <pre style={styles.pre}>{componentStack}</pre> : null}
          </details>
          <div style={styles.actions}>
            <button type="button" style={styles.primary} onClick={this.reset}>重试渲染</button>
            <button type="button" style={styles.secondary} onClick={this.reload}>重新加载界面</button>
            <button type="button" style={styles.secondary} onClick={this.copyDetail}>复制错误</button>
          </div>
        </div>
      </div>,
      document.body,
    );
  }
}

const styles: Record<string, React.CSSProperties> = {
  mask: {
    position: 'fixed',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    background: 'var(--bg-base, rgba(10, 10, 12, 0.92))',
    color: 'var(--fg, #f5f5f7)',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
    zIndex: 99999,
    overflow: 'auto',
  },
  card: {
    width: 'min(720px, 100%)',
    borderRadius: 16,
    padding: '24px 26px',
    background: 'var(--bg-elevated, rgba(255, 255, 255, 0.06))',
    border: '1px solid var(--line, rgba(255, 255, 255, 0.14))',
    boxShadow: '0 16px 48px rgba(0, 0, 0, 0.5)',
    backdropFilter: 'blur(18px)',
  },
  badge: {
    display: 'inline-block',
    padding: '4px 10px',
    borderRadius: 999,
    fontSize: 12,
    color: 'var(--success, #30d158)',
    background: 'var(--success-tint, rgba(48, 209, 88, 0.14))',
    border: '1px solid var(--success-line, rgba(48, 209, 88, 0.35))',
  },
  title: { margin: '14px 0 6px', fontSize: 20, fontWeight: 600 },
  hint: { margin: '0 0 14px', fontSize: 13, lineHeight: 1.7, color: 'var(--fg-secondary, rgba(235, 235, 245, 0.62))' },
  message: {
    padding: '10px 12px',
    borderRadius: 10,
    fontSize: 13,
    color: 'var(--danger, #ff453a)',
    background: 'var(--danger-tint, rgba(255, 69, 58, 0.12))',
    border: '1px solid var(--danger-line, rgba(255, 69, 58, 0.3))',
    wordBreak: 'break-all',
  },
  details: { marginTop: 12 },
  summary: { cursor: 'pointer', fontSize: 12, color: 'var(--fg-secondary, rgba(235, 235, 245, 0.62))' },
  pre: {
    margin: '8px 0 0',
    padding: 12,
    maxHeight: 240,
    overflow: 'auto',
    borderRadius: 10,
    fontSize: 11,
    lineHeight: 1.6,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    background: 'var(--surface-inset, rgba(0, 0, 0, 0.35))',
    color: 'var(--fg-secondary, rgba(235, 235, 245, 0.78))',
  },
  actions: { display: 'flex', gap: 10, marginTop: 18, flexWrap: 'wrap' },
  primary: {
    padding: '8px 16px',
    borderRadius: 10,
    border: '1px solid var(--action-line, #ffffff38)',
    background: 'var(--action, rgba(7, 8, 12, 0.8))',
    color: 'var(--action-ink, white)',
    boxShadow: 'var(--action-shadow)',
    backdropFilter: 'var(--blur-regular)',
    fontSize: 13,
    cursor: 'pointer',
  },
  secondary: {
    padding: '8px 16px',
    borderRadius: 10,
    border: '1px solid var(--line-strong, rgba(255, 255, 255, 0.18))',
    background: 'var(--bg-elevated, rgba(255, 255, 255, 0.06))',
    color: 'var(--fg, #f5f5f7)',
    fontSize: 13,
    cursor: 'pointer',
  },
};
