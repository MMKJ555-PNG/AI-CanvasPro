/**
 * AI 返回 JSON 的强容错解析器（脚本分镜专用）
 *
 * 不同模型（GPT / Claude / Gemini / Qwen / DeepSeek / 国产网关）返回的 JSON
 * 经常带有各种"看似合法"的瑕疵，直接 JSON.parse 必然失败：
 *   1. 代码块围栏（三反引号 + json）包裹、前后夹杂解释性文字
 *   2. 中文全角引号、全角冒号、全角逗号
 *   3. 单引号字符串、未加引号的键（含中文键）
 *   4. 字符串内未转义的换行、制表符
 *   5. 尾随逗号、多余逗号、缺失逗号
 *   6. 行注释与块注释
 *   7. 输出被 max_tokens 截断（JSON 未闭合）
 *   8. 数组被包在 { "scenes": [...] } / { "分镜": [...] } 等对象里
 *   9. 字段名中英混杂（order/序号、sceneDescription/场景描述 …）
 *
 * 解析流程：直接解析 → 提取平衡 JSON 块 → 修复后解析 → 截断补齐 → 逐对象抢救，
 * 任意一步成功即返回，最大限度避免"解析失败"。
 */

export interface NormalizedScriptScene {
  order: number;
  sceneDescription: string;
  actionDescription?: string;
  character: string;
  dialogue: string;
  narration?: string;
}

const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF\u00A0]/g;

/** 去掉 BOM、零宽字符、代码块围栏 */
export function stripJsonNoise(input: string): string {
  if (!input) return '';
  return input
    .replace(ZERO_WIDTH_RE, ' ')
    .replace(/\x60{3}json/gi, ' ')
    .replace(/\x60{3}/g, ' ')
    .trim();
}

/** 找到第一个 JSON 起始符（[ 或 {），并扫描到配对的结束符 */
export function scanJsonBlock(text: string): { block: string; complete: boolean } | null {
  if (!text) return null;
  let start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '[' || ch === '{') { start = i; break; }
  }
  if (start < 0) return null;
  const open = text[start];
  const close = open === '[' ? ']' : '}';
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return { block: text.slice(start, i + 1), complete: true };
    }
  }
  return { block: text.slice(start), complete: false };
}

/** 补齐被截断的 JSON：闭合字符串、闭合括号、去掉悬空逗号 */
export function balanceJson(text: string): string {
  let inStr = false;
  let esc = false;
  const stack: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (ch === '\\') { esc = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') stack.pop();
  }
  let out = text;
  if (inStr) out += '"';
  if (stack.length > 0) {
    // 截断处可能停在不完整的成员上：去掉悬空的 ", \"key\":" 或 ", \"key\""
    out = out.replace(/,\s*"[^"]*"\s*:\s*$/, '');
    out = out.replace(/,\s*"[^"]*"\s*$/, '');
  }
  out = out.replace(/,\s*$/, '');
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    out += stack[i] === '{' ? '}' : ']';
  }
  return out;
}

