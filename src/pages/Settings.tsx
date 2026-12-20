import { StreamCheck } from '../components/StreamCheck';
import * as React from 'react';
import { useState, useEffect } from 'react';
import { Input, Modal, Tag, Tooltip, Checkbox, Empty } from 'antd';
import { Select } from '../components/common/GlassSelect';
import { Button, Slider, GlassChoiceGroup, GlassControl, LensTabs, GlassPane, ThinkingIndicator } from '../components/common/LiquidGlass';
import { appMessage as message } from '../utils/antdApp';
import { applyUiZoom, ZOOM_STORAGE_KEY } from '../utils/uiZoom';
import {
  PlusOutlined, DeleteOutlined, ApiOutlined,
  EditOutlined, LinkOutlined, DownloadOutlined, CheckCircleOutlined,
  CloseCircleOutlined, EyeOutlined, EyeInvisibleOutlined, KeyOutlined,
  SearchOutlined, CheckOutlined, ThunderboltOutlined, SettingOutlined,
} from '@ant-design/icons';
import { aiService, categorizeModel, fetchModelsFromApi, testApiConnection } from '../services/aiService';
import { saveApiProviders, loadApiProviders, saveApiConfig } from '../services/secureStorage';
import { getGlobalReasoningLevel, saveGlobalReasoningLevel, REASONING_LEVELS, REASONING_PROTOCOLS, type ReasoningLevel } from '../services/textModelProfiles';
import { ALL_IMAGE_PROTOCOLS, getProtocolLabel as getImageProtocolLabel } from '../services/imageModelProfiles';
import { I2I_MODE_LABELS, type I2IMode } from '../services/imageI2ISettings';
import {
  ApiProvider, ProviderModel, ModelCategory, MODEL_CATEGORY_LABELS, ProviderProtocolCompat,
} from '../types';
import { EmptyPanel, LibraryPage } from '../components/layout/LibraryPage';
import finish from '../components/layout/CardFinish.module.css';
import styles from './Settings.module.css';

const { Password } = Input;

const CAT_ICON: Record<ModelCategory, string> = { text:'💬', image:'🖼️', video:'🎬', audio:'🎵', other:'📦' };
const CAT_COLOR: Record<ModelCategory, string> = { text:'var(--action)', image:'#22c55e', video:'#f59e0b', audio:'#a855f7', other:'#6b7280' };
const CAT_BG: Record<ModelCategory, string> = { text:'var(--glass-surface)', image:'rgba(34,197,94,0.10)', video:'rgba(245,158,11,0.10)', audio:'rgba(168,85,247,0.10)', other:'rgba(107,114,128,0.08)' };
const CAT_BORDER: Record<ModelCategory, string> = { text:'var(--line)', image:'rgba(34,197,94,0.28)', video:'rgba(245,158,11,0.28)', audio:'rgba(168,85,247,0.28)', other:'rgba(107,114,128,0.18)' };

