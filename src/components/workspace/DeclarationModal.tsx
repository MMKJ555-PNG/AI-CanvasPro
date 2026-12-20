import * as React from 'react';
import { useEffect, useState } from 'react';
import { Input, Modal } from 'antd';
import { Button } from '../common/LiquidGlass';
import { SafetyCertificateOutlined, UndoOutlined } from '@ant-design/icons';
import styles from './DeclarationModal.module.css';

const { TextArea } = Input;

interface DeclarationModalProps {
  open: boolean;
  /** 打开时输入框的初始内容（当前生效的声明） */
  value: string;
  /** 默认声明内容，用于「恢复默认」 */
  defaultText: string;
  /** 当前是否为自定义内容 */
  isCustom: boolean;
  /** 目标分镜，例如「分镜 2」 */
  sceneLabel?: string;
  onCancel: () => void;
  /** 确定：返回编辑后的完整声明内容（已去除首尾空白） */
  onSubmit: (text: string) => void;
}

/**
 * 自定义声明内容弹窗：只有一个输入框，输入内容即「添加声明」注入的内容。
 * 右键「添加声明」按钮打开。
 */
const DeclarationModal: React.FC<DeclarationModalProps> = ({
  open, value, defaultText, isCustom, sceneLabel, onCancel, onSubmit,
}) => {
  const [text, setText] = useState(value);

  useEffect(() => {
    if (open) setText(value);
  }, [open, value]);

  const trimmed = text.trim();
  const isDefaultText = trimmed === defaultText.trim();
  const charCount = Array.from(text).length;

  return (
    <Modal
      title={null}
      open={open}
      onCancel={onCancel}
      footer={null}
      width={760}
      centered
      destroyOnHidden
      className={styles.modal}
    >
      <div className={styles.head}>
        <span className={styles.headIcon}><SafetyCertificateOutlined /></span>
        <div className={styles.headText}>
          <div className={styles.headTitle}>自定义声明内容</div>
          <div className={styles.headSub}>
            输入框内的内容会一字不改地置顶插入{sceneLabel ? `「${sceneLabel}」` : '当前分镜'}提示词，末尾自动补一个回车与空行
          </div>
        </div>
        <span className={`${styles.modeTag} ${isCustom ? styles.modeTagCustom : ''}`}>
          {isCustom ? '当前：自定义' : '当前：默认'}
        </span>
      </div>

      <div className={styles.body}>
        <TextArea
          value={text}
          onChange={e => setText(e.target.value)}
          autoSize={{ minRows: 12, maxRows: 18 }}
          placeholder="输入要置顶插入的声明内容，例如：声明：……"
          className={styles.textarea}
        />
        <div className={styles.metaRow}>
          <span className={styles.count}>{charCount} 字</span>
          <span className={styles.tip}>插入后会自动记住这里的内容，左键点击「添加声明」直接使用；想换内容随时右键修改</span>
        </div>
      </div>

      <div className={styles.foot}>
        <Button
          size="small"
          className={styles.ghostBtn}
          icon={<UndoOutlined />}
          onClick={() => setText(defaultText)}
          disabled={isDefaultText}
        >恢复默认</Button>
        <span className={styles.spacer} />
        <Button size="small" className={styles.ghostBtn} onClick={onCancel}>取消</Button>
        <Button
          size="small"
          type="primary"
          className={styles.primaryBtn}
          disabled={!trimmed}
          onClick={() => onSubmit(trimmed)}
        >插入到当前分镜</Button>
      </div>
    </Modal>
  );
};

export default DeclarationModal;