/** 给未加引号的键补双引号（字符串内部不处理） */
function quoteUnquotedKeys(text: string): string {
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const ch = text[i];
    if (inStr) {
      if (ch === '\\') { out += ch + (text[i + 1] || ''); i += 2; continue; }
      if (ch === '"') inStr = false;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; i += 1; continue; }
    if (ch === '{' || ch === ',') {
      out += ch;
      i += 1;
      while (i < text.length && /\s/.test(text[i])) { out += text[i]; i += 1; }
      const rest = text.slice(i);
      const m = /^([^\s:,{}\[\]"]+)(\s*:)/.exec(rest);
      if (m) {
        const rawKey = m[1];
        const tail = rest.slice(rawKey.length);
        const isNumber = /^[0-9.]+$/.test(rawKey);
        if (!isNumber) {
          out += '"' + rawKey + '"' + tail;
          i = text.length - rest.length + m[0].length;
          continue;
        }
      }
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * 修复常见 JSON 瑕疵：
 * 全角引号/冒号/逗号、单引号、注释、裸换行、尾随逗号、缺失逗号…
 */
export function repairJsonText(input: string): string {
  let s = stripJsonNoise(input);
  s = s
    .replace(/\uFF1A/g, ':')
    .replace(/\uFF0C/g, ',')
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2018\u2019]/g, "'");

  let out = '';
  let i = 0;
  let inStr = false;
  let quote = '"';
  while (i < s.length) {
    const ch = s[i];
    if (!inStr) {
      if (ch === '/' && s[i + 1] === '/') {
        while (i < s.length && s[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '/' && s[i + 1] === '*') {
        i += 2;
        while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i += 1;
        i += 2;
        continue;
      }
      if (ch === '"') { inStr = true; quote = '"'; out += '"'; i += 1; continue; }
      if (ch === "'") { inStr = true; quote = "'"; out += '"'; i += 1; continue; }
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '\\') { out += ch + (s[i + 1] || ''); i += 2; continue; }
    if ((quote === '"' && ch === '"') || (quote === "'" && ch === "'")) {
      inStr = false;
      out += '"';
      i += 1;
      continue;
    }
    if (ch === '\n') { out += '\\n'; i += 1; continue; }
    if (ch === '\r') { i += 1; continue; }
    if (ch === '\t') { out += '\\t'; i += 1; continue; }
    out += ch;
    i += 1;
  }
  if (inStr) out += '"';

  out = quoteUnquotedKeys(out);
  out = out.replace(/,\s*([}\]])/g, '$1');
  out = out.replace(/}(\s*){/g, '},$1{');
  out = out.replace(/](\s*)\[/g, '],$1[');
  out = out.replace(/](\s*){/g, '],$1{');
  out = out.replace(/}(\s*)\[/g, '},$1[');
  return out;
}

/** 逐对象抢救：把文本里所有顶层 {...} 提取出来（截断的最后一个会补齐） */
export function collectJsonObjects(text: string): any[] {
  const result: any[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '{') { i += 1; continue; }
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (inStr) {
        if (esc) { esc = false; continue; }
        if (ch === '\\') { esc = true; continue; }
        if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) { end = j; break; }
      }
    }
    const raw = end >= 0 ? text.slice(i, end + 1) : text.slice(i);
    const candidates = [raw, repairJsonText(raw), balanceJson(raw), balanceJson(repairJsonText(raw))];
    let pushed = false;
    for (const candidate of candidates) {
      try {
        const value = JSON.parse(candidate);
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          result.push(value);
          pushed = true;
          break;
        }
      } catch {
        // 继续尝试
      }
    }
    i = end >= 0 ? end + 1 : text.length;
    if (!pushed && end < 0) break;
  }
  return result;
}

const SCENE_ARRAY_KEYS = [
  'scenes', 'scene', 'storyboard', 'storyboards', 'shots', 'shot', 'data', 'result',
  'results', 'script', 'scripts', 'list', 'items', 'output', 'content', '分镜',
  '分镜列表', '镜头', '脚本', '数据', '结果', '列表', '场景',
];

/** 从任意结构里找出分镜数组 */
export function findSceneArray(value: unknown, depth = 0): any[] | null {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object' || depth > 4) return null;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  const lowerKeys = SCENE_ARRAY_KEYS.map(k => k.toLowerCase());
  for (const key of keys) {
    const lower = key.toLowerCase().replace(/\s/g, '');
    if (lowerKeys.includes(lower)) {
      const found = findSceneArray(obj[key], depth + 1);
      if (found && found.length) return found;
    }
  }
  for (const key of keys) {
    const found = findSceneArray(obj[key], depth + 1);
    if (found && found.length) return found;
  }
  return null;
}

