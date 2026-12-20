import * as React from 'react';
import { useEffect, useState, useCallback, memo } from 'react';
import { Modal, Input, Upload } from 'antd';
import { Button, ThinkingIndicator } from '../components/common/LiquidGlass';
import { appMessage as message } from '../utils/antdApp';
import { PlusOutlined, EditOutlined, UploadOutlined, EyeOutlined, SoundOutlined } from '@ant-design/icons';
import { useRecoilState } from 'recoil';
import { v4 as uuidv4 } from 'uuid';
import { characterListState } from '../store/projectStore';
import { getAllCharacters, saveCharacter, deleteCharacter as deleteCharacterFromDB } from '../services/database';
import { saveMedia, deleteMedia } from '../services/mediaService';
import { fetch } from '../utils/httpClient';
import { aiService, createTempScene } from '../services/aiService';
import { ReferenceCard } from '../components/layout/LibraryCard';
import cards from '../components/layout/LibraryCard.module.css';
import { Character } from '../types';
import { LibraryPage, EmptyPanel } from '../components/layout/LibraryPage';
import styles from './CharacterLibrary.module.css';

const { TextArea } = Input;

// 自包含的预览弹窗组件：通过自定义事件触发，完全不依赖父组件 state。
// 打开/关闭预览不会导致 CharacterLibrary 重渲染。
const PREVIEW_EVENT = 'character-preview';

function firePreview(src: string) {
  window.dispatchEvent(new CustomEvent(PREVIEW_EVENT, { detail: src }));
}

// 将 Base64 转换为 Object URL（浏览器渲染 Object URL 比多 MB 的 Base64 data URI 快得多）
function base64ToObjectUrl(base64: string): string {
  try {
    const parts = base64.split(',');
    if (parts.length < 2) return base64;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/png';
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: mime }));
  } catch {
    return base64;
  }
}

const CharacterPreviewModal: React.FC = () => {
  const [visible, setVisible] = useState(false);
  const [previewUrl, setPreviewUrl] = useState('');

  useEffect(() => {
    const handler = (e: Event) => {
      // 卡片已预转换为 Object URL 并预解码，直接显示
      setPreviewUrl((e as CustomEvent<string>).detail);
      setVisible(true);
    };
    window.addEventListener(PREVIEW_EVENT, handler);
    return () => window.removeEventListener(PREVIEW_EVENT, handler);
  }, []);

  return (
    <Modal
      open={visible}
      footer={
        <div className={styles.previewModalFooter}>
          <Button onClick={() => setVisible(false)}>关闭</Button>
        </div>
      }
      onCancel={() => setVisible(false)}
      centered
      width={760}
      destroyOnHidden
      className={styles.previewModal}
      title={null}
    >
      {visible && previewUrl && (
        <div className={styles.previewContent}>
          <div className={styles.previewHeader}>
            <div className={styles.modalHeadGroup}>
              <EyeOutlined className={styles.modalHeadIcon} />
              <div className={styles.modalHeadText}>
                <div className={styles.modalHeadTitle}>角色预览</div>
                <div className={styles.modalHeadSubtitle}>查看角色参考图的大图细节</div>
              </div>
            </div>
          </div>
          <div className={styles.previewMediaWrap}>
            <img
              src={previewUrl}
              alt="预览"
              className={styles.previewImage}
            />
          </div>
        </div>
      )}
    </Modal>
  );
};

// 卡片组件：使用缩略图渲染，避免在DOM中放置完整Base64（数MB）
interface CharacterCardItemProps {
  character: Character;
  onEdit: (character: Character) => void;
  onDelete: (id: string) => void;
}

