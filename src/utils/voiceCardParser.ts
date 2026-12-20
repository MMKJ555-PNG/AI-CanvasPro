/**
 * 音色角色卡解析（强兼容）
 *
 * AI 输出可能是：标准 JSON 数组、带代码块围栏的 JSON、被截断的 JSON、
 * 对象包裹的数组、或干脆是「角色：xx / 音色：xx」的纯文本。
 * 这里按多级策略尽量解析出 { name, prompt } 列表。
 */

export interface ParsedVoiceCard {
  name: string;
  prompt: string;
}

const normalize = (text: string): string => (text || '')
  .replace(/\r\n/g, '\n')
  .replace(/[\u201c\u201d]/g, '"')
  .replace(/[\u2018\u2019]/g, "'")
  .replace(/\uff1a/g, ':')
  .replace(/\uff5b/g, '{')
  .replace(/\uff5d/g, '}')
  .replace(/\uff3b/g, '[')
  .replace(/\uff3d/g, ']');

const FENCE = /\x60\x60\x60[a-zA-Z]*\n?/g;
const stripFences = (text: string): string => text
  .replace(FENCE, '')
  .replace(/\x60\x60\x60/g, '');

const pick = (obj: any): ParsedVoiceCard | null => {
  if (!obj || typeof obj !== 'object') return null;
  const name = String(
    obj.name ?? obj.roleName ?? obj.characterName ?? obj.character ?? obj.角色 ?? obj.角色名 ?? obj.人物 ?? '',
  ).trim();
  const prompt = String(
    obj.prompt ?? obj.voicePrompt ?? obj.voice ?? obj.音色 ?? obj.音色提示词 ?? obj.description ?? obj.desc ?? '',
  ).trim();
  if (!name || !prompt) return null;
  return { name, prompt };
};

const collectFrom = (value: any, out: ParsedVoiceCard[]): void => {
  if (!value) return;
  if (Array.isArray(value)) {
    value.forEach(item => collectFrom(item, out));
    return;
  }
  if (typeof value === 'object') {
    const hit = pick(value);
    if (hit) { out.push(hit); return; }
    Object.values(value).forEach(v => collectFrom(v, out));
  }
};

/** 逐对象扫描：即使数组被截断，也能救回前面的完整对象 */
const scanObjects = (text: string): ParsedVoiceCard[] => {
  const out: ParsedVoiceCard[] = [];
  const regex = /\{[^{}]*\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    try {
      const hit = pick(JSON.parse(match[0]));
      if (hit) out.push(hit);
    } catch {
      // 忽略单个坏对象
    }
  }
  return out;
};

/** 纯文本兜底：「角色：xxx」+「音色：xxx」成对出现 */
const parsePlainText = (text: string): ParsedVoiceCard[] => {
  const out: ParsedVoiceCard[] = [];
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  let pendingName = '';
  for (const line of lines) {
    const nameMatch = /^(?:[-*\d.\s]*)?(?:角色(?:名称|名)?|人物|姓名)\s*[:=]\s*(.+)$/.exec(line);
    if (nameMatch) { pendingName = nameMatch[1].replace(/^["'\s]+|["'\s]+$/g, '').trim(); continue; }
    const promptMatch = /^(?:[-*\d.\s]*)?(?:音色(?:提示词)?|声音|声线|配音)\s*[:=]\s*(.+)$/.exec(line);
    if (promptMatch && pendingName) {
      const prompt = promptMatch[1].replace(/^["'\s]+|["'\s]+$/g, '').trim();
      if (prompt) out.push({ name: pendingName, prompt });
      pendingName = '';
    }
  }
  return out;
};

/** 括号修复：截断的 JSON 补全后方可解析 */
const balance = (text: string): string => {
  let inString = false;
  let escaped = false;
  const stack: string[] = [];
  for (const ch of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  let out = text;
  if (inString) out += '"';
  for (let i = stack.length - 1; i >= 0; i -= 1) out += stack[i] === '{' ? '}' : ']';
  return out;
};

const dedupe = (list: ParsedVoiceCard[]): ParsedVoiceCard[] => {
  const seen = new Set<string>();
  const out: ParsedVoiceCard[] = [];
  list.forEach(item => {
    const key = item.name + '::' + item.prompt;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  });
  return out;
};

export function parseVoiceCards(raw: string): ParsedVoiceCard[] {
  const text = stripFences(normalize(raw));
  if (!text.trim()) return [];

  try {
    const direct = JSON.parse(text.trim());
    const out: ParsedVoiceCard[] = [];
    collectFrom(direct, out);
    if (out.length) return dedupe(out);
  } catch { /* next */ }

  const start = text.search(/[[{]/);
  if (start >= 0) {
    const slice = text.slice(start);
    try {
      const parsed = JSON.parse(slice);
      const out: ParsedVoiceCard[] = [];
      collectFrom(parsed, out);
      if (out.length) return dedupe(out);
    } catch { /* next */ }
    try {
      const parsed = JSON.parse(balance(slice));
      const out: ParsedVoiceCard[] = [];
      collectFrom(parsed, out);
      if (out.length) return dedupe(out);
    } catch { /* next */ }
  }

  const scanned = scanObjects(text);
  if (scanned.length) return dedupe(scanned);

  return dedupe(parsePlainText(text));
}
