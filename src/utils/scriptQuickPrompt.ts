/**
 * 创作脚本弹窗「快速提示词」
 *
 * 左键点击按钮把这里的内容快速写入输入框；
 * 右键打开弹窗编辑，编辑结果保存在本地（持久化记忆）。
 */

const STORAGE_KEY = 'script_quick_prompt';

export const DEFAULT_SCRIPT_QUICK_PROMPT = `请严格按已选脚本模板生成，完整覆盖原文剧情不删减；分镜数量控制在 15 个以内，多写动作与镜头细节，台词口语化、有冲突感，不要出现旁白解说，每个分镜结尾留钩子。`;

const safeGet = (): string | null => {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
};

/** 当前生效的快速提示词（未自定义时返回内置默认内容） */
export function getScriptQuickPrompt(): string {
  const saved = safeGet();
  const trimmed = (saved || '').trim();
  return trimmed || DEFAULT_SCRIPT_QUICK_PROMPT;
}

/** 是否已自定义 */
export function isCustomScriptQuickPrompt(): boolean {
  const saved = safeGet();
  return !!(saved || '').trim() && (saved || '').trim() !== DEFAULT_SCRIPT_QUICK_PROMPT;
}

/** 保存自定义内容；传入默认内容等价于恢复默认 */
export function saveScriptQuickPrompt(text: string): void {
  try {
    const trimmed = (text || '').trim();
    if (!trimmed || trimmed === DEFAULT_SCRIPT_QUICK_PROMPT) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    localStorage.setItem(STORAGE_KEY, trimmed);
  } catch { /* ignore */ }
}

/** 恢复默认 */
export function resetScriptQuickPrompt(): void {
  try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
}

/** 把提示词插入输入框：已有内容时换行追加，避免与原文粘在一起 */
export function insertQuickPrompt(current: string, addition: string): string {
  const add = (addition || '').trim();
  if (!add) return current;
  const base = current || '';
  if (!base.trim()) return add;
  if (base.endsWith('\n')) return base + add;
  return `${base}\n${add}`;
}
