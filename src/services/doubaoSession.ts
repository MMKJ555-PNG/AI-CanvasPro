/**
 * 豆包登录态（可选）
 * ------------------------------------------------------------------
 * 背景：豆包画布的 tool/exec 会对「纯游客身份」做网关级拦截（HTTP 200 + 空 body），
 * 这时候把用户自己浏览器里**已登录豆包**的 cookie 注入后台环境，就能走登录态提交。
 *
 * 存储：localStorage（和 doubao_fast_api_key 同一套口径，不写进项目数据）
 * 支持的粘贴格式：
 *   1) 请求头 Cookie 原串：sessionid=xxx; sid_guard=yyy; s_v_web_id=zzz
 *   2) JSON 数组（Cookie-Editor / EditThisCookie 导出）：[{ "name": "sessionid", "value": "xxx" }]
 *   3) JSON 对象：{ "sessionid": "xxx", "sid_guard": "yyy" }
 */

const SESSION_STORAGE_KEY = 'doubao_session_cookie';

export interface DoubaoSessionCookie {
  name: string;
  value: string;
}

/** 判定「是不是登录态」的关键 cookie（命中任意一个就算登录） */
const LOGIN_COOKIE_NAMES = ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'];

export const getDoubaoSessionRaw = (): string => {
  try { return localStorage.getItem(SESSION_STORAGE_KEY) || ''; } catch { return ''; }
};

export const setDoubaoSessionRaw = (value: string): void => {
  try {
    const text = String(value || '').trim();
    if (!text) localStorage.removeItem(SESSION_STORAGE_KEY);
    else localStorage.setItem(SESSION_STORAGE_KEY, text);
  } catch { /* ignore */ }
};

export const clearDoubaoSession = (): void => setDoubaoSessionRaw('');

const tidyPair = (name: unknown, value: unknown): DoubaoSessionCookie | null => {
  const n = String(name == null ? '' : name).trim();
  if (!n || /[\s=;,]/.test(n)) return null;
  const v = String(value == null ? '' : value);
  if (!v) return null;
  return { name: n, value: v };
};

/** 把各种粘贴格式统一解析成 [{name,value}]，解析失败返回空数组 */
export const parseDoubaoSessionCookies = (raw: string): DoubaoSessionCookie[] => {
  const text = String(raw || '').trim();
  if (!text) return [];
  const out: DoubaoSessionCookie[] = [];
  const seen = new Set<string>();
  const push = (pair: DoubaoSessionCookie | null) => {
    if (!pair || seen.has(pair.name)) return;
    seen.add(pair.name);
    out.push(pair);
  };

  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const json = JSON.parse(text);
      if (Array.isArray(json)) {
        json.forEach((item: any) => push(tidyPair(item?.name, item?.value)));
      } else if (json && typeof json === 'object') {
        Object.keys(json).forEach((key) => push(tidyPair(key, (json as any)[key])));
      }
      if (out.length) return out;
    } catch { /* 不是 JSON，按字符串继续 */ }
  }

  // Cookie 头原串：name=value; name=value
  text.split(/;\s*/).forEach((segment) => {
    const line = segment.trim().replace(/^cookie:\s*/i, '');
    if (!line) return;
    const eq = line.indexOf('=');
    if (eq <= 0) return;
    push(tidyPair(line.slice(0, eq), line.slice(eq + 1)));
  });
  return out;
};

export const getDoubaoSessionCookies = (): DoubaoSessionCookie[] => parseDoubaoSessionCookies(getDoubaoSessionRaw());

export interface DoubaoSessionSummary {
  total: number;
  names: string[];
  /** 是否包含登录 cookie（sessionid / sid_guard 之类） */
  isLogin: boolean;
  /** 是否包含游客指纹（s_v_web_id），有它上传接口才稳 */
  hasFingerprint: boolean;
  missing: string[];
}

export const summarizeDoubaoSession = (raw: string): DoubaoSessionSummary => {
  const cookies = parseDoubaoSessionCookies(raw);
  const names = cookies.map((c) => c.name);
  const isLogin = names.some((name) => LOGIN_COOKIE_NAMES.includes(name));
  const hasFingerprint = names.includes('s_v_web_id');
  const missing: string[] = [];
  if (!isLogin) missing.push('sessionid（这不是登录态）');
  if (!hasFingerprint) missing.push('s_v_web_id（建议一起带上，否则上传素材可能鉴权失败）');
  return { total: cookies.length, names, isLogin, hasFingerprint, missing };
};

export const DOUBAO_SESSION_STORAGE_KEY = SESSION_STORAGE_KEY;
