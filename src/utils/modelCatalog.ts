/**
 * 跨平台模型目录
 *
 * 目的：不再要求用户先选 API 平台，再在该平台内选模型。
 * 这里把所有已启用平台的模型按「推理(text) / 图像(image) / 视频(video)」归类，
 * 下拉项按平台分组展示，选中后按 providerId::modelId 精确定位所属平台。
 */
import type { ApiProvider, ModelCategory } from '../types';

export interface CatalogModelOption {
  /** 展示名（suffix 用于同名模型区分平台） */
  label: string;
  /** providerId::modelId */
  value: string;
  providerId: string;
  providerName: string;
  modelId: string;
}

export interface CatalogGroup {
  label: string;
  options: CatalogModelOption[];
}

/** 组合选择值：providerId::modelId */
export const toModelValue = (providerId: string, modelId: string): string => `${providerId}::${modelId}`;

/** 解析选择值 */
export function parseModelValue(value?: string | null): { providerId?: string; modelId?: string } {
  const raw = String(value || '');
  if (!raw) return {};
  const idx = raw.indexOf('::');
  if (idx < 0) return { modelId: raw };
  return { providerId: raw.slice(0, idx), modelId: raw.slice(idx + 2) };
}

const enabled = (providers: ApiProvider[]) => providers.filter(p => p.enabled !== false);

/**
 * 构建某个分类下的模型下拉分组（按平台分组）。
 * @param categories 该分类接受的模型类别；other 默认也纳入
 */
export function buildModelGroups(
  providers: ApiProvider[],
  categories: ModelCategory[],
  options?: { includeOther?: boolean },
): CatalogGroup[] {
  const includeOther = options?.includeOther !== false;
  const groups: CatalogGroup[] = [];
  enabled(providers).forEach((provider) => {
    const items: CatalogModelOption[] = [];
    provider.models.forEach((model) => {
      const matched = categories.includes(model.category) || (includeOther && model.category === 'other');
      if (!matched) return;
      items.push({
        label: model.name || model.id,
        value: toModelValue(provider.id, model.id),
        providerId: provider.id,
        providerName: provider.name,
        modelId: model.id,
      });
    });
    if (items.length > 0) groups.push({ label: provider.name, options: items });
  });
  return groups;
}

/** 统计某分类下所有平台的模型数量 */
export function countModels(providers: ApiProvider[], categories: ModelCategory[]): number {
  let count = 0;
  enabled(providers).forEach((provider) => {
    provider.models.forEach((model) => {
      if (categories.includes(model.category) || model.category === 'other') count += 1;
    });
  });
  return count;
}

/**
 * 查找模型所属平台：
 * 1) 优先使用已记录的 providerId（同一次选择时保存，能区分同名模型）
 * 2) 否则在所有平台中按模型 ID 查找（取第一个匹配）
 */
export function findProviderForModel(
  providers: ApiProvider[],
  modelId?: string,
  preferredProviderId?: string,
): ApiProvider | undefined {
  if (!modelId) return undefined;
  const list = enabled(providers);
  if (preferredProviderId) {
    const preferred = list.find(p => p.id === preferredProviderId && p.models.some(m => m.id === modelId));
    if (preferred) return preferred;
  }
  return list.find(p => p.models.some(m => m.id === modelId));
}

/** 生成某模型的下拉值（依据已记录的 providerId 或自动查找） */
export function toSelectedModelValue(
  providers: ApiProvider[],
  modelId: string | undefined,
  preferredProviderId?: string,
): string | undefined {
  if (!modelId) return undefined;
  const provider = findProviderForModel(providers, modelId, preferredProviderId);
  return provider ? toModelValue(provider.id, modelId) : modelId;
}

/** 下拉项的说明文字（供展示「来自 xx 平台」） */
export function describeModelSource(providers: ApiProvider[], modelId?: string, preferredProviderId?: string): string {
  const provider = findProviderForModel(providers, modelId, preferredProviderId);
  return provider ? provider.name : '';
}
