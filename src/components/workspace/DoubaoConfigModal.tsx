/**
 * 豆包配置弹窗
 * ------------------------------------------------------------------
 * 与 API 平台的视频模型选择器完全解耦，这里只管豆包这一套：
 *   · 多开账号：账号卡片（打开网站登录 / 检测 / 删除），登录态存在各自的浏览器 profile 里
 *   · 模型：Seedance 2.5 / 2.5 Flash / 2.0 / 2.0 Fast / 2.0 Mini（+ 自定义 use_model）
 *   · 参数：比例 / 时长（按模型区间）/ 清晰度 / 参考图上限 / 轮询超时
 *   · 高级：模型标识覆盖
 *
 * 具体某个分镜用哪个账号，不在这里选 —— 在预览区任务卡右上角的账号选择器里选。
 */
import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Modal, Input, InputNumber, Tooltip, Tag, Collapse } from 'antd';
import { Select } from '../common/GlassSelect';
import { CardSelection, GlassChoiceGroup, Button, Switch } from '../common/LiquidGlass';
import { appMessage as message } from '../../utils/antdApp';
import {
  DOUBAO_VIDEO_MODELS, DOUBAO_CUSTOM_MODEL, DOUBAO_RATIOS,
  DEFAULT_DOUBAO_CONFIG, type DoubaoConfig,
  getDoubaoConfig, saveDoubaoConfig, normalizeDoubaoParams,
  resolveDoubaoModelId, doubaoModelLabel, currentDoubaoModel,
} from '../../services/doubaoConfig';
import {
  type DoubaoAccount,
  listDoubaoAccounts, createDoubaoAccount, updateDoubaoAccount, removeDoubaoAccount,
} from '../../services/doubaoAccounts';
import { dropSceneAccountsOf } from '../../services/doubaoSceneAccounts';
import {
  verifyDoubaoAccount, removeDoubaoAccountDir, probeDoubaoModels,
  openDoubaoAccountSite, stopAccountWatcher, fetchDoubaoAccountQuota,
} from '../../services/doubaoCanvasVideo';
import styles from './DoubaoConfigModal.module.css';

interface DoubaoConfigModalProps {
  open: boolean;
  onClose: () => void;
  onSaved?: (config: DoubaoConfig) => void;
}

