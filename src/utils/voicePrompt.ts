/**
 * 音色卡片核心逻辑（纯函数，便于复用与自测）
 *
 * 定位：
 * 1. 音色卡片 = 角色名称 + 音色提示词，仅两段文本；
 * 2. 卡片排列在某项目工作台中即对本项目默认生效，无需选择；
 * 3. 仅作用于「视频提示词推理」：按角色名称与分镜剧情提示词匹配，
 *    命中后把音色提示词一字不改地固定进最终推理结果。
 *
 * 匹配与固定规则与风格库提示词保持一致（原封不动写入）。
 */
import type { VoiceCard, VoicePreset } from '../types';

/** 音色提示词在最终提示词中的固定小节标题 */
export const VOICE_SECTION_TITLE = '【角色音色】';
/** 传给推理模型时的强调标题 */
export const VOICE_SECTION_TITLE_STRICT = '【角色音色提示词 - 必须原封不动写入】';

/** 解析后的音色提示词（进入推理链路的最终形态） */
export interface ResolvedVoicePrompt {
  id: string;
  name: string;
  prompt: string;
}

/**
 * 卡片是否上场（参与推理匹配）。
 * 未设置过该字段的历史卡片默认视为上场，保证旧数据行为不变。
 */
export const isVoiceCardEnabled = (card: Pick<VoiceCard, 'enabled'> | null | undefined): boolean => (
  !!card && card.enabled !== false
);

/** 统计上场卡片数量（用于界面提示） */
export const countEnabledVoiceCards = (cards: VoiceCard[] | undefined | null): number => (
  Array.isArray(cards) ? cards.filter(card => isVoiceCardEnabled(card)).length : 0
);

const LATIN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 .\-_'·]*$/;
const WORD_CHAR_RE = /[a-z0-9]/;

const isWordChar = (ch: string | undefined) => !!ch && WORD_CHAR_RE.test(ch);

/** 判断拉丁名称是否以「词边界」形式出现，避免 Ann 误命中 Anna */
const containsLatinName = (haystackLower: string, needleLower: string): boolean => {
  let from = 0;
  for (;;) {
    const idx = haystackLower.indexOf(needleLower, from);
    if (idx < 0) return false;
    const before = idx > 0 ? haystackLower[idx - 1] : undefined;
    const after = haystackLower[idx + needleLower.length];
    if (!isWordChar(before) && !isWordChar(after)) return true;
    from = idx + 1;
  }
};

/**
 * 名称匹配：分镜剧情提示词中是否出现该角色名称。
 * - 中文名称：直接子串匹配（中文无词边界概念）；
 * - 拉丁名称：忽略大小写 + 词边界匹配。
 */
export const textContainsVoiceName = (text: string, name: string): boolean => {
  const source = (text || '').toLowerCase();
  const target = (name || '').trim().toLowerCase();
  if (!source || !target) return false;
  if (LATIN_NAME_RE.test(target)) return containsLatinName(source, target);
  return source.includes(target);
};

/**
 * 按分镜剧情提示词匹配本项目音色卡片。
 * 只有「已上场 + 名称命中 + 名称与提示词均非空」的卡片会进入推理结果，顺序沿用卡片排列顺序。
 */
export function matchVoiceCards(
  sourceText: string | undefined | null,
  cards: VoiceCard[] | undefined | null,
): ResolvedVoicePrompt[] {
  if (!sourceText || !cards || cards.length === 0) return [];
  const matched: ResolvedVoicePrompt[] = [];
  const seen = new Set<string>();
  for (const card of cards) {
    if (!isVoiceCardEnabled(card)) continue;  // 下场卡片不参与匹配
    const name = (card?.name || '').trim();
    const prompt = (card?.prompt || '').trim();
    if (!name || !prompt) continue;
    const key = card.id || `${name}::${prompt}`;
    if (seen.has(key)) continue;
    if (!textContainsVoiceName(sourceText, name)) continue;
    seen.add(key);
    matched.push({ id: key, name, prompt: card.prompt.trim() });
  }
  return matched;
}

/** 生成用于提示词注入的音色小节文本 */
export function buildVoicePromptBlock(
  voices: ResolvedVoicePrompt[],
  title: string = VOICE_SECTION_TITLE,
): string {
  return `${title}\n${voices.map(v => `${v.name}：${v.prompt}`).join('\n')}`;
}