/** 任意值 → 可读文本（数组/对象不产生 object Object） */
export function sceneText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value
      .map(item => {
        if (typeof item === 'string') return item.trim();
        if (item && typeof item === 'object') {
          const o = item as Record<string, unknown>;
          const inner = o.text ?? o.content ?? o.line ?? o.dialogue ?? o.name ?? o.value;
          if (inner !== undefined) return sceneText(inner);
          return Object.keys(o).map(k => sceneText(o[k])).filter(Boolean).join(' ');
        }
        return String(item ?? '');
      })
      .filter(Boolean)
      .join('\n');
  }
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    for (const k of ['text', 'content', 'value', 'dialogue', 'name', 'description', 'sceneDescription']) {
      if (o[k] !== undefined && o[k] !== null) {
        const s = sceneText(o[k]);
        if (s) return s;
      }
    }
    return Object.keys(o).map(k => sceneText(o[k])).filter(Boolean).join(' ');
  }
  return '';
}

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[\s_\-:：、.()（）\[\]【】#]/g, '');

const FIELD_ALIASES: Record<string, string[]> = {
  order: ['order', 'index', 'no', 'num', 'number', 'shot', 'shotnum', 'shotnumber', 'sceneorder', 'idx', 'id', '序号', '分镜序号', '镜号', '编号', '顺序', '第几镜', '镜次'],
  sceneDescription: ['scenedescription', 'scene', 'scenedesc', 'scenename', 'description', 'desc', 'setting', 'location', 'place', 'background', '场景', '场景描述', '地点', '画面', '环境', '场景名'],
  actionDescription: ['actiondescription', 'action', 'actions', 'movement', 'motion', 'behavior', '动作', '动作描述', '行为', '表演', '调度'],
  character: ['character', 'characters', 'role', 'roles', 'cast', 'actors', '角色', '人物', '出场角色', '角色标签', '角色名'],
  dialogue: ['dialogue', 'dialog', 'lines', 'line', 'speech', 'conversation', 'talk', '台词', '对白', '对话', '内容'],
  narration: ['narration', 'narrator', 'voiceover', 'vo', 'voice', 'subtitle', '解说', '旁白', '解说词', '画外音', '独白'],
};

function pickField(obj: Record<string, unknown>, field: string): unknown {
  const aliases = FIELD_ALIASES[field] || [];
  const map: Record<string, unknown> = {};
  Object.keys(obj).forEach(key => {
    const nk = normalizeKey(key);
    if (!(nk in map)) map[nk] = obj[key];
  });
  for (const alias of aliases) {
    if (alias in map && map[alias] !== undefined && map[alias] !== null && map[alias] !== '') return map[alias];
  }
  for (const alias of aliases) {
    if (alias in map && map[alias] !== undefined && map[alias] !== null) return map[alias];
  }
  return undefined;
}

/** 单个对象 → 标准分镜 */
export function normalizeSceneObject(raw: unknown, index: number, requireDescription = false): NormalizedScriptScene | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return null;
    return { order: index + 1, sceneDescription: text, character: '', dialogue: '' };
  }
  if (typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length === 0) return null;

  const orderRaw = pickField(obj, 'order');
  const orderNum = typeof orderRaw === 'number' ? orderRaw : parseInt(String(orderRaw ?? ''), 10);
  const sceneDescription = sceneText(pickField(obj, 'sceneDescription'));
  const actionDescription = sceneText(pickField(obj, 'actionDescription'));
  const character = sceneText(pickField(obj, 'character'));
  const dialogue = sceneText(pickField(obj, 'dialogue'));
  const narration = sceneText(pickField(obj, 'narration'));

  if (requireDescription && !sceneDescription) return null;
  if (!sceneDescription && !dialogue && !actionDescription && !narration && !character) return null;

  const scene: NormalizedScriptScene = {
    order: Number.isFinite(orderNum) && orderNum > 0 ? orderNum : index + 1,
    sceneDescription: sceneDescription || '场景' + (index + 1),
    character,
    dialogue,
  };
  if (actionDescription) scene.actionDescription = actionDescription;
  if (narration) scene.narration = narration;
  return scene;
}

/** 数组 → 标准分镜数组（自动重排重复/缺失的序号） */
export function normalizeSceneList(list: unknown[]): NormalizedScriptScene[] {
  const scenes: NormalizedScriptScene[] = [];
  list.forEach((item, index) => {
    const scene = normalizeSceneObject(item, index);
    if (scene) scenes.push(scene);
  });
  if (scenes.length === 0) return scenes;
  const orders = scenes.map(s => s.order);
  const unique = new Set(orders).size === orders.length;
  const ascending = orders.every((o, i) => i === 0 || o > orders[i - 1]);
  if (!unique || !ascending) {
    scenes.forEach((s, i) => { s.order = i + 1; });
  }
  return scenes;
}