const CharacterCardItem = memo<CharacterCardItemProps>(({ character, onEdit, onDelete }) => {
  const [previewObjUrl, setPreviewObjUrl] = useState('');

  useEffect(() => {
    if (!character.referenceImage) return;
    // 预转换 + 预解码：点击时即时显示
    const url = character.referenceImage.startsWith('data:')
      ? base64ToObjectUrl(character.referenceImage)
      : character.referenceImage;
    const img = new Image();
    img.src = url; // 预解码到浏览器缓存
    setPreviewObjUrl(url);
    return () => {
      if (url !== character.referenceImage && url.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, [character.referenceImage]);

  return (
    <ReferenceCard kind="character" name={character.name} image={character.referenceImage}
      onPreview={() => firePreview(previewObjUrl || character.referenceImage)}
      onEdit={() => onEdit(character)} onDelete={() => onDelete(character.id)} />
  );
});

CharacterCardItem.displayName = 'CharacterCardItem';

const CharacterLibrary: React.FC = () => {
  const [characters, setCharacters] = useRecoilState(characterListState);
  const [loading, setLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [editingCharacter, setEditingCharacter] = useState<Character | null>(null);
  
  const [formData, setFormData] = useState<{
    name: string;
    description: string;
    voiceType: string;
    referenceImage: string;
    referenceImageBlob?: Blob;
  }>({
    name: '',
    description: '',
    voiceType: '',
    referenceImage: '',
    referenceImageBlob: undefined
  });

  useEffect(() => {
    loadCharacters();
  }, []);

  const loadCharacters = async () => {
    try {
      setLoading(true);
      const loadedCharacters = await getAllCharacters();
      setCharacters(loadedCharacters);
    } catch (error) {
      message.error('加载角色失败');
      console.error(error);
    } finally {
      setLoading(false);
    }
  };

  const resetForm = () => {
    setFormData({
      name: '',
      description: '',
      voiceType: '',
      referenceImage: '',
      referenceImageBlob: undefined
    });
    setEditingCharacter(null);
  };

  const handleCreateCharacter = async () => {
    if (!formData.name.trim()) {
      message.warning('请输入角色名称');
      return;
    }

    if (!formData.referenceImage) {
      message.warning('请上传或生成角色参考图');
      return;
    }

    const characterId = uuidv4();
    const newCharacter: Character = {
      id: characterId,
      name: formData.name.trim(),
      description: formData.description.trim(),
      voiceType: formData.voiceType,
      referenceImage: formData.referenceImage,
      referenceImageBlob: formData.referenceImageBlob,
      createdAt: new Date(),
    };

    try {
      // 保存角色到数据库
      await saveCharacter(newCharacter);
      
      // 同时保存参考图到媒体服务（持久化存储）
      if (formData.referenceImage || formData.referenceImageBlob) {
        try {
          await saveMedia('character', characterId, formData.referenceImageBlob || formData.referenceImage);
          console.log('[CharacterLibrary] 角色参考图已保存到媒体服务:', newCharacter.name);
        } catch (mediaError) {
          console.warn('[CharacterLibrary] 保存参考图到媒体服务失败:', mediaError);
        }
      }
      
      setCharacters([...characters, newCharacter]);
      setModalVisible(false);
      resetForm();
      message.success('角色创建成功');
    } catch (error) {
      message.error('创建角色失败');
      console.error(error);
    }
  };

  const handleUpdateCharacter = async () => {
    if (!editingCharacter || !formData.name.trim()) {
      message.warning('请输入角色名称');
      return;
    }

    const updatedCharacter: Character = {
      ...editingCharacter,
      name: formData.name.trim(),
      description: formData.description.trim(),
      voiceType: formData.voiceType,
      referenceImage: formData.referenceImage || editingCharacter.referenceImage,
      referenceImageBlob: formData.referenceImageBlob || editingCharacter.referenceImageBlob,
    };

    try {
      await saveCharacter(updatedCharacter);
      
      // 如果参考图有更新，同时更新媒体服务
      if (formData.referenceImage || formData.referenceImageBlob) {
        try {
          await saveMedia('character', editingCharacter.id, formData.referenceImageBlob || formData.referenceImage);
          console.log('[CharacterLibrary] 角色参考图已更新到媒体服务:', updatedCharacter.name);
        } catch (mediaError) {
          console.warn('[CharacterLibrary] 更新参考图到媒体服务失败:', mediaError);
        }
      }
      
      setCharacters(characters.map(c => c.id === updatedCharacter.id ? updatedCharacter : c));
      setModalVisible(false);
      resetForm();
      message.success('角色更新成功');
    } catch (error) {
      message.error('更新角色失败');
      console.error(error);
    }
  };

  const handleDeleteCharacter = useCallback(async (characterId: string) => {
    try {
      await deleteCharacterFromDB(characterId);
      
      // 同时删除媒体服务中的参考图
      try {
        await deleteMedia('character', characterId);
      } catch (mediaError) {
        console.warn('[CharacterLibrary] 删除媒体服务中的参考图失败:', mediaError);
      }
      
      setCharacters(prev => prev.filter(c => c.id !== characterId));
      message.success('角色已删除');
    } catch (error) {
      message.error('删除角色失败');
      console.error(error);
    }
  }, [setCharacters]);

  const handleGenerateImage = async () => {
    if (!formData.description.trim()) {
      message.warning('请先输入角色描述，以便AI生成参考图');
      return;
    }

    try {
      setGenerating(true);
      const prompt = `角色立绘，${formData.name || '角色'}，${formData.description}，高质量，精细，全身像`;
      const tempScene = createTempScene(prompt);
      const imageUrl = await aiService.generateImage(tempScene);
      
      // 将URL转换为Blob和Base64保存，确保刷新后不会失效
      try {
        const response = await fetch(imageUrl);
        const blob = await response.blob();
        const reader = new FileReader();
        reader.onload = (e) => {
          const base64 = e.target?.result as string;
          setFormData({ ...formData, referenceImage: base64, referenceImageBlob: blob });
        };
        reader.readAsDataURL(blob);
      } catch (fetchError) {
        console.warn('无法将URL转换为Base64:', fetchError);
        setFormData({ ...formData, referenceImage: imageUrl });
      }
      
      message.success('角色图像生成成功');
    } catch (error) {
      message.error('图像生成失败，请检查API配置');
      console.error(error);
    } finally {
      setGenerating(false);
    }
  };

  const handleUpload = (file: File) => {
    // 将图片转换为Base64保存，确保刷新后不会失效
    const reader = new FileReader();
    reader.onload = (e) => {
      const base64 = e.target?.result as string;
      setFormData({ 
        ...formData, 
        referenceImage: base64,  // 使用Base64而不是临时Blob URL
        referenceImageBlob: file
      });
    };
    reader.readAsDataURL(file);
    return false;
  };

  const openEditModal = useCallback((character: Character) => {
    setEditingCharacter(character);
    // 直接使用 referenceImage（已经是 Base64 格式），避免创建 Blob URL 导致卡顿
    setFormData({
      name: character.name,
      description: character.description,
      voiceType: character.voiceType,
      referenceImage: character.referenceImage,
      referenceImageBlob: character.referenceImageBlob
    });
    setModalVisible(true);
  }, []);

  const openCreateModal = () => {
    resetForm();
    setModalVisible(true);
  };

  if (loading) {
    return (
      <div className={styles.loadingContainer}>
        <ThinkingIndicator />
      </div>
    );
  }

  return (
    <LibraryPage
      title="角色库" count={characters.length}
      description="管理人物设定与角色参考图，音色在工作台按项目配置"
      summary={<>已入库角色<strong>{characters.length}</strong></>}
      actions={<>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreateModal}>新建角色</Button>
      </>}
    >
      {characters.length === 0 ? (
        <EmptyPanel kind="character" description="还没有任何角色" action="创建第一个角色" onCreate={openCreateModal} />
      ) : (
        <div className={cards.referenceGrid}>
          {characters.map(character => (
            <CharacterCardItem
              key={character.id}
              character={character}
              onEdit={openEditModal}
              onDelete={handleDeleteCharacter}
            />
          ))}
        </div>
      )}

      <Modal
        className={styles.editModal}
        title={null}
        open={modalVisible}
        onCancel={() => {
          setModalVisible(false);
          resetForm();
        }}
        footer={
          <div className={styles.editorModalFooter}>
            <Button
              onClick={() => {
                setModalVisible(false);
                resetForm();
              }}
            >
              取消
            </Button>
            <Button
              type="primary"
              loading={generating}
              onClick={editingCharacter ? handleUpdateCharacter : handleCreateCharacter}
            >
              {editingCharacter ? '保存角色' : '创建角色'}
            </Button>
          </div>
        }
        width={920}
        destroyOnHidden
      >
        <div className={styles.editorModalHead}>
          <EditOutlined className={styles.modalHeadIcon} />
          <div className={styles.modalHeadText}>
            <div className={styles.modalHeadTitle}>{editingCharacter ? '编辑角色' : '新建角色'}</div>
            <div className={styles.modalHeadSubtitle}>维护角色名称、设定与参考图资产（音色在工作台「音色」中配置）</div>
          </div>
        </div>
        <div className={styles.editorModalBody}>
          <div className={styles.editorFormGrid}>
            <div className={`${styles.formCard} ${styles.editorMainCard}`}>
              <div className={styles.editorSectionHead}>
                <div>
                  <div className={styles.editorSectionTitle}>角色信息</div>
                  <div className={styles.editorSectionHint}>优先整理角色名称、性格与人物设定</div>
                </div>
              </div>
              <div className={styles.formItem}>
                <label>角色名称</label>
                <Input
                  placeholder="请输入角色名称"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                />
              </div>

              <div className={styles.formItem}>
                <label>角色描述</label>
                <TextArea
                  placeholder="描述角色的外貌特征、性格等..."
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  rows={8}
                />
              </div>

              <div className={styles.voiceTip}>
                <SoundOutlined className={styles.voiceTipIcon} />
                <span>角色音色已迁移到工作台：进入项目后点击顶部「音色」按钮创建与管理，按角色名称自动匹配分镜生效。</span>
              </div>
            </div>

            <div className={`${styles.formCard} ${styles.editorSideCard}`}>
              <div className={styles.editorSectionHead}>
                <div>
                  <div className={styles.editorSectionTitle}>参考图</div>
                  <div className={styles.editorSectionHint}>上传角色参考图，用于后续识别与预览</div>
                </div>
              </div>
              <div className={styles.imageActions}>
                <Upload
                  accept="image/*"
                  showUploadList={false}
                  beforeUpload={handleUpload}
                >
                  <Button icon={<UploadOutlined />}>上传图片</Button>
                </Upload>
              </div>
              {formData.referenceImage ? (
                <div
                  className={styles.imagePreviewPanel}
                  onClick={() => firePreview(formData.referenceImage)}
                >
                  <img src={formData.referenceImage} alt="预览" />
                  <div className={styles.previewOverlay}>
                    <EyeOutlined />
                  </div>
                </div>
              ) : (
                <div className={styles.emptyPreviewPanel}>
                  暂无参考图
                </div>
              )}
            </div>
          </div>
        </div>
      </Modal>

      <CharacterPreviewModal />
    </LibraryPage>
  );
};

export default CharacterLibrary;
