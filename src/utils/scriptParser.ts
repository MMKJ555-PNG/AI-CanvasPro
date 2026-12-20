/**
 * 超强通用脚本解析器
 *
 * 设计目标：兼容市面上大多数 AI 模型输出的脚本格式，最大限度降低解析错误率。
 * 支持格式（自动识别，优先级从上到下）：
 *  0. JSON 数组（含修复常见错误）
 *  1. Markdown / 文本标记格式：【分镜 N】/ 第N镜 / 分镜N / ShotN / 【镜头 N】
 *  2. 编号列表：1. / 一、/ （1）/ ①
 *  3. 键值对字段（中文：角色: / 场景: / 对白: / 动作: / 旁白: 等，支持中英文冒号）
 *  4. JSON 对象数组（{...}{...} 逐个提取）
 *  5. 单场景全文（无分镜标记，整段归为一个场景）
 *
 * 导出：ScriptParseResult（含 scenes 与是否解析成功的提示语）
 */

import type { Scene } from '../types';

export interface ParsedScriptScene {
  order?: number;
  sceneDescription?: string;
  actionDescription?: string;
  character?: string;
  dialogue?: string;
  narration?: string;
}

export interface ScriptParseResult {
  success: boolean;
  scenes: ParsedScriptScene[];
  message: string; // 失败时的提示
}

// 字段别名映射：不同模型对同一字段的命名差异较大
const SCENE_FIELD_MAP: Array<[string, string]> = [
  ['场景描述', 'sceneDescription'],
  ['场景', 'sceneDescription'],
  ['地点', 'sceneDescription'],
  ['sceneDescription', 'sceneDescription'],
  ['scene_description', 'sceneDescription'],
  ['scene', 'sceneDescription'],
  ['动作描述', 'actionDescription'],
  ['动作', 'actionDescription'],
  ['actionDescription', 'actionDescription'],
  ['action_description', 'actionDescription'],
  ['action', 'actionDescription'],
  ['角色', 'character'],
  ['人物', 'character'],
  ['character', 'character'],
  ['characters', 'character'],
  ['对白', 'dialogue'],
  ['对话', 'dialogue'],
  ['台词', 'dialogue'],
  ['dialogue', 'dialogue'],
  ['旁白', 'narration'],
  ['解说', 'narration'],
  ['narration', 'narration'],
  ['分镜序号', 'order'],
  ['序号', 'order'],
  ['order', 'order'],
];

const NORMALIZE = (s: string) => s.replace(/\s+/g, '').replace(/[：:]/g, '').trim().toLowerCase();

/**
 * 从一行文本中提取"键：值"字段（兼容中英文冒号、全角空格）
 */
function extractKeyValue(line: string): { key: string; value: string } | null {
  // 支持 "- 场景：xxx" / "* 场景：xxx" 前缀（markdown 列表）
  const m = line.match(/^\s*(?:[-*•]\s*)?([\u4e00-\u9fa5A-Za-z_]+)[：:]\s*(.*)$/);
  if (!m) return null;
  return { key: m[1].trim(), value: m[2].trim() };
}

/**
 * 判断一行是否是分镜/镜头分隔标记
 */
function isSceneBoundary(line: string): boolean {
  const t = line.trim();
  // 【分镜 1】【镜头1】[场景1] 第1镜 分镜1: 镜头一 Shot 1 Scene 1
  if (/^【?\s*(分镜|镜头|场景|第[一二三四五六七八九十百\d]+镜|镜)\s*[\d一二三四五六七八九十百]+[】:]?\s*$/i.test(t)) return true;
  if (/^\[?\s*(分镜|镜头)\s*[\d]+[\]:]?\s*$/i.test(t)) return true;
  if (/^(分镜|镜头|scene|shot)\s*[\d]+[\s:：-]*$/i.test(t)) return true;
  // "镜头1"、"分镜1-1"
  if (/^(分镜|镜头|scene|shot)\s*[\d]+(-\d+)?\s*$/i.test(t)) return true;
  return false;
}

