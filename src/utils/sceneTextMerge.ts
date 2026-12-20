/**
 * 分镜文本整合：按「场景 / 角色 / 动作 / 对话 / 旁白」分类合并
 *
 * AI 生成的分镜提示词常见形态：
 *   场景：车厢中部过道，光线充足。
 *   角色：范进
 *   动作：范进警惕环顾四周
 *   对话：范进（内心独白）："怎么全是女生？"
 * 也可能是无标签的整段文字。整合时按分类分别追加（用中文逗号连接），
 * 再按固定顺序重新拼装，避免内容串到错误的分类里。
 */

export const SCENE_SECTION_ORDER = ['场景', '角色', '动作', '对话', '旁白', '镜头', '画面'] as const;
export type SceneSectionKey = typeof SCENE_SECTION_ORDER[number];

const LABEL_PATTERN = /^\s*(场景|角色|动作|对话|旁白|独白|镜头|画面|环境|人物)\s*[:：]\s*(.*)$/;
const LABEL_ALIAS: Record<string, SceneSectionKey> = {
  场景: '场景', 环境: '场景',
  角色: '角色', 人物: '角色',
  动作: '动作',
  对话: '对话',
  旁白: '旁白', 独白: '旁白',
  镜头: '镜头',
  画面: '画面',
};

export interface ParsedSceneSections {
  sections: Partial<Record<SceneSectionKey, string>>;
  /** 无标签时的原始文本 */
  plain: string;
}

export function parseSceneSections(text?: string): ParsedSceneSections {
  const raw = (text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return { sections: {}, plain: '' };
  const lines = raw.split('\n');
  const sections: Partial<Record<SceneSectionKey, string>> = {};
  const plainLines: string[] = [];
  let current: SceneSectionKey | null = null;
  let matchedAny = false;

  for (const line of lines) {
    const m = LABEL_PATTERN.exec(line);
    if (m) {
      matchedAny = true;
      const key = LABEL_ALIAS[m[1]] || '场景';
      const value = (m[2] || '').trim();
      sections[key] = sections[key] ? sections[key] + '，' + value : value;
      current = key;
      continue;
    }
    if (current) {
      const value = line.trim();
      if (value) sections[current] = (sections[current] ? sections[current] + '，' : '') + value;
    } else {
      plainLines.push(line);
    }
  }

  if (!matchedAny) return { sections: {}, plain: raw };
  // 去掉空值
  (Object.keys(sections) as SceneSectionKey[]).forEach(k => {
    if (!sections[k] || !String(sections[k]).trim()) delete sections[k];
  });
  return { sections, plain: plainLines.join('\n').trim() };
}

const appendComma = (a?: string, b?: string): string => {
  const left = (a || '').trim();
  const right = (b || '').trim();
  if (!left) return right;
  if (!right) return left;
  if (left === right) return left;
  if (left.includes(right)) return left;
  if (right.includes(left)) return right;
  return left + '，' + right;
};

/** 按分类合并两段分镜文本，输出规范化文本 */
export function mergeSceneText(a?: string, b?: string): string {
  const pa = parseSceneSections(a);
  const pb = parseSceneSections(b);
  const hasSections = Object.keys(pa.sections).length > 0 || Object.keys(pb.sections).length > 0;
  if (!hasSections) return appendComma(a, b);

  const outSections: Partial<Record<SceneSectionKey, string>> = {};
  SCENE_SECTION_ORDER.forEach(key => {
    const merged = appendComma(pa.sections[key], pb.sections[key]);
    if (merged) outSections[key] = merged;
  });
  // 纯文本部分（无标签）追加到场景末尾，避免丢失
  const plainMerged = appendComma(pa.plain, pb.plain);
  if (plainMerged && outSections['场景']) outSections['场景'] = appendComma(outSections['场景'], plainMerged);
  else if (plainMerged) outSections['场景'] = plainMerged;

  return SCENE_SECTION_ORDER
    .filter(key => outSections[key])
    .map(key => key + '：' + outSections[key])
    .join('\n');
}

/** 取某个分类的合并结果（用于同步 description / 对白等字段） */
export function mergeSceneSection(a: string | undefined, b: string | undefined, key: SceneSectionKey): string {
  const pa = parseSceneSections(a);
  const pb = parseSceneSections(b);
  const merged = appendComma(pa.sections[key], pb.sections[key]);
  if (merged) return merged;
  return appendComma(pa.plain, pb.plain);
}
