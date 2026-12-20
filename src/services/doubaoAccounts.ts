/**
 * 豆包多开账号
 * ------------------------------------------------------------------
 * 每个账号 = 一个独立的浏览器 profile 目录（Rust 侧存在
 * %LOCALAPPDATA%\<app>\doubao-accounts\<id>），登录态就留在这个目录里。
 *
 * 流程：
 *   1. 用户在软件里「添加账号」→ 弹一个真实浏览器窗口
 *   2. 用户在那个窗口里手动扫码/登录豆包
 *   3. 软件检测到 sessionid 后关掉窗口，账号标记为「已登录」
 *   4. 以后生成时选这个账号：后台静默复用同一个 profile，登录态直接生效
 *
 * 这样不再依赖复制 cookie，多开也不互相污染。
 */

export interface DoubaoAccount {
  /** profile 目录名，同时也是进程表 key（只允许字母数字和 - _） */
  id: string;
  /** 显示名 */
  name: string;
  createdAt: number;
  /** 最近一次检测到登录态的时间，0 = 还没登录 */
  lastLoginAt: number;
  /** 最近一次用来生成的时间 */
  lastUsedAt: number;
}

const STORAGE_KEY = 'doubao_accounts_v1';

const safeParse = (raw: string | null): DoubaoAccount[] => {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && typeof item.id === 'string' && item.id)
      .map((item) => ({
        id: String(item.id),
        name: String(item.name || item.id),
        createdAt: Number(item.createdAt) || Date.now(),
        lastLoginAt: Number(item.lastLoginAt) || 0,
        lastUsedAt: Number(item.lastUsedAt) || 0,
      }));
  } catch {
    return [];
  }
};

export const listDoubaoAccounts = (): DoubaoAccount[] => {
  try { return safeParse(localStorage.getItem(STORAGE_KEY)); } catch { return []; }
};

const persist = (list: DoubaoAccount[]): DoubaoAccount[] => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(list)); } catch { /* ignore */ }
  return list;
};

/** 账号 id 只保留安全字符，避免目录穿越 */
const toSafeId = (name: string): string => String(name || '')
  .replace(/[^A-Za-z0-9_-]/g, '')
  .slice(0, 40);

export const createDoubaoAccount = (name: string): DoubaoAccount => {
  const list = listDoubaoAccounts();
  const base = toSafeId(name) || `acct${Date.now().toString(36)}`;
  let id = base;
  let i = 2;
  while (list.some((item) => item.id === id)) {
    id = `${base}${i}`;
    i += 1;
  }
  const account: DoubaoAccount = {
    id,
    name: String(name || id).slice(0, 30),
    createdAt: Date.now(),
    lastLoginAt: 0,
    lastUsedAt: 0,
  };
  persist([...list, account]);
  return account;
};

export const updateDoubaoAccount = (id: string, patch: Partial<DoubaoAccount>): DoubaoAccount[] => {
  const list = listDoubaoAccounts().map((item) => (item.id === id ? { ...item, ...patch, id: item.id } : item));
  return persist(list);
};

export const removeDoubaoAccount = (id: string): DoubaoAccount[] => (
  persist(listDoubaoAccounts().filter((item) => item.id !== id))
);

export const findDoubaoAccount = (id: string): DoubaoAccount | undefined => (
  listDoubaoAccounts().find((item) => item.id === id)
);

/**
 * 打包版首次运行 / 换浏览器存储时，本地账号记录可能是空的，
 * 但 profile 目录还在（登录态没丢）。这里按磁盘目录补回账号记录。
 */
export const syncAccountsFromDisk = async (): Promise<DoubaoAccount[]> => {
  let dirs: string[] = [];
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    dirs = await invoke<string[]>('doubao_account_profiles');
  } catch {
    return listDoubaoAccounts();
  }
  if (!Array.isArray(dirs) || dirs.length === 0) return listDoubaoAccounts();
  const list = listDoubaoAccounts();
  const known = new Set(list.map((item) => item.id));
  let changed = false;
  dirs.forEach((id) => {
    if (!id || known.has(id)) return;
    list.push({ id, name: id, createdAt: Date.now(), lastLoginAt: 0, lastUsedAt: 0 });
    changed = true;
  });
  return changed ? persist(list) : list;
};

export const DOUBAO_ACCOUNTS_STORAGE_KEY = STORAGE_KEY;
