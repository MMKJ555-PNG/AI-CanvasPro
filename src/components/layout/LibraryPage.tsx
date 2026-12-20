import type { ReactNode } from 'react';
import { ApiOutlined, FileTextOutlined, FormatPainterOutlined, PlusOutlined, UserOutlined, VideoCameraOutlined } from '@ant-design/icons';
import { Button, GlassPane } from '../common/LiquidGlass';
import finish from './CardFinish.module.css';
import styles from './LibraryPage.module.css';

interface PageProps {
  title: string;
  count?: number;
  description?: string;
  summary: ReactNode;
  actions: ReactNode;
  children: ReactNode;
}

// Shared layout of the existing library, project and settings screens.
export function LibraryPage({ title, count, description, summary, actions, children }: PageProps) {
  return (
    <div className={styles.page}>
      <header className={styles.heading}>
        <div>
          <div className={styles.title}>
            <h1>{title}</h1>
            {count !== undefined && <span>{count}</span>}
          </div>
          <p>{description ?? summary}</p>
        </div>
        <div className={styles.actions}>
          {description && <span className={styles.summary}>{summary}</span>}
          {actions}
        </div>
      </header>
      {children}
    </div>
  );
}

const emptyKinds = {
  project: [VideoCameraOutlined, finish.blue],
  prompt: [FileTextOutlined, finish.mint],
  character: [UserOutlined, finish.rose],
  style: [FormatPainterOutlined, finish.violet],
  api: [ApiOutlined, finish.blue],
} as const;

interface EmptyPanelProps {
  kind: keyof typeof emptyKinds;
  description: string;
  action: string;
  onCreate: () => void;
}

export function EmptyPanel({ kind, description, action, onCreate }: EmptyPanelProps) {
  const [Icon, color] = emptyKinds[kind];
  return (
    <div className={`${styles.empty} ${color}`}>
      <div className={styles.emptyCard}>
        <span className={finish.wash} aria-hidden="true" />
        <GlassPane />
        <span className={finish.tile} aria-hidden="true"><Icon /></span>
        <strong>{description}</strong>
        <Button type="primary" icon={<PlusOutlined />} onClick={onCreate}>{action}</Button>
      </div>
    </div>
  );
}
