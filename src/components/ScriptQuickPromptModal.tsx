import * as React from 'react';
import { useEffect, useState } from 'react';
import { Input, Modal } from 'antd';
import { Button } from './common/LiquidGlass';
import { ThunderboltOutlined, UndoOutlined } from '@ant-design/icons';
import styles from './ScriptQuickPromptModal.module.css';

const { TextArea } = Input;

interface ScriptQuickPromptModalProps {
  open: boolean;
  /** 打开时的当前内容 */
  value: string;
  /** 内置默认内容（用于「恢复默认」与状态标识） */
  defaultText: string;
  /** 当前是否为自定义内容 */
  isCustom: boolean;
  onCancel: () => void;
  /** 保存：返回编辑后的内容 */
  onSubmit: (text: string) => void;
}

/**
 * 创作脚本弹窗「快速提示词」编辑弹窗。
 * 右键输入框上方的快速提示词按钮打开，编辑内容并持久化保存。
 */
const ScriptQuickPromptModal: React.FC<ScriptQuickPromptModalProps> = ({
  open, value, defaultText, isCustom, onCancel, onSubmit,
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
      width={720}
      centered
      destroyOnHidden
      className={styles.modal}
    >
      <div className={styles.head}>
        <span className={styles.headIcon}><ThunderboltOutlined /></span>
        <div className={styles.headText}>
          <div className={styles.headTitle}>自定义快速提示词</div>
          <div className={styles.headSub}>
            这里的内容会在左键点击「快速提示词」时直接写入下方输入框，并自动记忆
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
          autoSize={{ minRows: 10, maxRows: 16 }}
          placeholder="输入你的快速提示词，例如：请按模板生成完整分镜脚本，覆盖全部剧情……"
          className={styles.textarea}
        />
        <div className={styles.metaRow}>
          <span className={styles.count}>{charCount} 字</span>
          <span className={styles.tip}>
            {isDefaultText ? '当前为内置默认内容，可直接修改；保存后长期生效' : '已修改，保存后长期生效'}
          </span>
        </div>
      </div>

      <div className={styles.foot}>
        <Button
          size="small"
          className={styles.ghostBtn}
          icon={<UndoOutlined />}
          onClick={() => setText(defaultText)}
          disabled={isDefaultText && !text.trim()}
        >恢复默认</Button>
        <span className={styles.spacer} />
        <Button size="small" className={styles.ghostBtn} onClick={onCancel}>取消</Button>
        <Button
          size="small"
          type="primary"
          className={styles.primaryBtn}
          onClick={() => onSubmit(text)}
          disabled={!trimmed}
        >保存</Button>
      </div>
    </Modal>
  );
};

export default ScriptQuickPromptModal;