function isNumberedBoundary(line: string): boolean {
  const t = line.trim();
  if (/^\d+[\.、．)]\s*$/.test(t)) return true;
  if (/^[一二三四五六七八九十]+[、．.]\s*$/.test(t)) return true;
  if (/^[（(]\d+[）)]\s*$/.test(t)) return true;
  return false;
}

/**
 * 安全字符串化：把 JSON 中任意类型的字段值转为可读文本
 * - 字符串/数字/布尔 → 直接转字符串
 * - 数组（如对白列表 [{text:'..'},...]）→ 逐元素提取后拼接
 * - 对象 → 优先取 text/content/value/dialogue 等常用字段，否则 JSON 序列化
 * 关键：绝不产生 "[object Object]" 乱码
 */
function valueToString(v: unknown, fallbackKey = ''): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) {
    return v
      .map(item => {
        if (typeof item === 'string') return item;
        if (item && typeof item === 'object') return valueToString(item);
        return String(item ?? '');
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    // 常见嵌套字段优先（文本类 / 名称类）
    for (const key of ['text', 'content', 'value', 'dialogue', '台词', '对白', 'content_text', 'message', 'name', '角色', 'character', 'name_en']) {
      if (obj[key] !== undefined && obj[key] !== null) {
        const s = valueToString(obj[key]);
        if (s && s !== '[object Object]' && !s.includes('[object Object]')) return s;
      }
    }
    try {
      const s = JSON.stringify(obj);
      return s && s !== '{}' ? s : '';
    } catch { return ''; }
  }
  return '';
}

/**
 * 将单个字段的值解析为字段（兼容任意类型输入，防乱码）
 */
function assignField(scene: ParsedScriptScene, canonKey: string, rawValue: unknown) {
  const v = valueToString(rawValue).trim();
  if (!v) return;
  switch (canonKey) {
    case 'sceneDescription':
      if (!scene.sceneDescription) scene.sceneDescription = v;
      break;
    case 'actionDescription':
      if (!scene.actionDescription) scene.actionDescription = v;
      break;
    case 'character':
      if (!scene.character) scene.character = v;
      break;
    case 'dialogue':
      if (!scene.dialogue) scene.dialogue = v;
      break;
    case 'narration':
      if (!scene.narration) scene.narration = v;
      break;
    case 'order': {
      const num = parseInt(v.replace(/\D+/g, ''), 10);
      if (!isNaN(num) && num > 0) scene.order = num;
      break;
    }
  }
}

function getCanonKey(key: string): string | null {
  const norm = NORMALIZE(key);
  for (const [k, canon] of SCENE_FIELD_MAP) {
    if (NORMALIZE(k) === norm) return canon;
  }
  return null;
}

/**
 * 解析文本中的键值对字段（在场景块内逐行）
 */
function parseKeyValueBlock(blockLines: string[]): ParsedScriptScene {
  const scene: ParsedScriptScene = {};
  let i = 0;
  while (i < blockLines.length) {
    // 剥离行首编号（"1. "、"一、"、"（1）"）后再提取键值
    const line = blockLines[i].replace(/^\s*(?:\d+[.、．)]|[一二三四五六七八九十]+[、．.]|[（(]\d+[）)]\s*)\s*/g, '');
    const kv = extractKeyValue(line);
    if (kv) {
      const canon = getCanonKey(kv.key);
      if (canon) {
        // 收集多行值：下一行若非键值对且非分隔，则继续追加
        let value = kv.value;
        let j = i + 1;
        const leftovers: string[] = [];
        while (j < blockLines.length) {
          const next = blockLines[j];
          if (extractKeyValue(next)) break;
          if (isSceneBoundary(next)) break;
          if (next.trim() === '') { j++; continue; }
          leftovers.push(next.trim());
          j++;
        }
        // 单行内多个键值对拆分："场景：森林 角色：猎人 动作：搭弓射箭"
        // value 以首个键的值开头，因此先把外层键补回，再整体全局切分
        let hasInnerPairs = false;
        if (value) {
          const fullValue = value.includes('：') && !/^[\u4e00-\u9fa5A-Za-z_]+[：:]/.test(value)
            ? kv.key + '：' + value
            : value;
          const innerM = fullValue.match(/[\u4e00-\u9fa5A-Za-z_]+[：:]\s*[^\n]*?(?=[\u4e00-\u9fa5A-Za-z_]+[：:]|$)/g);
          if (innerM && innerM.length > 1) {
            hasInnerPairs = true;
            for (const pair of innerM) {
              const pm = pair.match(/^([\u4e00-\u9fa5A-Za-z_]+)[：:]\s*([\s\S]*)$/);
              if (!pm) continue;
              const innerCanon = getCanonKey(pm[1].trim());
              if (innerCanon) assignField(scene, innerCanon, pm[2].trim());
            }
          }
        }
        if (leftovers.length > 0 && !value) {
          value = leftovers.join(' ');
        } else if (leftovers.length > 0 && value) {
          value = [value, ...leftovers.filter(l => !/^(角色|场景|动作|对白|对话|旁白)/.test(l))].filter(Boolean).join(' ');
        }
        if (!hasInnerPairs) assignField(scene, canon, value);
        i = j;
        continue;
      }
      i++;
      continue;
    }
    // 非键值对行：作为 actionDescription 兜底 or 附加到 dialogue
    if (!scene.actionDescription && !scene.dialogue && !scene.sceneDescription) {
      scene.actionDescription = line.trim();
    } else {
      if (scene.dialogue) scene.dialogue += '\n' + line.trim();
      else if (scene.actionDescription) scene.actionDescription += '\n' + line.trim();
      else if (scene.sceneDescription) scene.sceneDescription += '\n' + line.trim();
    }
    i++;
  }
  return scene;
}