const Settings: React.FC = () => {
  const [providers, setProviders] = useState<ApiProvider[]>([]);
  const [providersLoading, setProvidersLoading] = useState(true);

  const [editOpen, setEditOpen] = useState(false);
  const [editingProvider, setEditingProvider] = useState<ApiProvider | null>(null);
  const [editName, setEditName] = useState('');
  const [editApiUrl, setEditApiUrl] = useState('');
  const [editApiKey, setEditApiKey] = useState('');
  const [editModels, setEditModels] = useState<ProviderModel[]>([]);
  const [addModelOpen, setAddModelOpen] = useState(false);
  const [newModelId, setNewModelId] = useState('');
  const [newModelName, setNewModelName] = useState('');
  const [renameTargetId, setRenameTargetId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [modelNameMap, setModelNameMap] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('model_display_names') || '{}') || {}; } catch { return {}; }
  });
  const [editShowKey, setEditShowKey] = useState(false);
  const [editProtocol, setEditProtocol] = useState<ProviderProtocolCompat>({ imageProtocol:'auto', textProtocol:'auto', i2iMode:'auto' });
  const [fetchLoading, setFetchLoading] = useState(false);
  const [testLoading, setTestLoading] = useState(false);
  const [testResult, setTestResult] = useState<{visible:boolean;success:boolean;message:string}>({visible:false,success:false,message:''});

  const [modelOpen, setModelOpen] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<ProviderModel[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [modelSearch, setModelSearch] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<ApiProvider | null>(null);

  const [temperature, setTemperature] = useState(0.6);
  // 全局「推理模型最大输出」：0 = 不限制输出；存 localStorage，立即可读
  const [reasoningMaxTokens, setReasoningMaxTokens] = useState<string>(() => {
    try { return localStorage.getItem('reasoning_max_tokens') || '0'; } catch { return '0'; }
  });
  const [thinkingMode, setThinkingModeState] = useState<ReasoningLevel>(() => getGlobalReasoningLevel());
  const [uiScale, setUiScale] = useState(() => {
    const saved = localStorage.getItem('ui_zoom');
    return saved ? Math.round(parseFloat(saved) * 100) : 100;
  });

  // 统一系统设置弹窗
  const [sysOpen, setSysOpen] = useState(false);

  // ==================== init ====================

  useEffect(()=>{
    (async()=>{setProvidersLoading(true);try{const l=await loadApiProviders();setProviders(l);aiService.refreshProviders()}catch{}setProvidersLoading(false)})();
    (async()=>{try{const{loadApiConfig}=await import('../services/secureStorage');const c=await loadApiConfig();if(c.temperature)setTemperature(parseFloat(c.temperature))}catch{}})();
  },[]);

  // ==================== provider CRUD ====================

  const persist = async (list: ApiProvider[]) => { setProviders(list); await saveApiProviders(list); aiService.refreshProviders(); };

  const openAdd = () => {
    setEditingProvider(null); setEditName(''); setEditApiUrl(''); setEditApiKey('');
    setEditModels([]); setNewModelId(''); setNewModelName(''); setEditShowKey(false); setTestResult({visible:false,success:false,message:''});
    setEditProtocol({ imageProtocol:'auto', textProtocol:'auto', i2iMode:'auto' });
    setEditOpen(true);
  };
  const openEdit = (p: ApiProvider) => {
    setEditingProvider(p); setEditName(p.name); setEditApiUrl(p.apiUrl); setEditApiKey(p.apiKey);
    setEditModels([...p.models]); setNewModelId(''); setNewModelName(''); setEditShowKey(false); setTestResult({visible:false,success:false,message:''});
    setEditProtocol({ imageProtocol:'auto', textProtocol:'auto', i2iMode:'auto', ...(p.protocolCompat || {}) });
    setEditOpen(true);
  };

  const saveProvider = async () => {
    if (!editName.trim()) { message.warning('请输入API网站名称'); return; }
    if (!editApiUrl.trim()) { message.warning('请输入API地址'); return; }
    if (!editApiKey.trim()) { message.warning('请输入密钥'); return; }
    const now = new Date();
    const protocolCompat = {
      imageProtocol: editProtocol.imageProtocol || 'auto',
      textProtocol: editProtocol.textProtocol || 'auto',
      i2iMode: editProtocol.i2iMode || 'auto',
    };
    try {
      if (editingProvider) {
        await persist(providers.map(p => p.id===editingProvider.id ? {...p, name:editName.trim(), apiUrl:editApiUrl.trim(), apiKey:editApiKey.trim(), models:editModels, protocolCompat, updatedAt:now} : p));
        message.success('API配置已更新');
      } else {
        await persist([...providers, {id:`p-${Date.now()}-${Math.random().toString(36).slice(2,6)}`, name:editName.trim(), apiUrl:editApiUrl.trim(), apiKey:editApiKey.trim(), models:editModels, enabled:true, protocolCompat, createdAt:now, updatedAt:now}]);
        message.success('API平台已添加');
      }
    } catch (e: any) {
      message.error('保存失败: ' + (e?.message || '存储空间不足，请清理旧数据'));
      return;
    }
    setEditOpen(false);
  };

  const delProvider = async () => { if(!deleteTarget)return; await persist(providers.filter(p=>p.id!==deleteTarget.id)); setDeleteTarget(null); };

  // ==================== fetch models ====================

  const handleFetch = async () => {
    if(!editApiUrl.trim()||!editApiKey.trim()){message.warning('请先填写API地址和密钥');return}
    setFetchLoading(true);
    try {
      const models = await fetchModelsFromApi(editApiUrl.trim(), editApiKey.trim());
      setFetchedModels(models); setSelectedIds(new Set(editModels.map(m=>m.id))); setModelSearch('');
      setModelOpen(true);
    } catch(e:any){message.error(e.message||'拉取失败')}
    finally{setFetchLoading(false)}
  };

  const confirmModels = () => {
    const fetchedIds = new Set(fetchedModels.map(m => m.id));
    const selectedFetched = fetchedModels
      .filter(m=>selectedIds.has(m.id))
      .map(m => ({ ...m, name: modelNameMap[m.id] || m.name || m.id }));
    const manualOnly = editModels.filter(m => !fetchedIds.has(m.id));
    setEditModels([...manualOnly, ...selectedFetched]);
    setModelOpen(false);
  };

  const displayNameOf = (id: string) => modelNameMap[id] || id;

  const openRenameModel = (id: string) => {
    setRenameTargetId(id);
    setRenameDraft(modelNameMap[id] || '');
  };

  const saveRenameModel = () => {
    if (!renameTargetId) return;
    const name = renameDraft.trim();
    setModelNameMap(prev => {
      const next = { ...prev };
      if (name) next[renameTargetId] = name; else delete next[renameTargetId];
      try { localStorage.setItem('model_display_names', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    // 同步更新已选模型显示名（ID 保持不变）
    setEditModels(prev => prev.map(x => x.id === renameTargetId ? { ...x, name: name || x.id } : x));
    setRenameTargetId(null);
    message.success(name ? '模型显示名称已更新（模型 ID 不变）' : '已恢复为模型 ID');
  };

  const openAddModel = () => {
    setNewModelId('');
    setNewModelName('');
    setAddModelOpen(true);
  };

  const submitAddModel = () => {
    const id = newModelId.trim();
    const name = newModelName.trim();
    if (!id) { message.warning('请输入模型 ID'); return; }
    if (editModels.some(m => m.id === id)) { message.info('该模型 ID 已存在'); return; }
    const model: ProviderModel = { id, name: name || id, category: categorizeModel(id) };
    setEditModels(prev => [...prev, model]);
    setAddModelOpen(false);
    message.success('已添加模型：' + (name || id));
  };

  const toggleModel = (id:string, checked:boolean) => setSelectedIds(p=>{const n=new Set(p);checked?n.add(id):n.delete(id);return n});
  const toggleCatAll = (cat:ModelCategory, models:ProviderModel[]) => setSelectedIds(p=>{const n=new Set(p);const all=models.every(m=>n.has(m.id));models.forEach(m=>all?n.delete(m.id):n.add(m.id));return n});

  // ==================== test ====================

  const handleTest = async () => {
    if(!editApiUrl.trim()||!editApiKey.trim()){message.warning('请先填写API地址和密钥');return}
    setTestLoading(true);
    try{const r=await testApiConnection(editApiUrl.trim(),editApiKey.trim());setTestResult({visible:true,...r})}
    catch{setTestResult({visible:true,success:false,message:'测试失败'})}
    finally{setTestLoading(false)}
  };

  // ==================== system ====================

  const handleTemp = async (v:number) => { setTemperature(v); const {loadApiConfig} = await import('../services/secureStorage'); const c = await loadApiConfig(); await saveApiConfig({...c, temperature:String(v)}); aiService.refreshConfig(); };
  const persistReasoningMaxTokens = (raw: string) => {
    const n = Math.max(0, Math.floor(Number(raw) || 0));
    // 该值在请求时从 localStorage 实时读取，无需刷新 aiService 配置缓存
    try { localStorage.setItem('reasoning_max_tokens', String(n)); } catch { /* ignore */ }
  };
  const handleReasoningMaxTokens = () => {
    const n = Math.max(0, Math.floor(Number(reasoningMaxTokens) || 0));
    setReasoningMaxTokens(String(n));
    persistReasoningMaxTokens(String(n));
  };
  const handleThinkingMode = (level: ReasoningLevel) => {
    setThinkingModeState(level);
    saveGlobalReasoningLevel(level);
    aiService.refreshConfig();
    const label = REASONING_LEVELS.find(l => l.value === level)?.label || level;
    message.success(level === 'off'
      ? '已关闭思考推理：所有文本模型按各自默认行为运行'
      : `已全局应用思考推理强度：${label}`);
  };
  const handleUiScale = (v: number) => {
    setUiScale(v);
    applyUiZoom(v);
    localStorage.setItem(ZOOM_STORAGE_KEY, String(v / 100));
  };
  // ==================== utils ====================

  const maskUrl = (u:string) => { try{const p=new URL(u);return`${p.protocol}//${p.hostname}${p.pathname}`}catch{return u.length>40?u.slice(0,40)+'...':u} };
  const maskKey = (k:string) => k.length<=8?'••••••••':k.slice(0,4)+'••••••••'+k.slice(-4);

  // ==================== model grouping ====================

  const grouped: Record<ModelCategory, ProviderModel[]> = {text:[],image:[],video:[],audio:[],other:[]};
  const sl = modelSearch.toLowerCase();
  fetchedModels.forEach(m=>{if(sl&&!m.id.toLowerCase().includes(sl))return;grouped[m.category].push(m)});
  const totalFiltered = Object.values(grouped).reduce((s,a)=>s+a.length,0);

  // ==================== RENDER ====================

  return (
    <LibraryPage
      title="设置" count={providers.length}
      description="集中管理 API 平台与系统参数"
      summary={<>已连接平台<strong>{providers.length}</strong></>}
      actions={<Button icon={<SettingOutlined />} onClick={() => setSysOpen(true)}>系统设置</Button>}
    >
      <section>
        <div className={styles.sectionHead}>
          <h2><ThunderboltOutlined />第三方API平台
            {providers.length > 0 && <span>{providers.length} 个平台</span>}
          </h2>
          <Button type="primary" icon={<PlusOutlined />} onClick={openAdd}>添加API</Button>
        </div>
        {providersLoading ? <div className={styles.loadingWrap}><ThinkingIndicator /></div>
          : providers.length === 0 ? (
            <EmptyPanel kind="api" description="暂无 API 平台配置" action="添加第一个API平台" onCreate={openAdd} />
          ) : (
            <div className={styles.cardList}>
              {providers.map(p => (
                <article key={p.id} className={`${styles.apiCard} ${finish.blue}`}>
                  <span className={finish.wash} aria-hidden="true" />
                  <GlassPane />
                  <div className={styles.apiCardTop}>
                    <span className={finish.tile} aria-hidden="true"><ApiOutlined /></span>
                    <div className={styles.apiNameBlock}>
                      <span className={styles.apiName} title={p.name}>{p.name}</span>
                      <span className={styles.apiCount}>{p.models.length > 0 ? `${p.models.length} 个模型` : '无模型'}</span>
                    </div>
                    <div className={styles.apiActions}>
                      <StreamCheck provider={p} />
                      <Tooltip title="编辑"><Button type="text" aria-label="编辑平台" size="small" icon={<EditOutlined />} onClick={()=>openEdit(p)} className={styles.actBtn} /></Tooltip>
                      <Tooltip title="删除"><Button type="text" aria-label="删除平台" size="small" danger icon={<DeleteOutlined />} onClick={()=>setDeleteTarget(p)} className={styles.actBtn} /></Tooltip>
                    </div>
                  </div>
                  <div className={styles.apiCardBody}>
                    <div className={styles.apiRow}><LinkOutlined className={styles.apiRowIcon} /><span className={styles.apiRowText} title={p.apiUrl}>{maskUrl(p.apiUrl)}</span></div>
                    <div className={styles.apiRow}><KeyOutlined className={styles.apiRowIcon} /><span className={styles.apiRowText}>{maskKey(p.apiKey)}</span></div>
                    <div className={styles.apiModels}>
                      {p.models.length===0 ? <span className={styles.noModels}>尚未选择模型，点击编辑后可拉取</span>
                      : <div className={styles.tagWrap}>{p.models.slice(0,8).map(m=><Tag key={m.id} style={{ background: CAT_BG[m.category], borderColor: CAT_BORDER[m.category], color: 'var(--ink)' }} className={styles.modelTag}>{m.name || m.id}</Tag>)}{p.models.length>8&&<Tag className={styles.tagMore}>+{p.models.length-8}</Tag>}</div>}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
      </section>

      {/* ======== 统一系统设置弹窗 ======== */}
      <Modal
        title={null}
        open={sysOpen}
        onCancel={() => setSysOpen(false)}
        footer={null}
        width={680}
        centered
        className={styles.sysModal}
        forceRender destroyOnHidden={false}
      >
        <div className={styles.sysModalWrap}>
          <div className={styles.sysModalBar}>
            <div className={styles.sysModalBarIcon}><SettingOutlined /></div>
            <span className={styles.sysModalBarTitle}>系统设置</span>
          </div>
          <div className={styles.sysModalContent}>
            {/* 界面缩放 */}
            <div className={`${styles.sysBlock} ${styles.sysBlockWide}`}>
              <div className={styles.sysBlockHead}>
                <SettingOutlined className={styles.sysBlockIcon} />
                <span className={styles.sysBlockLabel}>界面缩放</span>
                <span className={styles.sysBlockVal}>{uiScale}%</span>
              </div>
              <LensTabs label="界面缩放" value={String(uiScale)}
                options={[100, 110, 120, 130].map(v => ({ value: String(v), label: v + '%' }))}
                onChange={value => handleUiScale(Number(value))} />
              <p className={styles.sysBlockHint}>选择界面显示大小，立即生效并自动保存。默认100%，高分屏或字体偏小时可选110%~130%。</p>
            </div>
            {/* 温度 */}
            <div className={styles.sysBlock}>
              <div className={styles.sysBlockHead}>
                <ThunderboltOutlined className={styles.sysBlockIcon} />
                <span className={styles.sysBlockLabel}>AI 稳定性</span>
                <span className={styles.sysBlockVal}>{temperature}</span>
              </div>
              <Slider label="AI 稳定性" min={0.1} max={2} step={0.1} value={temperature} onChange={handleTemp} />
              <p className={styles.sysBlockHint}>0 = 高度确定 · 1 = 平衡 · 2 = 高度创造</p>
            </div>
            {/* 全局推理模型最大输出 */}
            <div className={styles.sysBlock}>
              <div className={styles.sysBlockHead}>
                <ThunderboltOutlined className={styles.sysBlockIcon} />
                <span className={styles.sysBlockLabel}>推理模型最大输出</span>
                <span className={styles.sysBlockVer}>0 = 不限制</span>
              </div>
              <Input
                value={reasoningMaxTokens}
                onChange={e => {
                  const v = e.target.value.replace(/[^\d]/g, '');
                  setReasoningMaxTokens(v);
                  persistReasoningMaxTokens(v);
                }}
                onBlur={handleReasoningMaxTokens}
                onPressEnter={handleReasoningMaxTokens}
                inputMode="numeric"
                placeholder="0（不限制）"
                suffix={<span className={styles.sysTokenUnit}>tokens</span>}
              />
              <p className={styles.sysBlockHint}>全局作用于所有推理模型的调用。默认 0 = 不限制输出长度；填写数值后，所有推理模型请求统一携带该 max_tokens。</p>
            </div>
            {/* 思考推理强度（全局） */}
            <div className={`${styles.sysBlock} ${styles.sysBlockWide}`}>
              <div className={styles.sysBlockHead}>
                <ThunderboltOutlined className={styles.sysBlockIcon} />
                <span className={styles.sysBlockLabel}>思考推理强度</span>
                <span className={styles.sysBlockVal}>{REASONING_LEVELS.find(l => l.value === thinkingMode)?.label || thinkingMode}</span>
              </div>
              <GlassChoiceGroup label="思考推理强度" value={thinkingMode} className={styles.reasoningLevels}>
                {REASONING_LEVELS.map(l => (
                  <GlassControl key={l.value} aria-pressed={thinkingMode === l.value}
                    onClick={() => handleThinkingMode(l.value)}>
                    {l.value === 'off' ? '不设置' : l.value}
                  </GlassControl>
                ))}
              </GlassChoiceGroup>
              <p className={styles.sysBlockHint}>
                全局作用于所有文本模型：所选强度会按每个模型自己的协议自动写入对应参数（如 reasoning_effort、thinking budget），最强为 max。支持推理的模型即用所选强度，不支持推理的普通对话模型不会发送任何推理参数。{REASONING_LEVELS.find(l => l.value === thinkingMode)?.description}
              </p>
            </div>
            <p className={styles.sysBlockHint}>
              下载位置已改为按工作台独立保存：进入工作台后点击右上角文件夹图标，即可设置该工作台自己的下载目录，工作台之间互不影响。
            </p>
          </div>
          <div className={styles.sysModalFooter}>
            <Button type="primary" onClick={() => setSysOpen(false)}>完成</Button>
          </div>
        </div>
      </Modal>

      {/* ======== 添加/编辑 API 弹窗 ======== */}
      <Modal
        title={null}
        open={editOpen}
        onCancel={() => setEditOpen(false)}
        footer={null}
        width={560}
        centered
        className={styles.editModal}
        forceRender destroyOnHidden={false}
      >
        <div className={styles.editModalWrap}>
          <div className={styles.editModalBar}>
            <div className={styles.editModalBarIcon}><ApiOutlined /></div>
            <span className={styles.editModalBarTitle}>{editingProvider?'编辑API平台':'添加API平台'}</span>
          </div>
          <div className={styles.editModalContent}>
            <div className={styles.editF}>
              <label className={styles.editL}>API网站名称</label>
              <Input placeholder="如：我的OpenAI、硅基流动" value={editName} onChange={e=>setEditName(e.target.value)} />
            </div>
            <div className={styles.editF}>
              <label className={styles.editL}>API地址</label>
              <Input placeholder="https://api.openai.com/v1" value={editApiUrl} onChange={e=>setEditApiUrl(e.target.value)} />
            </div>
            <div className={styles.editF}>
              <label className={styles.editL}>密钥</label>
              <Password placeholder="sk-..." value={editApiKey} onChange={e=>setEditApiKey(e.target.value)}
                visibilityToggle={{visible:editShowKey,onVisibleChange:setEditShowKey}}
                iconRender={(v:boolean)=>v?<EyeOutlined/>:<EyeInvisibleOutlined/>} />
            </div>
            <div className={styles.editF}>
              <label className={styles.editL}>模型</label>
              <div className={styles.editModelZone}>
                {editModels.length===0?<span className={styles.noModels}>暂无模型，可拉取或手动添加</span>
                :<div className={styles.tagWrap}>{editModels.map(m=><Tag key={m.id} style={{ background: CAT_BG[m.category], borderColor: CAT_BORDER[m.category], color: 'var(--ink)' }} closable onClose={()=>setEditModels(p=>p.filter(x=>x.id!==m.id))} className={styles.modelTag}>{m.name || m.id}</Tag>)}</div>}
              </div>
              <div className={styles.manualModelRow}>
                <span className={styles.manualModelHint}>拉取模型受跨域限制时，可手动添加自定义模型</span>
                <Button size="small" icon={<PlusOutlined />} onClick={openAddModel} className={styles.addModelBtn}>添加模型</Button>
              </div>
            </div>
            <div className={styles.editBtnRow}>
              <Button icon={<DownloadOutlined />} onClick={handleFetch} loading={fetchLoading} className={styles.fetchBtn}>拉取模型</Button>
              <Button icon={<ApiOutlined />} onClick={handleTest} loading={testLoading} className={styles.testBtn2}>测试连接</Button>
            </div>
            {testResult.visible && (
              <div className={`${styles.testBanner} ${testResult.success?styles.testOk:styles.testBad}`}>
                {testResult.success?<CheckCircleOutlined/>:<CloseCircleOutlined/>}<pre>{testResult.message}</pre>
              </div>
            )}

            {/* 协议兼容：为该平台指定统一的调用协议，留「自动」则按模型智能识别 */}
            <div className={styles.editF} style={{ marginTop: 4 }}>
              <label className={styles.editL}>协议兼容（可选，留空自动识别）</label>
              <p className={styles.protocolHint}>
                同一平台的模型族不同，请求协议也可能不同。若某个平台用默认方式调用不成功，可在这里显式指定它的确切协议，生成时按此协议调用，兼容更准确。
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                <Select
                  label="图像协议" size="large"
                  style={{ flex: '1 1 46%', minWidth: 220 }}
                  value={editProtocol.imageProtocol || 'auto'}
                  onChange={(v) => setEditProtocol(p => ({ ...p, imageProtocol: v }))}
                  options={[{ label: '图像协议：自动识别（推荐）', value: 'auto' },
                    ...ALL_IMAGE_PROTOCOLS.map(p => ({ label: '图像：' + getImageProtocolLabel(p), value: p }))]}
                />
                <Select
                  label="文本推理协议" size="large"
                  style={{ flex: '1 1 46%', minWidth: 220 }}
                  value={editProtocol.textProtocol || 'auto'}
                  onChange={(v) => setEditProtocol(p => ({ ...p, textProtocol: v }))}
                  options={[{ label: '文本推理协议：自动识别（推荐）', value: 'auto' },
                    ...REASONING_PROTOCOLS.map(p => ({ label: '文本：' + p.label, value: p.value }))]}
                />
                <Select
                  label="图生图方式" size="large"
                  style={{ flex: '1 1 46%', minWidth: 220 }}
                  value={editProtocol.i2iMode || 'auto'}
                  onChange={(v) => setEditProtocol(p => ({ ...p, i2iMode: v }))}
                  options={[{ label: '图生图方式：自动识别（推荐）', value: 'auto' },
                    ...(Object.keys(I2I_MODE_LABELS) as I2IMode[]).filter(k => k !== 'auto').map(k => ({ label: '图生图：' + I2I_MODE_LABELS[k], value: k }))]}
                />
              </div>
            </div>
          </div>
          <div className={styles.editModalFooter}>
            <Button onClick={()=>setEditOpen(false)}>取消</Button>
            <Button type="primary" onClick={saveProvider}>保存</Button>
          </div>
        </div>
      </Modal>

      {/* ======== 模型选择弹窗（确认按钮固定底部） ======== */}
      <Modal
        title={null}
        open={modelOpen}
        onCancel={() => setModelOpen(false)}
        footer={null}
        width={780}
        centered
        zIndex={1050}
        className={styles.modelModal}
        forceRender destroyOnHidden={false}
        styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column', maxHeight: '70vh' } }}
      >
        {/* 顶栏 */}
        <div className={styles.modelTopBar}>
          <div className={styles.modelTopBarIcon}><DownloadOutlined /></div>
          <span className={styles.modelTopBarTitle}>选择模型</span>
          <span className={styles.modelTopBarStat}>共 {fetchedModels.length} 个 · 已选 {selectedIds.size}</span>
        </div>

        {/* 可滚动内容区 */}
        <div className={styles.modelScrollArea}>
          <div className={styles.modelSearchWrap}>
            <SearchOutlined className={styles.modelSearchIcon} />
            <input type="text" className={styles.modelSearchInput} placeholder="搜索模型名称..." value={modelSearch} onChange={e=>setModelSearch(e.target.value)} />
            {modelSearch && <Button type="text" size="small" className={styles.modelSearchClear} onClick={()=>setModelSearch('')}>清除</Button>}
          </div>
          {totalFiltered===0 ? <Empty description={modelSearch?'未找到匹配的模型':'未能获取到模型'} style={{marginTop:32}} />
          : <div className={styles.modelCatList}>
            {(Object.entries(grouped) as [ModelCategory, ProviderModel[]][]).map(([cat,models])=>{
              if(models.length===0)return null;
              const allSel=models.every(m=>selectedIds.has(m.id));
              return (
                <div key={cat} className={styles.modelCat} style={{ '--tone': CAT_COLOR[cat] } as React.CSSProperties}>
                  <div className={styles.modelCatHead}>
                    <span className={styles.modelCatEmoji}>{CAT_ICON[cat]}</span>
                    <span className={styles.modelCatName}>{MODEL_CATEGORY_LABELS[cat]}</span>
                    <span className={styles.modelCatCount}>{models.length}</span>
                    <span className={styles.modelCatDot} style={{background:CAT_COLOR[cat]}} />
                    <Button type="link" size="small" onClick={()=>toggleCatAll(cat,models)} className={styles.modelCatToggle}>{allSel?'取消全选':'全选'}</Button>
                  </div>
                  <div className={styles.modelCheckGrid}>
                    {models.map(m=>{const sel=selectedIds.has(m.id);return(
                      <label key={m.id} className={`${styles.modelCheck} ${sel?styles.modelCheckOn:''}`}>
                        <Checkbox checked={sel} onChange={e=>toggleModel(m.id,e.target.checked)} />
                        <span className={styles.modelCheckName}>
                          {displayNameOf(m.id)}
                        </span>
                        <Tooltip title="自定义显示名称（不修改模型 ID）">
                          <button
                            type="button"
                            className={styles.modelRenameBtn}
                            onClick={(e) => { e.preventDefault(); e.stopPropagation(); openRenameModel(m.id); }}
                          ><EditOutlined /></button>
                        </Tooltip>
                        {sel&&<CheckOutlined className={styles.modelCheckMark} />}
                      </label>
                    )})}
                  </div>
                </div>
              );
            })}
          </div>}
        </div>

        {/* 固定底部按钮栏 */}
        <div className={styles.modelBottomBar}>
          <Button onClick={()=>setModelOpen(false)}>取消</Button>
          <Button type="primary" onClick={confirmModels} disabled={selectedIds.size===0}>确认选择（{selectedIds.size}）</Button>
        </div>
      </Modal>

      {/* ======== 重命名模型（仅显示名） ======== */}
      <Modal
        title={null}
        open={!!renameTargetId}
        onCancel={() => setRenameTargetId(null)}
        footer={null}
        centered
        width={460}
        zIndex={1200}
        className={styles.addModelModal}
      >
        <div className={styles.addModelHead}>
          <div className={styles.addModelIcon}><EditOutlined /></div>
          <div className={styles.addModelText}>
            <div className={styles.addModelTitle}>修改模型显示名称</div>
            <div className={styles.addModelSub}>只修改软件里显示的名字，模型 ID 保持不变，不影响接口调用</div>
          </div>
        </div>
        <div className={styles.addModelBody}>
          <div className={styles.addModelField}>
            <label className={styles.addModelLabel}>模型 ID（不可修改）</label>
            <Input value={renameTargetId || ''} readOnly disabled />
          </div>
          <div className={styles.addModelField}>
            <label className={styles.addModelLabel}>显示名称</label>
            <Input
              value={renameDraft}
              onChange={e => setRenameDraft(e.target.value)}
              placeholder="例如：GPT Image 2.5（留空则显示模型 ID）"
              onPressEnter={saveRenameModel}
              autoFocus
            />
            <span className={styles.addModelHint}>仅影响界面展示，调用时仍使用上面的模型 ID</span>
          </div>
        </div>
        <div className={styles.addModelFooter}>
          <Button onClick={() => setRenameTargetId(null)} className={styles.addModelGhost}>取消</Button>
          <Button type="primary" onClick={saveRenameModel} className={styles.addModelPrimary}>保存</Button>
        </div>
      </Modal>

      {/* ======== 删除确认 ======== */}
      <Modal
        title={null}
        open={!!deleteTarget}
        onCancel={() => setDeleteTarget(null)}
        footer={null}
        centered
        width={440}
        zIndex={1100}
        className={styles.deleteModal}
      >
        <div className={styles.deleteModalWrap}>
          <div className={styles.deleteModalHead}>
            <div className={styles.deleteModalIcon}><DeleteOutlined /></div>
            <div className={styles.deleteModalText}>
              <div className={styles.deleteModalTitle}>确认删除 API 平台</div>
              <div className={styles.deleteModalSubtitle}>删除后，依赖该平台的生成任务将无法正常工作</div>
            </div>
          </div>
          <div className={styles.deleteModalBody}>
            <div className={styles.delBody}>
              确定要删除 API 平台 <strong>{deleteTarget?.name}</strong> 吗？
            </div>
          </div>
          <div className={styles.deleteModalFooter}>
            <Button onClick={() => setDeleteTarget(null)}>取消</Button>
            <Button danger type="primary" onClick={delProvider}>删除</Button>
          </div>
        </div>
      </Modal>

      {/* ======== 图像/文本能力：全部自动识别，无需手动校准 ======== */}

      {/* 添加自定义模型 */}
      <Modal
        title={null}
        open={addModelOpen}
        onCancel={() => setAddModelOpen(false)}
        footer={null}
        centered
        width={460}
        zIndex={1100}
        className={styles.addModelModal}
      >
        <div className={styles.addModelHead}>
          <div className={styles.addModelIcon}><PlusOutlined /></div>
          <div className={styles.addModelText}>
            <div className={styles.addModelTitle}>添加自定义模型</div>
            <div className={styles.addModelSub}>填写模型 ID 与显示名称，保存后即可在生成时选择</div>
          </div>
        </div>
        <div className={styles.addModelBody}>
          <div className={styles.addModelField}>
            <label className={styles.addModelLabel}>模型 ID<span className={styles.addModelRequired}>*</span></label>
            <Input
              value={newModelId}
              onChange={e => setNewModelId(e.target.value)}
              placeholder="如：deepseek-chat、seedream-4、sora-2"
              onPressEnter={submitAddModel}
            />
            <span className={styles.addModelHint}>服务商接口中的模型标识，必须与接口一致</span>
          </div>
          <div className={styles.addModelField}>
            <label className={styles.addModelLabel}>模型名称</label>
            <Input
              value={newModelName}
              onChange={e => setNewModelName(e.target.value)}
              placeholder="如：DeepSeek 对话模型（留空则使用模型 ID）"
              onPressEnter={submitAddModel}
            />
            <span className={styles.addModelHint}>显示在模型选择列表中的名称，便于辨认</span>
          </div>
        </div>
        <div className={styles.addModelFooter}>
          <Button onClick={() => setAddModelOpen(false)} className={styles.addModelGhost}>取消</Button>
          <Button type="primary" onClick={submitAddModel} className={styles.addModelPrimary}>确认添加</Button>
        </div>
      </Modal>
    </LibraryPage>
  );
};

export default Settings;