/**
 * 归一化用于「是否已写入」的比对：仅折叠空白与忽略大小写，
 * 不改变任何文字内容，从而既能容忍模型排版差异，又能保证逐字一致。
 */
export const normalizeForVoiceCompare = (text: string): string =>
  (text || '').replace(/\s+/g, '').toLowerCase();

/**
 * 兜底固定：确保每条命中的音色提示词都逐字出现在最终提示词中。
 * 模型已原样写入则不改动；缺失时在末尾补一个【角色音色】小节（内容取自卡片原文）。
 */
export function ensureVoicePromptsInResult(
  result: string,
  voices: ResolvedVoicePrompt[],
): string {
  const base = (result || '').replace(/\r\n/g, '\n');
  if (voices.length === 0) return base;
  const flat = normalizeForVoiceCompare(base);
  const missing = voices.filter(v => !flat.includes(normalizeForVoiceCompare(v.prompt)));
  if (missing.length === 0) return base;
  const block = buildVoicePromptBlock(missing);
  const trimmed = base.replace(/\s+$/, '');
  return trimmed ? `${trimmed}\n\n${block}` : block;
}

/** 该音色提示词是否已逐字存在于文本中（用于界面提示） */
export const isVoicePromptIncluded = (text: string, prompt: string): boolean => {
  const target = normalizeForVoiceCompare(prompt);
  if (!target) return false;
  return normalizeForVoiceCompare(text).includes(target);
};

/** 生成一张新的项目音色卡片 */
export function createVoiceCard(name: string, prompt: string): VoiceCard {
  const now = new Date();
  return {
    id: (globalThis.crypto?.randomUUID?.() as string) || `voice_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    name: name.trim(),
    prompt: prompt.trim(),
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
}

/** 生成一条全局音色历史记录（可由项目卡片派生） */
export function createVoicePreset(
  name: string,
  prompt: string,
  sourceProjectName?: string,
): VoicePreset {
  const now = new Date();
  return {
    id: (globalThis.crypto?.randomUUID?.() as string) || `preset_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    name: name.trim(),
    prompt: prompt.trim(),
    sourceProjectName: sourceProjectName?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
  };
}

/** 读取持久化数据时的字段清洗（容忍历史脏数据） */
export function sanitizeVoiceCards(value: unknown): VoiceCard[] {
  if (!Array.isArray(value)) return [];
  const list: VoiceCard[] = [];
  value.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const raw = item as Partial<VoiceCard>;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
    if (!name && !prompt) return;
    list.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : createVoiceCard(name, prompt).id,
      name,
      prompt,
      enabled: raw.enabled === false ? false : true,
      createdAt: raw.createdAt ? new Date(raw.createdAt as any) : new Date(),
      updatedAt: raw.updatedAt ? new Date(raw.updatedAt as any) : undefined,
    });
  });
  return list;
}

/** 全局历史记录清洗 */
export function sanitizeVoicePresets(value: unknown): VoicePreset[] {
  if (!Array.isArray(value)) return [];
  const list: VoicePreset[] = [];
  value.forEach((item) => {
    if (!item || typeof item !== 'object') return;
    const raw = item as Partial<VoicePreset>;
    const name = typeof raw.name === 'string' ? raw.name.trim() : '';
    const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
    if (!name && !prompt) return;
    list.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : createVoicePreset(name, prompt).id,
      name,
      prompt,
      sourceProjectName: typeof raw.sourceProjectName === 'string' && raw.sourceProjectName.trim()
        ? raw.sourceProjectName.trim()
        : undefined,
      createdAt: raw.createdAt ? new Date(raw.createdAt as any) : new Date(),
      updatedAt: raw.updatedAt ? new Date(raw.updatedAt as any) : undefined,
    });
  });
  return list;
}

/** 时间展示（兼容 Date / 字符串 / 时间戳） */
export function formatVoiceDate(value: Date | string | number | undefined | null): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 判断全局历史中是否已存在同名同提示词的记录（避免重复保存） */
export function hasSameVoicePreset(
  presets: VoicePreset[],
  name: string,
  prompt: string,
): boolean {
  const n = (name || '').trim();
  const p = (prompt || '').trim();
  if (!n || !p) return false;
  return presets.some(item => item.name.trim() === n && item.prompt.trim() === p);
}