/**
 * JSON 修复（轻量版，复用常见错误修复）
 */
function repairJson(text: string): string {
  let r = text;
  r = r.replace(/([{,]\s*)([a-zA-Z_$][a-zA-Z0-9_$]*)(\s*:)/g, '$1"$2"$3');
  r = r.replace(/'([^']+)'(\s*:)/g, '"$1"$2');
  r = r.replace(/:\s*'([^']*)'/g, ': "$1"');
  r = r.replace(/,(\s*[}\]])/g, '$1');
  r = r.replace(/\}(\s*)\{/g, '},$1{');
  r = r.replace(/\](\s*)\[/g, '],$1[');
  return r;
}

function tryParseJson(text: string): ParsedScriptScene[] | null {
  const candidates: string[] = [text];
  const repaired = repairJson(text);
  if (repaired !== text) candidates.push(repaired);
  // 提取数组切片
  const lb = repaired.indexOf('[');
  if (lb !== -1) {
    const rb = repaired.lastIndexOf(']');
    if (rb > lb) candidates.push(repaired.slice(lb, rb + 1));
  }
  for (const c of candidates) {
    try {
      const arr = JSON.parse(c);
      if (!Array.isArray(arr)) continue;
      const scenes: ParsedScriptScene[] = [];
      for (const obj of arr) {
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
        const scene: ParsedScriptScene = {};
        for (const [k, v] of Object.entries(obj)) {
          const canon = getCanonKey(k);
          if (canon) assignField(scene, canon, v); // 任意类型交给 valueToString 安全转换
        }
        if (Object.keys(scene).length > 0) scenes.push(scene);
      }
      if (scenes.length > 0) return scenes;
    } catch { /* 尝试下一种 */ }
  }
  return null;
}

