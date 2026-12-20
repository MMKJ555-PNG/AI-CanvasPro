/**
 * 分镜 → 豆包账号 的绑定关系
 * ------------------------------------------------------------------
 * 工作台每张任务卡右上角都能选账号；这里按「分镜 id」持久化，
 * 所以同一个分镜下次生成会自动用回上次选的账号。
 */

const STORAGE_KEY = 'doubao_scene_accounts_v1';

export type SceneAccountMap = Record<string, string>;

export const getSceneAccountMap = (): SceneAccountMap => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(
      Object.entries(parsed)
        .filter(([key, value]) => key && typeof value === 'string' && value)
        .map(([key, value]) => [key, String(value)]),
    );
  } catch {
    return {};
  }
};

const persist = (map: SceneAccountMap): SceneAccountMap => {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
  return map;
};

/** 取某个分镜绑定的账号（空串 = 用全局默认账号） */
export const getSceneAccount = (sceneId: string): string => {
  if (!sceneId) return '';
  return getSceneAccountMap()[sceneId] || '';
};

/** 绑定/解绑分镜账号（传空串即清除绑定） */
export const setSceneAccount = (sceneId: string, accountId: string): SceneAccountMap => {
  if (!sceneId) return getSceneAccountMap();
  const map = getSceneAccountMap();
  if (!accountId) delete map[sceneId];
  else map[sceneId] = accountId;
  return persist(map);
};

/** 账号被删掉时，把绑定了它的分镜一起清掉 */
export const dropSceneAccountsOf = (accountId: string): SceneAccountMap => {
  if (!accountId) return getSceneAccountMap();
  const map = getSceneAccountMap();
  let changed = false;
  Object.keys(map).forEach((sceneId) => {
    if (map[sceneId] === accountId) { delete map[sceneId]; changed = true; }
  });
  return changed ? persist(map) : map;
};

export const SCENE_ACCOUNT_STORAGE_KEY = STORAGE_KEY;
