import { useEffect, useState, type ReactNode } from 'react';
import { Popconfirm } from 'antd';
import { CopyOutlined, DeleteOutlined, EditOutlined, EyeOutlined, FormatPainterOutlined, UserOutlined } from '@ant-design/icons';
import { createThumbnail } from '../../utils/imageUtils';
import { GlassPane } from '../common/LiquidGlass';
import finish from './CardFinish.module.css';
import styles from './LibraryCard.module.css';

const names = { project: '项目', prompt: '模板', character: '角色', style: '风格' };

interface LibraryCardProps {
  kind: keyof typeof names;
  name: string;
  className: string;
  openLabel?: string;
  children: ReactNode;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void | Promise<void>;
  onCopy?: () => void;
}

// Sibling buttons keep keyboard activation and confirmation clicks out of the open action.
export function LibraryCard({ kind, name, className, openLabel, children, onOpen, onEdit, onDelete, onCopy }: LibraryCardProps) {
  const item = names[kind];
  const action = openLabel ?? (kind === 'project' ? '打开工作台' : `预览${item}`);
  return (
    <article className={`${styles.card} ${className}`} data-kind={kind}>
      <button className={styles.open} type="button" onClick={onOpen}
        aria-label={`${action} ${name}`}>
        {children}
      </button>
      <div className={styles.tools} data-glass-skip="">
        <button type="button" title={`编辑${item}`} aria-label={`编辑${item}`} onClick={onEdit}>
          <EditOutlined />
        </button>
        <Popconfirm title={kind === 'prompt' ? '确定要删除该提示词模板吗？' : `确定删除此${item}？`}
          onConfirm={onDelete} okText="确定" cancelText="取消">
          <button type="button" title={`删除${item}`} aria-label={`删除${item}`} className={styles.remove}>
            <DeleteOutlined />
          </button>
        </Popconfirm>
      </div>
      {onCopy && (
        <button className={styles.copy} data-glass-skip="" type="button" onClick={onCopy} title="复制正向提示词" aria-label="复制正向提示词">
          <CopyOutlined /> 复制
        </button>
      )}
    </article>
  );
}

interface ReferenceCardProps {
  kind: 'character' | 'style';
  name: string;
  image: string;
  onPreview: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export function ReferenceCard({ kind, name, image, onPreview, onEdit, onDelete }: ReferenceCardProps) {
  const [thumb, setThumb] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    setThumb('');
    setFailed(false);
    if (image) void createThumbnail(image, 360, .8).then(src => {
      if (active) setThumb(src);
    });
    return () => { active = false; };
  }, [image]);
  const hasImage = image && !failed;
  const character = kind === 'character';
  return (
    <LibraryCard kind={kind} name={name} className={`${styles.reference} ${character ? finish.rose : finish.violet}`}
      openLabel={hasImage ? undefined : `编辑${names[kind]}`}
      onOpen={hasImage ? onPreview : onEdit} onEdit={onEdit} onDelete={onDelete}>
      {thumb && hasImage ? (
        <img className={styles.art} src={thumb} alt="" loading="lazy" decoding="async" draggable={false}
          onError={() => setFailed(true)} />
      ) : (
        <span className={styles.placeholder} aria-hidden="true">
          <span className={finish.wash} />
          <span className={finish.tile}>{character ? <UserOutlined /> : <FormatPainterOutlined />}</span>
        </span>
      )}
      <span className={styles.caption}>
        <GlassPane frosted />
        <span className={finish.captionText} title={name}>{name}</span>
        {hasImage ? <EyeOutlined /> : <EditOutlined />}
      </span>
    </LibraryCard>
  );
}