const DoubaoConfigModal: React.FC<DoubaoConfigModalProps> = ({ open, onClose, onSaved }) => {
  const [config, setConfig] = useState<DoubaoConfig>(() => getDoubaoConfig());
  const [accounts, setAccounts] = useState<DoubaoAccount[]>(() => listDoubaoAccounts());
  const [newAccountName, setNewAccountName] = useState('');
  const [accountBusy, setAccountBusy] = useState<string>('');
  const [quotaMap, setQuotaMap] = useState<Record<string, string>>({});
  const [probeResults, setProbeResults] = useState<Array<{
    model: string;
    verdict: 'ok' | 'no-entitlement' | 'blocked' | 'unknown';
    detail: string;
    genCode: number | null;
    taskStatus: number | null;
  }>>([]);
  const [probing, setProbing] = useState(false);

  useEffect(() => {
    if (!open) return;
    setConfig(getDoubaoConfig());
    setAccounts(listDoubaoAccounts());
  }, [open]);

  // 关弹窗时停掉登录态探测（浏览器窗口保留，用户自己关）
  useEffect(() => () => {
    listDoubaoAccounts().forEach((item) => stopAccountWatcher(item.id));
  }, []);

  const model = currentDoubaoModel(config);
  const isCustom = config.modelKey === DOUBAO_CUSTOM_MODEL;
  const effectiveModelId = resolveDoubaoModelId(config);
  const refreshAccounts = () => setAccounts(listDoubaoAccounts());
  const patch = (next: Partial<DoubaoConfig>) => setConfig((prev) => normalizeDoubaoParams({ ...prev, ...next }));

  const handleAddAccount = () => {
    const name = newAccountName.trim() || `豆包账号${accounts.length + 1}`;
    const account = createDoubaoAccount(name);
    setNewAccountName('');
    refreshAccounts();
    patch({ accountId: account.id });
    message.success(`已创建账号「${account.name}」，点「打开网站」在弹出的窗口里登录豆包`);
  };

  const handleOpenSite = async (account: DoubaoAccount) => {
    if (accountBusy) return;
    setAccountBusy(account.id);
    try {
      const result = await openDoubaoAccountSite(account.id, () => {
        updateDoubaoAccount(account.id, { lastLoginAt: Date.now() });
        refreshAccounts();
        message.success(`「${account.name}」检测到登录态，已记住（窗口保持打开，可自己关）`);
      });
      if (result.ok) message.info(result.detail);
      else message.warning(result.detail);
    } catch (e: any) {
      message.error('打开网站失败：' + (e?.message || e));
    } finally {
      setAccountBusy('');
    }
  };

  const handleAccountVerify = async (account: DoubaoAccount) => {
    if (accountBusy) return;
    setAccountBusy(account.id);
    try {
      const result = await verifyDoubaoAccount(account.id);
      if (result.ok) {
        updateDoubaoAccount(account.id, { lastLoginAt: Date.now() });
        refreshAccounts();
        message.success(`${account.name}：${result.detail}`);
      } else {
        message.warning(`${account.name}：${result.detail}`);
      }
    } catch (e: any) {
      message.error('账号检测失败：' + (e?.message || e));
    } finally {
      setAccountBusy('');
    }
  };

  const handleQuota = async (account: DoubaoAccount) => {
    if (accountBusy) return;
    setAccountBusy(account.id);
    try {
      const quota = await fetchDoubaoAccountQuota(account.id);
      setQuotaMap((prev) => ({ ...prev, [account.id]: quota.detail }));
      if (quota.ok && (quota.activeSubscription || quota.incentiveLeft > 0 || quota.resetCards > 0)) {
        message.success(`${account.name}：${quota.detail}`);
      } else {
        message.warning(`${account.name}：${quota.detail}（这个账号当前没有可用额度/权益，生成会被服务端判 gen_task_info.code=3）`);
      }
    } catch (e: any) {
      message.error('查额度失败：' + (e?.message || e));
    } finally {
      setAccountBusy('');
    }
  };

  const handleAccountDelete = async (account: DoubaoAccount) => {
    if (accountBusy) return;
    setAccountBusy(account.id);
    try {
      stopAccountWatcher(account.id);
      await removeDoubaoAccountDir(account.id);
      removeDoubaoAccount(account.id);
      dropSceneAccountsOf(account.id);
      if (config.accountId === account.id) patch({ accountId: '' });
      refreshAccounts();
      message.success(`已删除账号「${account.name}」（登录态与分镜绑定一并清除）`);
    } catch (e: any) {
      message.error('删除账号失败：' + (e?.message || e));
    } finally {
      setAccountBusy('');
    }
  };

  const handleProbeModels = async () => {
    if (probing) return;
    if (!config.accountId) { message.warning('先点选一个账号卡片，再探测'); return; }
    setProbing(true);
    setProbeResults([]);
    try {
      const current = config.modelKey === DOUBAO_CUSTOM_MODEL ? config.customModel.trim() : config.modelKey;
      const models = Array.from(new Set([
        current,
        'seedance_v2.0',
        'seedance_v2.0_fast',
        'seedance_v2.0_mini',
      ].filter(Boolean)));
      const results = await probeDoubaoModels(config.accountId, models);
      setProbeResults(results.map((item) => ({
        model: item.model,
        verdict: item.verdict,
        detail: item.detail,
        genCode: item.genCode,
        taskStatus: item.taskStatus,
      })));
      const ok = results.filter((item) => item.verdict === 'ok');
      if (ok.length) message.success(`探测完成：${ok.map((item) => item.model).join(' / ')} 可用`);
      else message.warning('探测完成：这几个 model 都没有被受理，看下方明细');
    } catch (e: any) {
      message.error('探测失败：' + (e?.message || e));
    } finally {
      setProbing(false);
    }
  };

  const handleSave = () => {
    const saved = saveDoubaoConfig(config);
    onSaved?.(saved);
    message.success(saved.enabled
      ? `已保存：生成视频走豆包（${doubaoModelLabel(resolveDoubaoModelId(saved))} · ${saved.duration}s · ${saved.resolution || '默认清晰度'}）`
      : '已保存豆包配置（当前未启用豆包通道）');
    onClose();
  };

  const durationOptions = model
    ? Array.from({ length: Math.max(0, model.maxDuration - model.minDuration + 1) }, (_, i) => model.minDuration + i)
    : [];
  const resolutionOptions = (model ? model.resolutions : ['720p', '1080p']).map((r) => ({
    label: r === '1080p' ? '1080p（高码率，可能需要订阅）' : r,
    value: r,
  }));
  resolutionOptions.unshift({ label: '不传（用豆包默认）', value: '' });

  const activeAccount = useMemo(
    () => accounts.find((item) => item.id === config.accountId) || null,
    [accounts, config.accountId],
  );

  return (
    <Modal
      title={null}
      open={open}
      onCancel={onClose}
      footer={null}
      width={700}
      centered
      className={styles.modal}
    >
      <div className={styles.head}>
        <span className={styles.headIcon}>🎬</span>
        <div>
          <div className={styles.headTitle}>豆包配置</div>
          <div className={styles.headSub}>豆包内置视频通道 · 与 API 视频模型选择器互不影响</div>
        </div>
        <div className={styles.headSwitch}>
          <span className={styles.switchLabel} data-choice-caption="">用于生成</span>
          <Switch aria-label="用于生成" size="small" checked={config.enabled} onChange={(checked) => patch({ enabled: checked })} />
        </div>
      </div>

      <div className={styles.body}>
        <section className={styles.section}>
          <div className={styles.sectionTitle}>
            <span className={styles.sectionDot} />
            多开账号
            {activeAccount
              ? <Tag color="blue">{activeAccount.name}</Tag>
              : <Tag>未设默认</Tag>}
            <Tooltip title="每个账号一个独立浏览器配置目录，登录态存在目录里；具体某个分镜用哪个账号，在预览区顶部「账号」胶囊或任务卡右上角选。">
              <span className={styles.help}>怎么用？</span>
            </Tooltip>
          </div>

          <GlassChoiceGroup label="探测用账号" value={config.accountId} className={styles.accountGrid}>
            {accounts.length === 0 && (
              <div className={styles.accountEmpty}>
                还没有账号：在下面输入名字点「添加账号」，再点卡片里的「打开网站」登录豆包。
              </div>
            )}
            {accounts.map((account) => {
              const active = config.accountId === account.id;
              const busy = accountBusy === account.id;
              return (
                <div
                  key={account.id}
                  className={`${styles.accountCard} ${active ? styles.accountCardActive : ''}`}
                  aria-current={active ? true : undefined}
                  onClick={() => patch({ accountId: account.id })}
                  title="点卡片设为「探测用账号」"
                >
                  {active && <CardSelection />}
                  <span className={styles.accountAvatar}>{String(account.name || '豆').slice(0, 1)}</span>
                  <div className={styles.accountCardBody}>
                    <div className={styles.accountCardHead}>
                      <span className={`${styles.accountDot} ${account.lastLoginAt ? styles.accountDotOn : ''}`} />
                      <span className={styles.accountCardName}>{account.name}</span>
                      {active && <span className={styles.accountBadge}>探测用</span>}
                    </div>
                    <div className={styles.accountCardState}>
                      {account.lastLoginAt
                        ? `已登录 · ${new Date(account.lastLoginAt).toLocaleString()}`
                        : '未登录'}
                    </div>
                    {quotaMap[account.id] && (
                      <div className={styles.accountCardQuota}>{quotaMap[account.id]}</div>
                    )}
                  </div>
                  <div className={styles.accountCardActions} onClick={(e) => e.stopPropagation()}>
                    <Button size="small" type="primary" ghost loading={busy} onClick={() => handleOpenSite(account)}>
                      打开网站
                    </Button>
                    <Button size="small" loading={busy} onClick={() => handleAccountVerify(account)}>检测</Button>
                    <Button size="small" loading={busy} onClick={() => handleQuota(account)}>额度</Button>
                    <Button size="small" danger disabled={busy} onClick={() => handleAccountDelete(account)}>删除</Button>
                  </div>
                </div>
              );
            })}
          </GlassChoiceGroup>

          <div className={styles.btnRow}>
            <Input
              size="small"
              style={{ maxWidth: 200 }}
              value={newAccountName}
              onChange={(e) => setNewAccountName(e.target.value)}
              placeholder="账号备注名，如 豆包A"
            />
            <Button size="small" onClick={handleAddAccount}>添加账号</Button>
          </div>
          <div className={styles.hint}>
            「打开网站」会弹出该账号的浏览器窗口，登录完成后窗口不会自动关闭；检测到登录态会自动记住。
            点卡片 = 选一个账号用于「探测模型可用性」；真正生成时以每个分镜顶部「账号」选择为准。
          </div>
        </section>

        <section className={styles.section}>
          <div className={styles.sectionTitle}><span className={styles.sectionDot} />模型</div>
          <div className={styles.field}>
            <label className={styles.label}>视频模型</label>
            <Select
              label="视频模型"
              size="small"
              className={styles.select}
              value={config.modelKey}
              onChange={(value) => patch({ modelKey: value })}
              options={[
                ...DOUBAO_VIDEO_MODELS.map((item) => ({
                  label: `${item.label}${item.vip ? '（需订阅）' : ''}`,
                  value: item.key,
                })),
                { label: '自定义 model 标识…', value: DOUBAO_CUSTOM_MODEL },
              ]}
            />
            <span className={styles.fieldHint}>
              {model
                ? `${model.minDuration}–${model.maxDuration} 秒 · ${model.resolutions.join(' / ')}${model.hint ? ` · ${model.hint}` : ''}`
                : '自定义 use_model，参数不受模型限制'}
            </span>
          </div>
          {isCustom && (
            <div className={styles.field}>
              <label className={styles.label}>use_model</label>
              <Input
                size="small"
                className={styles.select}
                value={config.customModel}
                onChange={(e) => patch({ customModel: e.target.value })}
                placeholder="例如 seedance_v2.0"
              />
            </div>
          )}
          <div className={styles.hint}>
            实际提交 <code className={styles.code}>operation.use_model</code> = <code className={styles.code}>{effectiveModelId || '(空)'}</code>
            {model?.vip ? ' · ⚠ 该模型需要豆包订阅，否则服务端会在生成阶段拒绝（gen_task_info.code=3）' : ''}
          </div>
          <div className={styles.btnRow}>
            <Button size="small" loading={probing} disabled={probing} onClick={handleProbeModels}>
              探测模型可用性
            </Button>
            <span className={styles.hint} style={{ marginTop: 0 }}>
              用默认账号逐个试一遍（5 秒短片）：能分辨是 model 标识写错，还是账号没权益/额度
            </span>
          </div>
          {probeResults.length > 0 && (
            <div className={styles.probeList}>
              {probeResults.map((item) => (
                <div key={item.model} className={styles.probeRow}>
                  <span className={styles.probeModel}>{item.model}</span>
                  <Tag color={item.verdict === 'ok' ? 'green' : item.verdict === 'no-entitlement' ? 'orange' : 'red'}>
                    {item.verdict === 'ok' ? '可用' : item.verdict === 'no-entitlement' ? '权益不足' : '未受理'}
                  </Tag>
                  <span className={styles.probeDetail}>
                    {item.detail}
                    {item.genCode !== null ? ` · gen_code=${item.genCode}` : ''}
                    {item.taskStatus ? ` · task=${item.taskStatus}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className={styles.section}>
          <div className={styles.sectionTitle}><span className={styles.sectionDot} />生成参数</div>
          <div className={styles.grid}>
            <div className={styles.field}>
              <label className={styles.label}>画面比例</label>
              <Select
                label="画面比例"
                size="small"
                className={styles.select}
                value={config.ratio}
                onChange={(value) => patch({ ratio: value })}
                options={DOUBAO_RATIOS.map((ratio) => ({ label: ratio === 'auto' ? 'auto（跟随内容）' : ratio, value: ratio }))}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>时长（秒）</label>
              {model ? (
                <Select
                  label="时长"
                  size="small"
                  className={styles.select}
                  value={config.duration}
                  onChange={(value) => patch({ duration: Number(value) })}
                  options={durationOptions.map((d) => ({ label: `${d} 秒`, value: d }))}
                />
              ) : (
                <InputNumber
                  size="small"
                  className={styles.select}
                  min={1}
                  max={60}
                  value={config.duration}
                  onChange={(value) => patch({ duration: Number(value ?? 5) })}
                />
              )}
              <span className={styles.fieldHint}>{model ? `该模型支持 ${model.minDuration}–${model.maxDuration} 秒` : '1–60 秒'}</span>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>清晰度</label>
              <Select
                label="清晰度"
                size="small"
                className={styles.select}
                value={config.resolution}
                onChange={(value) => patch({ resolution: value })}
                options={resolutionOptions}
              />
              <span className={styles.fieldHint}>{model ? `仅支持 ${model.resolutions.join(' / ')}` : '按接口实际支持项'}</span>
            </div>
            <div className={styles.field}>
              <label className={styles.label}>参考图上限</label>
              <InputNumber
                size="small"
                className={styles.select}
                min={0}
                max={20}
                value={config.maxImages}
                onChange={(value) => patch({ maxImages: Number(value ?? DEFAULT_DOUBAO_CONFIG.maxImages) })}
              />
            </div>
            <div className={styles.field}>
              <label className={styles.label}>单条超时（秒）</label>
              <InputNumber
                size="small"
                className={styles.select}
                min={60}
                max={3600}
                step={60}
                value={config.timeoutSec}
                onChange={(value) => patch({ timeoutSec: Number(value ?? DEFAULT_DOUBAO_CONFIG.timeoutSec) })}
              />
            </div>
          </div>
          <div className={styles.hint}>
            切模型时时长自动夹到该模型区间，清晰度不支持会自动落到可用值。
            比例决定画布节点尺寸（auto 按竖屏兜底，实际由 video_param.ratio 决定）；超时只影响轮询。
          </div>
        </section>

        <section className={styles.section}>
          <div className={styles.sectionTitle}><span className={styles.sectionDot} />高级</div>
          <Collapse
            ghost
            items={[{
              key: 'overrides',
              label: <span className={styles.collapseLabel}>模型标识映射（use_model 覆盖）</span>,
              children: (
                <div className={styles.overrideList}>
                  {DOUBAO_VIDEO_MODELS.map((item) => (
                    <div key={item.key} className={styles.overrideRow}>
                      <span className={styles.overrideName}>{item.label}</span>
                      <Input
                        size="small"
                        value={config.modelOverrides?.[item.key] ?? ''}
                        placeholder={item.key}
                        onChange={(e) => patch({
                          modelOverrides: { ...(config.modelOverrides || {}), [item.key]: e.target.value },
                        })}
                      />
                    </div>
                  ))}
                  <div className={styles.hint}>
                    留空 = 用默认值（即豆包下发的 option_key）。豆包上新模型时，重新抓一次
                    <code className={styles.code}>alice/slot/action_bar_v3/get_item_conf</code>，把新的 option_key 填进来即可。
                  </div>
                </div>
              ),
            }]}
          />
        </section>
      </div>

      <div className={styles.footer}>
        <Button onClick={onClose}>取消</Button>
        <Button type="primary" onClick={handleSave}>保存</Button>
      </div>
    </Modal>
  );
};

export default DoubaoConfigModal;