/**
 * 正题提取：从 AI 完整输出（可能含分析/说明/开场白）中分离出"分镜脚本正题"。
 *
 * 策略（按优先级）：
 *  1. 显式包裹标记：【脚本正题】…【脚本正题结束】（系统提示词强制要求，最可靠）
 *  2. 显式内容标记：【脚本内容】/【脚本正文】/【脚本开始】等
 *  3. 第一个分镜/镜头标记定位（如【分镜 1】/镜头1）
 *  4. JSON 数组定位（第一个 [ 到最后一个 ]）
 *  5. 第一个"场景：/角色："字段定位（无分镜标记的字段式脚本）
 */
export function extractScriptBody(text: string): string {
  if (!text || !text.trim()) return '';
  const s = text.trim();

  // 1&2. 显式标记：找"标记后"的内容，并优先剥离包裹
  const START_MARKERS = ['【脚本正题】', '【脚本内容】', '【脚本正文】', '【脚本开始】', '【SCRIPT 开始】', '【PART 1】', '--- 脚本开始 ---', '---脚本开始---'];
  const END_MARKERS = ['【脚本正题结束】', '【脚本内容结束】', '【脚本正文结束】', '【脚本结束】', '【SCRIPT 结束】', '【PART 1 结束】', '--- 脚本结束 ---', '---脚本结束---'];

  let body = s;
  // 找最靠前的开始标记
  let startIdx = -1;
  let startLen = 0;
  for (const m of START_MARKERS) {
    const i = body.indexOf(m);
    if (i !== -1 && (startIdx === -1 || i < startIdx)) { startIdx = i; startLen = m.length; }
  }
  if (startIdx !== -1) {
    body = body.slice(startIdx + startLen);
    // 找结束标记（必须在开始标记之后才有效）
    let endIdx = -1;
    for (const m of END_MARKERS) {
      const i = body.indexOf(m);
      if (i !== -1 && (endIdx === -1 || i < endIdx)) endIdx = i;
    }
    if (endIdx !== -1) body = body.slice(0, endIdx);
    return body.trim();
  }

  // 2b. 结束标记也存在但没有开始标记：把结束标记前的内容当作正题
  let endIdx = -1;
  for (const m of END_MARKERS) {
    const i = body.indexOf(m);
    if (i !== -1 && (endIdx === -1 || i < endIdx)) endIdx = i;
  }
  if (endIdx !== -1) {
    const before = body.slice(0, endIdx).trim();
    // before 若已包含分镜标记，则作为正题；否则继续向下定位
    if (/【?\s*分镜\s*[\d一二三四五六七八九十]/.test(before) || /^\s*\[\s*\{/.test(before)) return before;
  }

  // 3. 第一个分镜/镜头标记定位
  const sceneIdx = body.search(/【?\s*分镜\s*[（(\[]?\s*[\d一二三四五六七八九十]|【?\s*镜头\s*[（(\[]?\s*[\d一二三四五六七八九十]/);
  if (sceneIdx > 0) return body.slice(sceneIdx).trim();

  // 4. JSON 数组定位
  const lb = body.indexOf('[');
  if (lb !== -1) {
    const rb = body.lastIndexOf(']');
    if (rb > lb) {
      const slice = body.slice(lb, rb + 1);
      if (/^\s*\[\s*\{/.test(slice)) return slice.trim();
    }
  }

  // 5. 第一个"场景：/角色："字段定位（去掉前面的分析文字）
  const kvIdx = body.search(/(^|\n)\s*(场景|角色|人物|对白|对话|镜头)[：:]/);
  if (kvIdx > 0) return body.slice(kvIdx).trim();

  return body;
}

/** 主入口：超强通用脚本解析 */
export function parseScriptTextUniversal(text: string): ScriptParseResult {
  if (!text || !text.trim()) {
    return { success: false, scenes: [], message: '脚本内容为空，无法解析' };
  }
  // 先分离正题，再解析（分析/开场白不影响结果）
  const raw = extractScriptBody(text);

  // ── 第一优先：JSON 数组 ──
  const jsonScenes = tryParseJson(raw);
  if (jsonScenes && jsonScenes.length > 0) {
    return { success: true, scenes: jsonScenes, message: '' };
  }

  // ── 第二优先：按分镜分隔标记切分 ──
  const lines = raw.split('\n');
  const blocks: Array<{ title: string; lines: string[]; order: number | undefined; isNumberedInline?: boolean }> = [];
  let cur: { title: string; lines: string[]; order: number | undefined; isNumberedInline?: boolean } | null = null;
  for (const line of lines) {
    if (isSceneBoundary(line)) {
      if (cur && cur.lines.length > 0) blocks.push(cur);
      const orderMatch = line.match(/[\d一二三四五六七八九十百]+/);
      let order: number | undefined;
      if (orderMatch) {
        const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
        const isCn = cn.indexOf(orderMatch[0]) !== -1;
        order = isCn ? cn.indexOf(orderMatch[0]) + 1 : parseInt(orderMatch[0], 10);
      }
      cur = { title: line, lines: [], order };
      continue;
    }
    if (isNumberedBoundary(line)) {
      if (cur && cur.lines.length > 0) blocks.push(cur);
      cur = { title: line, lines: [], order: undefined };
      continue;
    }
    // "1. 场景：…" / "2、场景：…" 开头：编号即场景序号，视为新场景块起点
    const numberedContent = line.match(/^\s*(?:\d+|[一二三四五六七八九十]+)[.、．)]\s*(.*)$/);
    if (numberedContent && /^(场景|角色|镜头|分镜|动作|对白|对话|旁白|scene|shot)/i.test(numberedContent[1].trim())) {
      const num = /^\d+/.test(numberedContent[1]) ? parseInt(numberedContent[0], 10) : undefined;
      if (cur && cur.lines.length > 0) blocks.push(cur);
      const cn = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
      const numMatch = line.match(/^\s*(\d+|[一二三四五六七八九十]+)[.、．)]/);
      let order: number | undefined;
      if (numMatch) {
        const isCn = cn.indexOf(numMatch[1]) !== -1;
        order = isCn ? cn.indexOf(numMatch[1]) + 1 : parseInt(numMatch[1], 10);
      }
      cur = { title: line, lines: [line], order, isNumberedInline: true };
      continue;
    }
    if (cur) cur.lines.push(line);
    else {
      cur = { title: '', lines: [line], order: undefined };
    }
  }
  if (cur && (cur.lines.length > 0 || blocks.length === 0)) blocks.push(cur);

  if (blocks.length > 0 && blocks.some(b => b.lines.length > 0)) {
    const scenes = blocks
      .map(b => parseKeyValueBlock(b.lines))
      .filter(s => Object.keys(s).length > 0)
      .map((s, i) => ({ ...s, order: s.order ?? i + 1 }));
    if (scenes.length > 0) return { success: true, scenes, message: '' };
  }

  // ── 第三优先：单个键值对（无分镜标记的纯字段文本）──
  const kvScene = parseKeyValueBlock(lines);
  if (Object.keys(kvScene).length > 0) {
    return { success: true, scenes: [{ ...kvScene, order: 1 }], message: '' };
  }

  // ── 最后：整体作为单场景动作描述 ──
  if (raw.length > 0) {
    return {
      success: true,
      scenes: [{ order: 1, actionDescription: raw.slice(0, 2000) }],
      message: '未识别到分镜分隔标记，已将全文作为单一场景导入',
    };
  }

  return { success: false, scenes: [], message: '脚本格式无法识别，请重试生成' };
}

/** 将解析结果转换为项目 Scene 数组 */
export function parsedScenesToSceneObjects(parsed: ParsedScriptScene[]): Scene[] {
  return parsed.map((s, index) => ({
    id: `ai-script-${Date.now()}-${index}`,
    order: s.order ?? index + 1,
    description: s.sceneDescription || '',
    prompt: s.sceneDescription || '',
    generationMode: 'text-to-image' as const,
    images: {},
    videos: [],
    status: 'pending' as const,
    dialogue: s.dialogue,
    character: s.character,
    narration: s.narration,
    actionDescription: s.actionDescription,
  }));
}