/** 尝试把文本解析成 JSON 值（多级容错） */
export function tryParseJsonLoose(input: string): unknown | null {
  if (!input) return null;
  const base = stripJsonNoise(input);
  const candidates: string[] = [];

  const push = (value?: string | null) => {
    if (!value) return;
    const trimmed = value.trim();
    if (!trimmed) return;
    if (!candidates.includes(trimmed)) candidates.push(trimmed);
  };

  push(input);
  push(base);

  const scanSources = [input, base];
  scanSources.forEach(source => {
    const scanned = scanJsonBlock(source);
    if (!scanned) return;
    if (scanned.complete) {
      push(scanned.block);
    } else {
      push(scanned.block);
      push(balanceJson(scanned.block));
      push(repairJsonText(scanned.block));
      push(balanceJson(repairJsonText(scanned.block)));
    }
  });

  const repaired = repairJsonText(base);
  push(repaired);
  const repairedScan = scanJsonBlock(repaired);
  if (repairedScan) {
    push(repairedScan.block);
    if (!repairedScan.complete) push(balanceJson(repairedScan.block));
  }
  push(balanceJson(base));

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // 继续下一个候选
    }
  }
  return null;
}

/** 极端兜底：从残缺 JSON 中按 key: "value" 提取字段，重建分镜 */
function salvageByField(text: string): NormalizedScriptScene[] {
  const scenes: NormalizedScriptScene[] = [];
  const blocks = text.split(/(?=\{\s*["']?(order|序号|分镜序号)["']?\s*[:：])/i);
  blocks.forEach((block, index) => {
    const pick = (keys: string[]): string => {
      for (const key of keys) {
        const re = new RegExp('["\\\']?' + key + '["\\\']?\\s*[:：]\\s*["\\\']([^"\\\']*)["\\\']', 'i');
        const m = re.exec(block);
        if (m && m[1]) return m[1].trim();
      }
      return '';
    };
    const sceneDescription = pick(['sceneDescription', 'scene_description', 'scene', '场景描述', '场景']);
    const dialogue = pick(['dialogue', 'dialog', '台词', '对白']);
    const actionDescription = pick(['actionDescription', 'action_description', 'action', '动作描述', '动作']);
    const character = pick(['character', 'characters', '角色']);
    const narration = pick(['narration', '解说', '旁白']);
    if (!sceneDescription && !dialogue && !narration) return;
    const scene: NormalizedScriptScene = {
      order: index + 1,
      sceneDescription: sceneDescription || '场景' + (index + 1),
      character,
      dialogue,
    };
    if (actionDescription) scene.actionDescription = actionDescription;
    if (narration) scene.narration = narration;
    scenes.push(scene);
  });
  return scenes;
}

/**
 * 解析脚本分镜：多级容错，失败返回空数组（绝不抛异常）
 */
export function parseScriptScenes(text: string): NormalizedScriptScene[] {
  if (!text || !text.trim()) return [];
  const base = stripJsonNoise(text);

  // 1) 常规解析 + 数组定位
  const parsed = tryParseJsonLoose(text);
  if (parsed !== null) {
    const list = findSceneArray(parsed);
    if (list && list.length) {
      const scenes = normalizeSceneList(list);
      if (scenes.length) return scenes;
    }
    if (Array.isArray(parsed)) {
      const scenes = normalizeSceneList(parsed);
      if (scenes.length) return scenes;
    }
  }

  // 2) 代码块 / 截断补齐后再试
  const scanned = scanJsonBlock(base);
  if (scanned) {
    const variants = scanned.complete
      ? [scanned.block, repairJsonText(scanned.block)]
      : [balanceJson(scanned.block), balanceJson(repairJsonText(scanned.block)), repairJsonText(scanned.block)];
    for (const variant of variants) {
      try {
        const value = JSON.parse(variant);
        const list = findSceneArray(value);
        if (list && list.length) {
          const scenes = normalizeSceneList(list);
          if (scenes.length) return scenes;
        }
      } catch {
        // 继续
      }
    }
  }

  // 3) 逐对象抢救（模型输出被截断、或多个 JSON 片段拼接）
  const objects = collectJsonObjects(base);
  if (objects.length) {
    const scenes = normalizeSceneList(objects);
    if (scenes.length) return scenes;
  }

  // 4) 最后手段：按字段抓取
  return salvageByField(base);
}
