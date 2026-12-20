import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent as ReactDragEvent } from 'react';
import { Spin } from 'antd';
import { GlassControl } from '../common/LiquidGlass';
import {
  CheckOutlined,
  CloseOutlined,
  DeleteOutlined,
  PictureOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { appMessage as message } from '../../utils/antdApp';
import {
  addMaterialsFromFiles,
  clearMaterials,
  deleteMaterial,
  listMaterials,
  type MaterialImage,
} from '../../services/materialLibrary';
import styles from './MaterialLibraryPanel.module.css';

export interface MaterialLibraryPanelProps {
  /** 当前是否选中了分镜（没选分镜时不能应用） */
  sceneReady: boolean;
  /** 当前分镜提示词上方已有的素材数量 */
  appliedCount: number;
  /** 按序号把素材图像应用到当前分镜；返回 false 表示保存失败 */
  onApply: (images: string[], options: { replace: boolean }) => Promise<boolean>;
  /** 关闭弹窗 */
  onClose: () => void;
}

/**
 * 素材库弹窗内容（由工作台输入框左上角的上传按钮以 Popover 向上弹出）
 *
 * · 上传的图像只保存在本机软件内，作为参考素材，不联网、不外传
 * · 点击素材卡片 → 依次标记 1、2、3……，序号即「生成顺序」
 * · 应用后按序号从左往右写入提示词上方的素材区
 */
const MaterialLibraryPanel = ({ sceneReady, appliedCount, onApply, onClose }: MaterialLibraryPanelProps) => {
  const [items, setItems] = useState<MaterialImage[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [applying, setApplying] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  /** 清空素材库的二次确认（不用弹出层，避免与 Popover 互相抢点击） */
  const [clearArmed, setClearArmed] = useState(false);
  /** 应用方式：true = 用本次顺序替换当前分镜素材，false = 追加 */
  const [replaceMode, setReplaceMode] = useState(false);
  /** 已选素材ID，数组下标 + 1 就是卡片上的序号 */
  const [order, setOrder] = useState<string[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await listMaterials();
        if (!cancelled) setItems(list);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const itemMap = useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
  const selectedOrder = useMemo(() => new Map(order.map((id, i) => [id, i])), [order]);

  /** 点击卡片：未选 → 排到队尾；已选 → 取消（后面序号自动前移） */
  const toggleSelect = useCallback((id: string) => {
    setOrder(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  }, []);

  const handleFiles = useCallback(async (fileList: File[]) => {
    const files = fileList.filter(file => file.type.startsWith('image/'));
    if (files.length === 0) {
      message.warning('请选择图像文件');
      return;
    }
    setUploading(true);
    try {
      const result = await addMaterialsFromFiles(files);
      if (result.items.length > 0) {
        setItems(prev => [...prev, ...result.items].sort((a, b) => a.createdAt - b.createdAt));
        // 新上传的素材按选择顺序自动排到队尾，直接得到后续序号
        setOrder(prev => {
          const next = [...prev];
          result.items.forEach(item => { if (!next.includes(item.id)) next.push(item.id); });
          return next;
        });
      }
      if (result.failed.length > 0) {
        const detail = result.failed.slice(0, 3).map(f => `${f.name}（${f.reason}）`).join('、');
        message.warning(`已存入 ${result.items.length} 张，${result.failed.length} 张失败：${detail}`);
      } else if (result.items.length > 0) {
        message.success(`已存入素材库并排好序号：共 ${result.items.length} 张`);
      }
    } finally {
      setUploading(false);
    }
  }, []);

  const handlePickFiles = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleDeleteMaterial = useCallback(async (item: MaterialImage) => {
    await deleteMaterial(item.id);
    setItems(prev => prev.filter(entry => entry.id !== item.id));
    setOrder(prev => prev.filter(id => id !== item.id));
    message.success(`已从素材库删除「${item.name}」`);
  }, []);

  const handleClearLibrary = useCallback(async () => {
    // 第一次点击只是「上膛」，4 秒内再点一次才真正清空
    if (!clearArmed) {
      setClearArmed(true);
      if (clearTimerRef.current) clearTimeout(clearTimerRef.current);
      clearTimerRef.current = setTimeout(() => setClearArmed(false), 4000);
      return;
    }
    if (clearTimerRef.current) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    setClearArmed(false);
    await clearMaterials();
    setItems([]);
    setOrder([]);
    message.success('素材库已清空');
  }, [clearArmed]);

  const handleApply = useCallback(async () => {
    if (!sceneReady) {
      message.warning('请先选择一个分镜');
      return;
    }
    const images = order
      .map(id => itemMap.get(id))
      .filter((item): item is MaterialImage => Boolean(item))
      .map(item => item.dataUrl);
    if (images.length === 0) return;
    setApplying(true);
    try {
      const ok = await onApply(images, { replace: replaceMode });
      if (ok) {
        setOrder([]);
        onClose();
      }
    } finally {
      setApplying(false);
    }
  }, [sceneReady, order, itemMap, onApply, onClose, replaceMode]);

  const handleDrop = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragActive(false);
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length > 0) void handleFiles(files);
  }, [handleFiles]);

  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        <span className={styles.headIcon}><PictureOutlined /></span>
        <div className={styles.headText}>
          <div className={styles.title}>素材库</div>
          <div className={styles.subtitle}>
            图像只保存在本机软件内，仅作本分镜的参考素材，不联网、不外传。
          </div>
          <div className={styles.subtitle}>
            点选卡片依次标注 <b className={styles.nowrap}>1、2、3…</b>（序号即生成顺序），应用后按序号从左往右排列。
          </div>
        </div>
        <button type="button" className={styles.closeBtn} onClick={onClose} title="关闭素材库">
          <CloseOutlined />
        </button>
      </div>

      <div className={styles.queueBlock}>
        <div className={styles.sectionHead}>
          <span className={styles.sectionTitle}>生成顺序</span>
          <span className={styles.sectionHint}>
            {order.length > 0 ? `共 ${order.length} 张，从左往右 1 → ${order.length}` : '还没有选素材，点下面的卡片开始编号'}
          </span>
        </div>
        <div className={styles.queueRow}>
          {order.length === 0 ? (
            <div className={styles.queueEmpty}>点选下方素材卡片，第一张是 1，第二张是 2，以此类推</div>
          ) : (
            order.map((id, index) => {
              const item = itemMap.get(id);
              if (!item) return null;
              return (
                <button
                  key={`order-${id}`}
                  type="button"
                  className={styles.queueCard}
                  onClick={() => toggleSelect(id)}
                  title={`第 ${index + 1} 位（点击取消，后面自动前移）`}
                >
                  <img src={item.thumb || item.dataUrl} alt="" />
                  <span className={styles.orderBadge}>{index + 1}</span>
                  <span className={styles.queueRemove}><CloseOutlined /></span>
                </button>
              );
            })
          )}
        </div>
      </div>

      <div>
        <div className={styles.sectionHead}>
          <span className={styles.sectionTitle}>全部素材</span>
          <span className={styles.sectionHint}>
            {loading ? '读取中…' : `共 ${items.length} 张 · 点击卡片编号，鼠标悬停可删除`}
          </span>
          {items.length > 0 && (
            <button
              type="button"
              className={`${styles.linkBtn} ${clearArmed ? styles.linkBtnDanger : ''}`}
              onClick={() => { void handleClearLibrary(); }}
              title={clearArmed ? '再点一次即清空素材库' : '清空素材库（连点两次确认）'}
            >
              {clearArmed ? '再点一次清空' : '清空素材库'}
            </button>
          )}
        </div>
        <div
          className={`${styles.gridScroll} ${dragActive ? styles.gridDragActive : ''}`}
          onDragOver={(event) => { event.preventDefault(); if (!dragActive) setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
        >
          {loading ? (
            <div className={styles.loading}><Spin size="small" /></div>
          ) : (
            <div className={styles.grid}>
              <button
                type="button"
                className={styles.uploadTile}
                onClick={handlePickFiles}
                disabled={uploading}
                title="上传图像到素材库（可多选，也可以把图片拖进来）"
              >
                {uploading ? <Spin size="small" /> : <PlusOutlined className={styles.uploadIcon} />}
                <span>{uploading ? '处理中…' : '上传图像'}</span>
              </button>
              {items.map(item => {
                const orderIndex = selectedOrder.get(item.id) ?? -1;
                const selected = orderIndex >= 0;
                return (
                  <div
                    key={item.id}
                    className={`${styles.card} ${selected ? styles.cardSelected : ''}`}
                    onClick={() => toggleSelect(item.id)}
                    title={`${item.name}｜${item.width}×${item.height}｜${selected ? `第 ${orderIndex + 1} 位（点击取消）` : '点击加入顺序'}`}
                  >
                    <img src={item.thumb || item.dataUrl} alt={item.name} loading="lazy" />
                    {selected && <span className={styles.orderBadge}>{orderIndex + 1}</span>}
                    <button
                      type="button"
                      className={styles.cardDelete}
                      onClick={(event) => { event.stopPropagation(); void handleDeleteMaterial(item); }}
                      title="从素材库删除"
                    >
                      <DeleteOutlined />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <div className={styles.foot}>
        <div className={styles.footInfo}>
          {sceneReady
            ? `已选 ${order.length} 张${appliedCount > 0 ? `，当前分镜已有 ${appliedCount} 张素材` : ''}`
            : '请先选择一个分镜，再应用素材'}
        </div>
        <div className={styles.footActions}>
          <GlassControl
            type="button"
            className={`${styles.toggleBtn} ${replaceMode ? styles.toggleBtnActive : ''}`}
            onClick={() => setReplaceMode(prev => !prev)}
            title={replaceMode
              ? '当前：用本次顺序替换分镜里的全部素材（再点切换为追加）'
              : '当前：追加到分镜已有素材之后（点一下改为替换）'}
            aria-pressed={replaceMode}
          >
            {replaceMode ? '替换' : '追加'}
          </GlassControl>
          <GlassControl
            type="button"
            className={styles.ghostBtn}
            onClick={() => setOrder([])}
            disabled={order.length === 0}
          >
            清空序号
          </GlassControl>
          <GlassControl primary
            type="button"
            className={styles.primaryBtn}
            onClick={() => { void handleApply(); }}
            disabled={order.length === 0 || applying || !sceneReady}
          >
            {applying ? <Spin size="small" /> : <CheckOutlined />}
            <span>按顺序应用到分镜</span>
          </GlassControl>
        </div>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={(event) => {
          const files = Array.from(event.target.files || []);
          event.target.value = '';
          if (files.length > 0) void handleFiles(files);
        }}
      />
    </div>
  );
};

export default MaterialLibraryPanel;
