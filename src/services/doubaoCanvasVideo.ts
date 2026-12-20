/**
 * 豆包画布通道（后台 Chromium + CDP，免登录 / 免 Key / 不弹窗口）
 * ------------------------------------------------------------------
 * 原理与「豆包本地工作台」一致：
 *   - 每次任务用一次性随机 profile 启动一个 headless Chromium（Edge/Chrome）
 *   - 通过 CDP（DevTools Protocol）驱动该浏览器，在 doubao.com 页面上下文里
 *     执行画布接口（同源，自动带游客 cookie，不需要登录）
 *   - 画布流程：doc/create → doc/get → doc/actions(建视频节点) → tool/exec → 轮询 doc/get
 *   - 出片取 asset.video_info 中 lr=unwatermarked 的原始地址（无水印）
 */
import { invoke } from '@tauri-apps/api/core';
import { fetch as tauriFetch } from '@tauri-apps/plugin-http';
import { toPlayableVideoSrc } from './videoCache';
import { getDoubaoSessionCookies, type DoubaoSessionCookie } from './doubaoSession';

export const DOUBAO_CANVAS_MODEL_ID = 'doubao-seedance-2.0-fast';
export const DOUBAO_CANVAS_MODEL_LABEL = '豆包无限2.0 Fast';

const CANVAS_MODEL = 'seedance_v2.0';
/** 正常轮询间隔（出片前一分钟内会连续查几次，够快又不至于把接口打听) */
const POLL_INTERVAL_MS = 5000;
/** 单轮查询内的补查间隔：首次立即查，之后 0.8s / 2s / 4s 各补一次 */
const POLL_RETRY_DELAYS = [0, 800, 2000, 4000];
/** 连续失败后的退避上限 */
const POLL_BACKOFF_MAX_MS = 26000;
/** 整条任务的最长轮询时间 */
const POLL_DEADLINE_MS = 15 * 60 * 1000;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** 诊断日志：写进 localStorage，排查时可用 CDP 直接读（doubao_diag_log） */
export const DOUBAO_DIAG_KEY = 'doubao_diag_log';
/** 外部（工作台 UI）也能写诊断日志 */
export function logDoubaoDiag(message: string): void { diagLog(message); }
function diagLog(message: string): void {
  try {
    const raw = localStorage.getItem(DOUBAO_DIAG_KEY);
    const list = raw ? JSON.parse(raw) : [];
    const arr = Array.isArray(list) ? list : [];
    arr.push({ t: new Date().toISOString(), m: message.slice(0, 900) });
    while (arr.length > 200) arr.shift();
    localStorage.setItem(DOUBAO_DIAG_KEY, JSON.stringify(arr));
  } catch { /* ignore */ }
  try { console.info('[画布]', message); } catch { /* ignore */ }
}

/** 极简 CDP 客户端 */
class CdpClient {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.onmessage = (event: MessageEvent) => {
      let msg: any;
      try { msg = JSON.parse(String(event.data)); } catch { return; }
      if (typeof msg.id !== 'number') return;
      const slot = this.pending.get(msg.id);
      if (!slot) return;
      this.pending.delete(msg.id);
      if (msg.error) slot.reject(new Error(msg.error.message || 'CDP 调用失败'));
      else slot.resolve(msg.result);
    };
  }

  static async attach(port: number): Promise<CdpClient> {
    const base = `http://127.0.0.1:${port}`;
    let target: any = null;
    for (let i = 0; i < 40 && !target; i++) {
      try {
        const res = await tauriFetch(`${base}/json/list`);
        const list = await res.json();
        target = Array.isArray(list) ? list.find((t: any) => t.type === 'page' && t.webSocketDebuggerUrl) : null;
        if (!target) {
          const created = await tauriFetch(`${base}/json/new?about:blank`, { method: 'PUT' });
          const json = await created.json().catch(() => null);
          if (json && json.webSocketDebuggerUrl) target = json;
        }
      } catch { /* 浏览器还没起来 */ }
      if (!target) await sleep(300);
    }
    if (!target) throw new Error('连接后台浏览器失败（CDP 未就绪）');
    const wsUrl = String(target.webSocketDebuggerUrl).replace(/^ws:\/\/[^/]+/, `ws://127.0.0.1:${port}`);
    const ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 15000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')); };
    });
    return new CdpClient(ws);
  }

  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 120000): Promise<any> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP ${method} 超时`));
        }
      }, timeoutMs);
    });
  }

  async evaluate<T = any>(expression: string, timeoutMs = 120000): Promise<T> {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      allowUnsafeEvalBlockedByCSP: true,
    }, timeoutMs);
    if (result?.exceptionDetails) {
      const detail = result.exceptionDetails;
      const text = detail.exception?.description || detail.text || '页面脚本执行失败';
      throw new Error(String(text).split('\\n')[0]);
    }
    return result?.result?.value as T;
  }

  close() {
    try { this.ws.close(); } catch { /* ignore */ }
  }
}

/** 页面上下文里的公共能力（同源 fetch + 画布查询参数） */
const PAGE_HELPERS = `
const __dc = (() => {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { return {}; } };
  const cookie = (name) => {
    const parts = String(document.cookie || '').split(';');
    for (const item of parts) {
      const i = item.indexOf('=');
      if (i < 0) continue;
      if (item.slice(0, i).trim() !== name) continue;
      const raw = item.slice(i + 1).trim();
      try { return decodeURIComponent(raw); } catch (e) { return raw; }
    }
    return '';
  };
  // 区域必须跟会话一致：参考实现从 cookie 读 flow_user_country / store-country-code，
  // 写死 CN 在与账号/出口区域不一致时会被当作非法请求（上传鉴权失败）。
  const regionOf = () => {
    const names = ['flow_user_country', 'store-country-code'];
    for (let i = 0; i < names.length; i += 1) {
      const value = String(cookie(names[i]) || '').trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(value)) return value;
    }
    return 'CN';
  };
  const common = () => {
    const device = read('samantha_web_web_id');
    const tea = read('__tea_cache_tokens_497858');
    const fp = cookie('s_v_web_id');
    const region = regionOf();
    // ★ 关键：画布生成请求必须按「豆包桌面客户端」的身份发。
    // 实测（2026-11-17）：同样的账号、同样的 prompt，用 web 身份
    // （aid=497858 / doubao_device_platform=web / web_platform=browser）
    // 提交会立刻被调度拒绝 gen_task_info.code=3；
    // 换成桌面端身份（aid=582478 / doubao_device_platform=desktop /
    // web_platform=desktop / client_platform=pc_client）就正常排队生成。
    // 这些值来自桌面客户端真实抓包（leiting 参考工程 runs/gen-request-captured.json）。
    const q = new URLSearchParams({
      version_code: '20800', language: 'zh', device_platform: 'web', doubao_device_platform: 'desktop',
      aid: '582478', real_aid: '582478', pkg_type: 'release_version',
      device_id: device.web_id || '',
      pc_version: '2.32.6', doubao_pc_version: '2.32.6',
      web_id: tea.web_id || tea.user_unique_id || '',
      tea_uuid: tea.user_unique_id || tea.web_id || '',
      region: region, sys_region: region, samantha_web: '1', web_platform: 'desktop',
      runtime: 'web', runtime_version: '3.41.3', client_platform: 'pc_client',
      chromium_version: '147.0.7727.149', channel: 'win',
      web_tab_id: crypto.randomUUID()
    });
    q.set('use-olympus-account', '1');
    if (fp) q.set('fp', fp);
    return q;
  };
  // 注意：豆包网关在某些情况下会回「HTTP 200 + 空 body（content-type: text/plain，len=0）」，
  // 这不是业务错误码，而是请求在网关层就被拦下了（body 根本没进业务逻辑）。
  // 这里把 status / content-type / 长度 / logid 全部带出去，避免只剩一个 code=? 无从判断。
  const post = async (path, req) => {
    const res = await fetch(path + '?' + common().toString(), {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' },
      body: JSON.stringify({ req })
    });
    const text = await res.text();
    // 诊断日志：每一步画布调用都打到 console，排查时可通过 WebView2 调试端口读取
    try {
      let code = null;
      try { code = JSON.parse(text).code; } catch (e) { code = 'non-json'; }
      console.info('[画布]', path, 'HTTP', res.status, 'code=', code, 'len=', text.length, text.slice(0, 180));
    } catch (e) { /* ignore */ }
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
    if (!res.ok || !data || data.code !== 0) {
      const raw = data ? data : {};
      const blocked = [401, 403].includes(res.status)
        || [710022002, 710022004].includes(Number(raw.code))
        || (raw.decision && raw.decision.type === 'verify')
        || (raw.data && raw.data.decision && raw.data.decision.type === 'verify');
      const empty = text.length === 0;
      const ct = res.headers.get('content-type') || '';
      const logid = res.headers.get('x-tt-logid') || '';
      const detail = empty
        ? '（空响应：HTTP ' + res.status + ' / ' + (ct || 'no-content-type') + ' / len=0，豆包侧没有返回任何业务结果）'
        : '（HTTP ' + res.status + ' code=' + (raw.code === undefined ? '?' : raw.code)
          + (raw.msg ? ' msg=' + String(raw.msg).slice(0, 120) : '')
          + ' / len=' + text.length + '）';
      const err = new Error((blocked ? '豆包要求人机验证：' : '画布接口失败：')
        + path + detail + (logid ? ' logid=' + logid : ''));
      err.blocked = Boolean(blocked);
      err.empty = empty;
      err.http = res.status;
      err.contentType = ct;
      err.len = text.length;
      err.logid = logid;
      throw err;
    }
    return data.data;
  };
  const guestReady = () => {
    const c = String(document.cookie || '').includes('s_v_web_id=');
    let d = false;
    try { d = Boolean((read('samantha_web_web_id') || {}).web_id); } catch (e) { d = false; }
    return { cookie: c, device: d, readyState: document.readyState, host: location.host };
  };
  const pickUrl = (asset) => {
    const info = (asset && asset.video_info) || {};
    const collect = (v, out) => {
      if (!v) return out;
      if (typeof v === 'string') { out.push(v); return out; }
      if (Array.isArray(v)) { v.forEach(x => collect(x, out)); return out; }
      if (typeof v === 'object') {
        ['main_url', 'url', 'play_url', 'backup_url', 'video_url'].forEach(k => { if (typeof v[k] === 'string') out.push(v[k]); });
        ['video_urls', 'transcoded_video', 'origin', 'big', 'middle', 'small'].forEach(k => { if (v[k]) collect(v[k], out); });
      }
      return out;
    };
    const urls = collect(info, []);
    const un = urls.find(u => u.includes('lr=unwatermarked')) || urls[0] || '';
    let out = un;
    if (!out && asset) {
      out = String(asset.url || asset.asset_short_url || asset.asset_key || '');
    }
    if (out && out.startsWith('/')) out = location.origin + out;
    return out;
  };

  const toHex = (buf) => { const b = new Uint8Array(buf); let s = ''; for (let i = 0; i < b.length; i += 1) s += b[i].toString(16).padStart(2, '0'); return s; };
  const hmac = async (keyBytes, msg) => {
    const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
  };
  const sha256Hex = async (text) => toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  // 注意：这段代码是「注入到页面里执行的字符串」，转义符会被多层解析，
  // 所以换行一律用 String.fromCharCode(10) 构造，避免被解析成字面量 反斜杠+n，
  // 那样会导致 SigV4 签名永远对不上（ApplyImageUpload 返回 SignatureDoesNotMatch）。
  const NL = String.fromCharCode(10);
  const signVolc = async (method, url, amzDate, cred, payloadHash) => {
    const parsed = new URL(url, location.origin);
    const rawQuery = parsed.search.charAt(0) === '?' ? parsed.search.slice(1) : '';
    const canonicalQuery = rawQuery ? rawQuery.split('&').sort().join('&') : '';
    const amzHeaders = { 'x-amz-date': amzDate, 'x-amz-security-token': cred.session_token };
    if (payloadHash) amzHeaders['x-amz-content-sha256'] = payloadHash;
    const keys = Object.keys(amzHeaders).sort();
    const canonicalHeaders = keys.map((k) => k + ':' + amzHeaders[k]).join(NL) + NL;
    const signedHeaders = keys.join(';');
    const bodyHash = payloadHash || (await sha256Hex(''));
    const canonicalRequest = [method, parsed.pathname, canonicalQuery, canonicalHeaders, signedHeaders, bodyHash].join(NL);
    const scope = [amzDate.slice(0, 8), 'cn-north-1', 'imagex', 'aws4_request'].join('/');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, await sha256Hex(canonicalRequest)].join(NL);
    let key = await hmac(new TextEncoder().encode('AWS4' + cred.secret_key), amzDate.slice(0, 8));
    key = await hmac(key, 'cn-north-1');
    key = await hmac(key, 'imagex');
    key = await hmac(key, 'aws4_request');
    const signature = toHex(await hmac(key, stringToSign));
    return 'AWS4-HMAC-SHA256 Credential=' + cred.access_key + '/' + scope + ', SignedHeaders=' + signedHeaders + ', Signature=' + signature;
  };
  // 时间戳不能写正则：PAGE_HELPERS 是「注入到页面执行的字符串」，模板字面量会再解析
  // 一层转义，反斜杠+点 会被吃成裸点（正则退化成通配符，整串时间被吃成 "Z"），
  // SigV4 的日期段就变成非法值，ImageX 直接回 InvalidAuthorization。
  // 这里按位置切片，零转义风险。
  const amzNow = () => {
    const iso = new Date().toISOString();
    return iso.slice(0, 4) + iso.slice(5, 7) + iso.slice(8, 10) + 'T'
      + iso.slice(11, 13) + iso.slice(14, 16) + iso.slice(17, 19) + 'Z';
  };
  const crc32Hex = (bytes) => {
    let table = crc32Hex._t;
    if (!table) {
      table = new Uint32Array(256);
      for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
        table[i] = c >>> 0;
      }
      crc32Hex._t = table;
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i += 1) crc = table[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return ((crc ^ 0xFFFFFFFF) >>> 0).toString(16).padStart(8, '0');
  };
  // ============================================================
  // 素材上传：prepare_upload → ApplyImageUpload → 直传 TOS → CommitImageUpload
  //
  // 参数、顺序、鉴权头写法全部对齐「豆包本地工作台」的 doubao_api.js upload()：
  //   · SigV4 用真换行（NL），region/service 固定 cn-north-1 / imagex
  //   · Apply 走 /top/v1，带上 common() 会话参数；direct 走 https://{upload_host}/ 且不带 common
  //   · 直传域名取 UploadHosts[0] || InnerUploadAddress.UploadNodes[0].UploadHost || upload_host
  //   · Commit 回到 Apply 成功的同一条 route，保持 Cookie/鉴权口径一致
  // 额外兜底：再试一次绝对地址 https://www.doubao.com/top/v1（裸域 301 会丢 Authorization）。
  // ============================================================
  const TOP_PATH = '/top/v1';
  const GW_ORIGIN = 'https://www.doubao.com';

  const describeErr = (json, status) => {
    const meta = (json && json.ResponseMetadata) || {};
    const err = meta.Error || {};
    const code = err.Code || err.CodeN || (json && (json.Code || json.code)) || '';
    const msg = err.Message || (json && (json.Message || json.msg || json.message)) || '';
    const text = [code, msg].filter(Boolean).join(' ');
    return text || ('HTTP ' + status);
  };

  const shapeOf = (obj) => {
    if (!obj || typeof obj !== 'object') return String(obj);
    return Object.keys(obj).map((k) => {
      const v = obj[k];
      if (Array.isArray(v)) return k + ':array[' + v.length + ']';
      if (v && typeof v === 'object') return k + ':{' + Object.keys(v).join(',') + '}';
      return k + ':' + typeof v + (typeof v === 'string' ? '(' + v.length + ')' : '');
    }).join(' ');
  };

  const prepareUpload = async (resourceType, scene, transport) => {
    const q = common();
    q.set('msToken', '');
    const doFetch = transport || fetch;
    const res = await doFetch('/alice/resource/prepare_upload?' + q.toString(), {
      method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' },
      body: JSON.stringify({ tenant_id: '5', scene_id: scene, resource_type: resourceType })
    });
    const json = await res.json().catch(() => null);
    if (res.status !== 200 || !json || json.code !== 0) {
      throw new Error('prepare_upload 失败：' + describeErr(json, res.status));
    }
    const data = (json && json.data) || {};
    const raw = data.upload_auth_token;
    if (!data.service_id) throw new Error('prepare_upload 未返回 service_id：' + shapeOf(data));
    if (!raw || typeof raw !== 'object' || !raw.access_key || !raw.secret_key || !raw.session_token) {
      throw new Error('prepare_upload 未返回可用的 upload_auth_token（需要 access_key / secret_key / session_token）：' + shapeOf(data));
    }
    // 凭据里混入空白/换行/制表符会让 Authorization 头变成非法格式（ImageX 直接回
    // InvalidAuthorization），这里先清洗：去掉首尾空白，并删掉 CR / LF / TAB。
    const tidy = (value) => String(value == null ? '' : value)
      .trim()
      .split(String.fromCharCode(13)).join('')
      .split(String.fromCharCode(10)).join('')
      .split(String.fromCharCode(9)).join('');
    const cred = {
      access_key: tidy(raw.access_key),
      secret_key: tidy(raw.secret_key),
      session_token: tidy(raw.session_token)
    };
    if (!/^[A-Za-z0-9+/=_-]{8,256}$/.test(cred.access_key)) {
      throw new Error('prepare_upload 返回的 access_key 含非法字符（长度 ' + cred.access_key.length + '），SigV4 头无法成立');
    }
    return { serviceId: data.service_id, cred: cred, apiHost: data.upload_host || '' };
  };

  const normalizeHost = (value) => {
    let h = String(value || '');
    if (h.indexOf('https://') === 0) h = h.slice(8);
    else if (h.indexOf('http://') === 0) h = h.slice(7);
    while (h && h.charAt(h.length - 1) === '/') h = h.slice(0, -1);
    return h;
  };

  // 站点自己的 fetch 被埋点/拦截器包过一层（非原生），个别环境会往请求里追加
  // Authorization，两个 scheme 拼在一起 ImageX 就判 “Invalid 'Authorization' header”。
  // 这里准备一个同源隐藏 iframe 的原生 fetch，作为主链路失败后的干净通道。
  let nativeFetch = null;
  const getNativeFetch = () => {
    if (nativeFetch) return nativeFetch;
    try {
      const frame = document.createElement('iframe');
      frame.style.display = 'none';
      frame.setAttribute('aria-hidden', 'true');
      frame.src = 'about:blank';
      (document.body || document.documentElement).appendChild(frame);
      const win = frame.contentWindow;
      nativeFetch = win && typeof win.fetch === 'function' ? win.fetch.bind(win) : null;
    } catch (e) {
      nativeFetch = null;
    }
    return nativeFetch;
  };

  const uploadImage = async (base64, fileName, mime) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const fileSize = bytes.length;
    const crcHex = crc32Hex(bytes);
    // 扩展名以真实 mime 为准（素材库里的图可能是 jpg/webp，但文件名被写成 .png）
    let extension = '.png';
    if (mime === 'image/jpeg') extension = '.jpg';
    else if (mime === 'image/webp') extension = '.webp';
    else if (mime === 'image/gif') extension = '.gif';
    else if (mime === 'image/png') extension = '.png';
    else if (fileName && fileName.indexOf('.') >= 0) extension = '.' + String(fileName).split('.').pop().toLowerCase();
    const displayName = fileName || ('image' + extension);

    const failures = [];
    let authIssue = false;
    let transportIssue = false;
    let lastAuth = '';

    const routeUrlOf = (label, cred) => (
      label === 'direct'
        ? (cred.apiHost ? 'https://' + normalizeHost(cred.apiHost) + '/' : '')
        : (label === 'top-abs' ? GW_ORIGIN + TOP_PATH : TOP_PATH)
    );

    const buildApplyQuery = (cred, withCommon) => {
      const q = new URLSearchParams();
      q.set('Action', 'ApplyImageUpload');
      q.set('Version', '2018-08-01');
      q.set('ServiceId', cred.serviceId);
      q.set('NeedFallback', 'true');
      q.set('FileSize', String(fileSize));
      q.set('FileExtension', extension);
      q.set('s', Math.random().toString(36).slice(2, 12));
      if (withCommon) common().forEach((value, key) => { if (!q.has(key)) q.set(key, value); });
      return q.toString();
    };

    const runApplyRoute = async (label, cred, transport) => {
      const base = routeUrlOf(label, cred);
      if (!base) return null;
      const url = base + '?' + buildApplyQuery(cred, label !== 'direct');
      const amzDate = amzNow();
      const doFetch = transport || fetch;
      try {
        // 时间戳必须是 YYYYMMDDTHHMMSSZ；被注入层的转义搞坏时会退化成 "Z"，
        // 那样 Credential 的日期段非法，网关只会回 “Invalid 'Authorization' header”。
        if (typeof amzDate !== 'string' || amzDate.length !== 16 || amzDate.charAt(8) !== 'T' || amzDate.charAt(15) !== 'Z') {
          failures.push(label + ': 时间戳异常 ' + String(amzDate));
          authIssue = true;
          return null;
        }
        const authorization = await signVolc('GET', url, amzDate, cred.cred, null);
        lastAuth = authorization;
        // 先自检：InvalidAuthorization 只会来自「头结构不合法」，发出去之前就拦住
        const mark = authorization.indexOf(', SignedHeaders=');
        const credentialPart = mark > 0 ? authorization.slice('AWS4-HMAC-SHA256 Credential='.length, mark) : '';
        if (authorization.indexOf('AWS4-HMAC-SHA256 Credential=') !== 0 || mark < 0
          || authorization.indexOf(', Signature=') < 0 || credentialPart.split('/').length !== 5) {
          failures.push(label + ': 签名串结构异常（段数=' + credentialPart.split('/').length + '）' + credentialPart.slice(0, 80));
          authIssue = true;
          return null;
        }
        const res = await doFetch(url, {
          method: 'GET',
          credentials: label === 'direct' ? 'omit' : 'include',
          headers: {
            'X-Amz-Date': amzDate,
            'x-amz-security-token': cred.cred.session_token,
            Authorization: authorization
          }
        });
        const text = await res.text().catch(() => '');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        if (res.status === 200 && json && json.Result) return { label: label, json: json, transport: transport || null };
        const reason = describeErr(json, res.status);
        failures.push(label + (transport ? '(原生fetch)' : '') + ': ' + reason);
        if (/InvalidAuthorization|SignatureDoesNotMatch|MissingAuthorization|InvalidAccessKey/i.test(reason)) authIssue = true;
      } catch (e) {
        const message = String((e && e.message) || e);
        failures.push(label + (transport ? '(原生fetch)' : '') + ': ' + message);
        if (/Failed to fetch|NetworkError|Load failed|TypeError/i.test(message)) transportIssue = true;
      }
      return null;
    };

    const applyRoutesOf = (cred) => (cred.apiHost ? ['top', 'top-abs', 'direct'] : ['top', 'top-abs']);

    let credential = null;
    let transport = null;
    try {
      credential = await prepareUpload(2, '5', null);
    } catch (prepareError) {
      const message = String((prepareError && prepareError.message) || prepareError);
      const nativeTransport = getNativeFetch();
      if (!nativeTransport) throw prepareError;
      failures.push('prepare_upload: ' + message);
      transportIssue = true;
      transport = nativeTransport;
      credential = await prepareUpload(2, '5', transport);
    }
    let applied = null;
    // 第 1 轮：普通 fetch + 当前凭据；第 2 轮（鉴权类失败或连不上时）：换新凭据并
    // 切换通道（页面 fetch ⇄ 同源 iframe 原生 fetch），避开站点对请求头的污染。
    for (let pass = 0; pass < 2 && !applied; pass += 1) {
      if (pass === 1) {
        if (!authIssue && !transportIssue) break;
        failures.length = 0;
        authIssue = false;
        transportIssue = false;
        transport = transport ? null : getNativeFetch();
        credential = await prepareUpload(2, '5', transport);
      }
      for (const label of applyRoutesOf(credential)) {
        if (applied) break;
        applied = await runApplyRoute(label, credential, transport);
      }
    }
    if (!applied) {
      const error = new Error(
        'ApplyImageUpload 失败：' + failures.join('；') +
        ' | host=' + (credential.apiHost || '(空)') + ' serviceId=' + credential.serviceId +
        ' bytes=' + fileSize + ' ext=' + extension +
        ' | cred(ak 长度 ' + String(credential.cred.access_key || '').length +
        '，sk ' + String(credential.cred.secret_key || '').length + ' 字符, st ' +
        String(credential.cred.session_token || '').length + ' 字符)' +
        ' | auth=' + String(lastAuth || '(未生成)')
      );
      error.blocked = /verify|7100220/i.test(failures.join(' '));
      throw error;
    }

    const addr = (applied.json.Result.UploadAddress || {});
    const store = (addr.StoreInfos || [])[0];
    if (!store) throw new Error('ApplyImageUpload 缺少 StoreInfos');
    const innerNodes = (((applied.json.Result.InnerUploadAddress || {}).UploadNodes) || [])[0] || {};
    const sessionKey = addr.SessionKey;
    const storeUri = store.StoreUri;
    const authToken = store.Auth;

    const hostCandidates = [];
    const pushHost = (value) => {
      const clean = normalizeHost(value);
      if (clean && hostCandidates.indexOf(clean) < 0) hostCandidates.push(clean);
    };
    (addr.UploadHosts || []).forEach(pushHost);
    pushHost(innerNodes.UploadHost);
    pushHost(credential.apiHost);

    const targets = [];
    hostCandidates.forEach((clean) => {
      const a = 'https://' + clean + '/upload/v1/' + storeUri;
      const b = 'https://' + clean + '/' + storeUri;
      if (targets.indexOf(a) < 0) targets.push(a);
      if (targets.indexOf(b) < 0) targets.push(b);
    });
    let uploaded = false;
    const uploadErrors = [];
    const uploadFetch = applied.transport || fetch;
    for (const target of targets) {
      if (uploaded) break;
      for (const method of ['POST', 'PUT']) {
        if (uploaded) break;
        try {
          const res = await uploadFetch(target, {
            method,
            headers: { Authorization: authToken, 'Content-CRC32': crcHex, 'Content-Type': mime || 'application/octet-stream' },
            body: bytes
          });
          if (res.ok) uploaded = true;
          else uploadErrors.push(method + ' ' + res.status);
        } catch (e) {
          uploadErrors.push(method + ' ' + String((e && e.message) || e));
        }
      }
    }
    if (!uploaded) throw new Error('素材直传失败：' + uploadErrors.join('；'));

    // Commit 必须回到 Apply 成功的那条 route，保持 Cookie / 鉴权口径一致
    const commitBase = routeUrlOf(applied.label, credential);
    const commitQuery = new URLSearchParams();
    commitQuery.set('Action', 'CommitImageUpload');
    commitQuery.set('Version', '2018-08-01');
    commitQuery.set('ServiceId', credential.serviceId);
    if (applied.label !== 'direct') common().forEach((value, key) => { if (!commitQuery.has(key)) commitQuery.set(key, value); });
    const commitUrl = commitBase + '?' + commitQuery.toString();
    const commitDate = amzNow();
    const commitBody = JSON.stringify({ SessionKey: sessionKey });
    const commitHash = await sha256Hex(commitBody);
    const commitAuth = await signVolc('POST', commitUrl, commitDate, credential.cred, commitHash);
    const commitRes = await (applied.transport || fetch)(commitUrl, {
      method: 'POST',
      credentials: applied.label === 'direct' ? 'omit' : 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Amz-Date': commitDate,
        'x-amz-security-token': credential.cred.session_token,
        'X-Amz-Content-Sha256': commitHash,
        Authorization: commitAuth
      },
      body: commitBody
    });
    const commitText = await commitRes.text().catch(() => '');
    let commitJson = null;
    try { commitJson = JSON.parse(commitText); } catch (e) { commitJson = null; }
    if (commitRes.status !== 200 || !commitJson || !commitJson.Result) {
      throw new Error('CommitImageUpload 失败：' + describeErr(commitJson, commitRes.status) + ' | route=' + applied.label);
    }
    const results = (commitJson.Result.Results || [])[0] || {};
    const plugin = (commitJson.Result.PluginResult || [])[0] || {};
    return {
      uri: results.Uri || plugin.ImageUri || storeUri,
      name: displayName,
      width: plugin.ImageWidth || 0,
      height: plugin.ImageHeight || 0
    };
  };
  return { post, guestReady, pickUrl, uploadImage, query: () => common().toString() };
})();
`;

export interface CanvasImageInput {
  dataUrl: string;
  name?: string;
}

export interface CanvasCreateParams {
  prompt: string;
  ratio: string;
  duration: number;
  images?: CanvasImageInput[];
  /** 可选：已登录豆包会话的 cookie（不传就读本地保存的那份；都没有则走纯游客身份） */
  sessionCookies?: DoubaoSessionCookie[];
  /** 多开账号：用该账号的持久化 profile（登录态在目录里，优先于 cookie） */
  accountId?: string;
  /** 画布接口的 use_model（默认 seedance_v2.0，即 Seedance 2.0 Fast） */
  model?: string;
  /** 清晰度（720p / 1080p / 480p），留空不传 video_param.resolution */
  resolution?: string;
  /** 单条任务最多带多少张参考图（默认 MAX_CANVAS_IMAGES） */
  maxImages?: number;
  /** 轮询上限（毫秒），默认 15 分钟 */
  timeoutMs?: number;
}

export interface CanvasTaskRef {
  conversationId: string;
  workspaceId: string;
  itemId: string;
  requestId: string;
}

export type CanvasStage = 'boot' | 'guest' | 'upload' | 'canvas' | 'submit' | 'polling' | 'done';

export interface CanvasProgress {
  stage: CanvasStage;
  percent: number;
  detail?: string;
}

export type CanvasStatus =
  | { status: 'completed'; videoUrl: string; definition?: string }
  | { status: 'failed'; failReason: string }
  | { status: 'processing'; assetStatus?: number; detail?: string };

/** 单次轮询的判定结果：区分「出片 / 处理中 / 可重试抖动 / 明确失败 / 风控」 */
export type CanvasPollOutcome =
  | { kind: 'ready'; videoUrl: string; definition?: string; duration?: number }
  | { kind: 'failed'; reason: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'processing'; detail: string; assetStatus?: number; taskStatus?: number }
  | { kind: 'transient'; detail: string };

/** 单个任务最多带多少张参考素材（豆包画布上限按 20 张设计） */
export const MAX_CANVAS_IMAGES = 20;
/** 每批 evaluate 上传几张：分批才能报进度、单批数据量可控（避免超大 CDP 消息）、失败可单独重试 */
const UPLOAD_CHUNK_SIZE = 2;
/** 单张素材上传失败后的额外重试次数 */
const UPLOAD_IMAGE_RETRY = 2;

const createScript = (params: CanvasCreateParams, ratio: string, width: number, height: number) => `
(async () => {
  ${PAGE_HELPERS}
  const created = await __dc.post('/creativity/canvas_workspace/doc/create', {
    conversation_id: '0', title: '新画布', initial_assets: [],
    create_new_conversation: true, conversation_init_ext: JSON.stringify({})
  });
  const conversationId = String(created.conversation_id);
  const workspaceId = String(created.snapshot.canvas_workspace_id);
  const current = await __dc.post('/creativity/canvas_workspace/doc/get', {
    conversation_id: conversationId, canvas_workspace_id: workspaceId, need_idgen_session: true
  });
  const version = current.snapshot.version;
  const idgen = current.idgen_session;
  const itemId = crypto.randomUUID().replace(/-/g, '').slice(0, 8) + '-' + idgen + '-0202';
  const now = Math.floor(Date.now() / 1000);
  const item = {
    id: itemId, type: 102, title: '视频', frame_id: '',
    transform: { x: 0, y: 0, width: ${width}, height: ${height}, rotation: 0, z_index: 0, flip_horizontal: false, flip_vertical: false },
    status: 1, version: 1, created_by: 2, ext: {},
    asset: { asset_key: '', asset_short_url: '', type: 2, ext: {}, status: 0, video_info: {} }
  };
  const act = await __dc.post('/creativity/canvas_workspace/doc/actions', {
    canvas_workspace_id: workspaceId, workspace_version: version,
    actions: [{ type: 101, base_version: '0', target_item: item }]
  });
  // doc/actions 会把画布版本往前推（例如 1 → 2）。提交生成要用「建完节点之后」的版本，
  // 带建节点之前的旧版本属于过期写入，服务端可能直接丢弃。
  const versionAfter = String((act && act.workspace_version) || version);
  return {
    ok: true, conversationId, workspaceId, itemId, workspaceVersion: versionAfter,
    versionBefore: String(version),
    item, now, prompt: ${JSON.stringify(params.prompt)}, ratio: '${ratio}', duration: ${params.duration}
  };
})().catch(e => ({ ok: false, error: String((e && e.message) || e), blocked: Boolean(e && e.blocked) }))
`;

/**
 * 分批上传素材（页面内执行）
 * 单张失败只记录、不中断整批 —— 20 张里偶发一两张失败不会把整个任务废掉。
 */
const uploadChunkScript = (chunk: Array<{ index: number; name: string; dataUrl: string }>) => `
(async () => {
  ${PAGE_HELPERS}
  const items = ${JSON.stringify(chunk)};
  const results = [];
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    try {
      const comma = item.dataUrl.indexOf(',');
      const meta = item.dataUrl.slice(5, comma);
      const mime = (meta.split(';')[0] || 'image/png');
      const uploaded = await __dc.uploadImage(item.dataUrl.slice(comma + 1), item.name, mime);
      results.push({ index: item.index, ok: true, uri: uploaded.uri, width: uploaded.width || 0, height: uploaded.height || 0 });
    } catch (e) {
      results.push({ index: item.index, ok: false, error: String((e && e.message) || e) });
    }
  }
  return { ok: true, results: results };
})().catch(e => ({ ok: false, error: String((e && e.message) || e) }))
`;

/** 提交画布任务（页面内执行）：attachments 已经由分批上传拿到 uri */
const submitScript = (session: {
  conversationId: string; workspaceId: string; requestId: string; workspaceVersion: string;
  item: unknown; now: number; prompt: string; ratio: string; duration: number;
  model: string; resolution: string;
  attachments: Array<{ attachment_type: number; image: { uri: string; width: number; height: number } }>;
}) => `
(async () => {
  ${PAGE_HELPERS}
  const session = ${JSON.stringify({
    conversationId: session.conversationId,
    workspaceId: session.workspaceId,
    item: session.item,
    now: session.now,
    prompt: session.prompt,
    ratio: session.ratio,
    duration: session.duration,
    model: session.model,
    resolution: session.resolution,
    attachments: session.attachments,
    requestId: session.requestId,
    workspaceVersion: session.workspaceVersion,
  })};
  // 提交前重新读一次画布版本：实测一次读 version 连发多个会被判 11903（version conflict），
  // 每次都拿最新 snapshot 再提交才稳。
  let workspaceVersion = session.workspaceVersion;
  let bindingItem = session.item;
  try {
    const latest = await __dc.post('/creativity/canvas_workspace/doc/get', {
      conversation_id: session.conversationId,
      canvas_workspace_id: session.workspaceId,
      need_idgen_session: false
    });
    const snap = (latest && latest.snapshot) || {};
    if (snap.version) workspaceVersion = String(snap.version);
    const items = (snap.doc && snap.doc.items) || {};
    const freshItem = items[(session.item && session.item.id) || ''];
    if (freshItem) bindingItem = Object.assign({}, freshItem, { asset: session.item.asset });
  } catch (e) { /* 读不到就用建节点时拿到的版本，提交仍会尝试 */ }
  // 清晰度是可选字段：留空就不带，避免给画布接口塞空值
  const videoParam = { duration: session.duration, ratio: session.ratio };
  if (session.resolution) videoParam.resolution = session.resolution;
  const res = await __dc.post('/creativity/canvas_workspace/tool/exec', {
    canvas_workspace_id: session.workspaceId,
    biding_item: Object.assign({}, bindingItem, { created_at: String(session.now), updated_at: String(session.now), source_item_version: '0' }),
    execute_request: {
      request_id: session.requestId,
      operation: {
        canvas_type: 50, generate_type: 1,
        prompt: session.prompt,
        attachments: session.attachments,
        use_model: session.model || '${CANVAS_MODEL}',
        video_param: videoParam
      },
      canvas_context: { conversation_id: session.conversationId, trigger_scene: 'infinite_canvas_video_generator' }
    },
    callback_args: crypto.randomUUID(),
    workspace_version: workspaceVersion
  });
  // tool/exec 的响应里已经带了受理结果：task_snapshot.task_status + binding_item.asset.gen_task_info
  // gen_task_info.code=3 → 权益不足（服务端调度阶段拒绝），可以立刻报错，不用等轮询超时。
  const taskSnapshot = (res && res.task_snapshot) || null;
  const boundAsset = (res && res.binding_item && res.binding_item.asset) || null;
  const genInfo = (boundAsset && boundAsset.gen_task_info) || null;
  const echoModel = (taskSnapshot && taskSnapshot.req_operation && taskSnapshot.req_operation.use_model) || '';
  return {
    ok: true,
    empty: !res,
    workspaceVersion: workspaceVersion,
    taskStatus: taskSnapshot ? Number(taskSnapshot.task_status || 0) : null,
    genCode: genInfo ? Number(genInfo.code || 0) : null,
    genMsg: genInfo ? String(genInfo.message || genInfo.msg || '') : '',
    echoModel: String(echoModel || '')
  };
})().catch(e => ({
  ok: false,
  error: String((e && e.message) || e),
  blocked: Boolean(e && e.blocked),
  empty: Boolean(e && e.empty),
  http: (e && e.http) || 0,
  contentType: (e && e.contentType) || '',
  len: typeof (e && e.len) === 'number' ? e.len : -1,
  logid: (e && e.logid) || ''
}))
`;

/**
 * 提交后回查：区分「豆包真的没受理」和「受理了但网关把响应吃掉了」
 * 判据：画布版本前进（submit 会推进版本）或节点上出现了 asset 内容 → 已受理。
 */
const verifySubmitScript = (ref: CanvasTaskRef, baseVersion: string) => `
(async () => {
  ${PAGE_HELPERS}
  const out = { ok: true, accepted: false, version: '', itemFound: false, assetKeys: 0, videoUrl: '', tries: [] };
  const base = Number(${JSON.stringify(baseVersion)} || 0);
  for (let i = 0; i < 4; i += 1) {
    if (i > 0) await new Promise(r => setTimeout(r, 1200 * i));
    try {
      const data = await __dc.post('/creativity/canvas_workspace/doc/get', {
        conversation_id: ${JSON.stringify(ref.conversationId)},
        canvas_workspace_id: ${JSON.stringify(ref.workspaceId)},
        need_idgen_session: false
      });
      const items = (data && data.snapshot && data.snapshot.doc && data.snapshot.doc.items) || {};
      const own = items[${JSON.stringify(ref.itemId)}] || null;
      const version = String((data && data.snapshot && data.snapshot.version) || '');
      const assetKeys = own && own.asset ? Object.keys(own.asset).length : 0;
      const url = own ? __dc.pickUrl(own.asset) : '';
      out.version = version;
      out.itemFound = Boolean(own);
      out.assetKeys = assetKeys;
      out.videoUrl = url || '';
      out.tries.push((version || '-') + '/' + assetKeys);
      if (url || (base > 0 && Number(version) > base)) { out.accepted = true; return out; }
    } catch (e) {
      out.tries.push('err');
    }
  }
  return out;
})().catch(e => ({ ok: false, error: String((e && e.message) || e) }))
`;

/**
 * 单次画布扫描（页面内执行）
 * 原则：不依赖单一节点 —— 每次把整块画布的卡片全扫一遍，按 request_id / itemId 认领本任务，
 * 再取「最新一张视频卡」兜底；这样节点被替换、id 变化、结果挂到新卡上都不会漏。
 * 返回里带 cards（每张卡的 status/gen/model 摘要），失败原因直接从卡片与响应体里取。
 */
const pollScript = (ref: CanvasTaskRef) => `
(async () => {
  ${PAGE_HELPERS}
  const started = Date.now();
  const decodeB64Url = (value) => {
    try {
      const s = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
      const binary = atob(s + '='.repeat((4 - s.length % 4) % 4));
      return new TextDecoder('utf-8', { fatal: false }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
    } catch (e) { return ''; }
  };
  let res, text;
  try {
    res = await fetch('/creativity/canvas_workspace/doc/get?' + __dc.query(), {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json', 'Agw-Js-Conv': 'str' },
      body: JSON.stringify({ req: {
        conversation_id: ${JSON.stringify(ref.conversationId)},
        canvas_workspace_id: ${JSON.stringify(ref.workspaceId)},
        need_idgen_session: false
      } })
    });
    text = await res.text();
  } catch (e) {
    return { ok: false, transport: true, error: String((e && e.message) || e), host: location.host };
  }

  let json = null;
  try { json = JSON.parse(text); } catch (e) { json = null; }
  const data = (json && json.data) || null;
  const snapshot = (data && data.snapshot) || {};
  const items = (snapshot.doc && snapshot.doc.items) || {};
  const ids = Object.keys(items);
  const watchId = ${JSON.stringify(ref.itemId)};
  const watchReq = ${JSON.stringify(ref.requestId)};

  const cards = ids.map((id) => {
    const it = items[id] || {};
    const a = it.asset || {};
    const vi = a.video_info || {};
    let model = vi.video_model;
    if (typeof model === 'string') { try { model = JSON.parse(model); } catch (e) { model = null; } }
    const list = (model && model.video_list) || {};
    let url = '';
    let definition = '';
    Object.keys(list).forEach((key) => {
      const vv = list[key] || {};
      const raw = vv.main_url || vv.backup_url || vv.url || '';
      const u = /^https?:/i.test(raw) ? raw : decodeB64Url(raw);
      if (u && /^https?:/i.test(u) && !url) { url = u; definition = String(vv.definition || ''); }
    });
    return {
      id: id,
      type: Number(it.type || 0),
      created: Number(it.created_at || 0),
      title: String(it.title || ''),
      assetKey: String(a.asset_key || ''),
      status: Number(a.status || 0),
      genCode: a.gen_task_info ? Number(a.gen_task_info.code || 0) : null,
      genMsg: a.gen_task_info ? String(a.gen_task_info.message || a.gen_task_info.msg || '') : '',
      modelStatus: model ? Number(model.status || 0) : null,
      modelMsg: model ? String(model.status_msg || model.message || '') : '',
      duration: model ? Number(model.video_duration || 0) : 0,
      url: url,
      definition: definition
    };
  });

  // 认领本任务：asset_key / id 里带 request_id 或 itemId 的那张；否则取最新一张视频卡
  const matches = (c) => (c.id === watchId)
    || (watchReq && c.assetKey.indexOf(watchReq) >= 0)
    || (watchId && c.assetKey.indexOf(watchId) >= 0);
  const videoCards = cards.filter((c) => c.type === 102 || c.url);
  videoCards.sort((a, b) => b.created - a.created);
  const mine = cards.filter(matches)[0] || videoCards[0] || null;

  const decision = (json && json.decision && json.decision.type)
    || (data && data.decision && data.decision.type) || '';

  return {
    ok: true,
    host: location.host,
    http: res.status,
    code: json ? json.code : null,
    msg: String((json && (json.msg || json.message)) || ''),
    decision: String(decision),
    itemCount: ids.length,
    cards: cards.map((c) => (c.id.slice(0, 26) + '|st' + c.status + '|g' + (c.genCode === null ? '-' : c.genCode) + '|m' + (c.modelStatus === null ? '-' : c.modelStatus) + (c.url ? '|URL' : ''))),
    found: Boolean(mine),
    mine: mine,
    videoUrl: mine ? mine.url : '',
    definition: mine ? mine.definition : '',
    duration: mine ? mine.duration : 0,
    assetStatus: mine ? mine.status : 0,
    genCode: mine ? mine.genCode : null,
    genMsg: mine ? mine.genMsg : '',
    modelStatus: mine ? mine.modelStatus : null,
    modelMsg: mine ? mine.modelMsg : '',
    taskMessage: mine ? (mine.modelMsg || mine.genMsg || '') : '',
    ms: Date.now() - started
  };
})().catch(e => {
  const msg = String((e && e.message) || e);
  const fatal = /SyntaxError|Invalid regular|is not defined|Cannot read propert/i.test(msg);
  return { ok: false, transport: !fatal, fatal: fatal, error: msg, host: location.host };
})
`;

const guestScript = `
(() => { ${PAGE_HELPERS} return __dc.guestReady(); })()
`;

export interface CanvasHandle {
  stop: () => Promise<void>;
}

/**
 * 把登录态 cookie 注入后台浏览器（CDP Network.setCookie）
 * 用 url 而不是 domain：豆包会话里既有 .doubao.com 的域 cookie，也有 www.doubao.com 的 host-only cookie，
 * 统一按 https://www.doubao.com/ 写入，接口调用全在这个 host 上，命中率最高。
 */
async function injectSessionCookies(
  cdp: CdpClient,
  cookies: DoubaoSessionCookie[],
): Promise<{ injected: number; failed: string[] }> {
  const failed: string[] = [];
  if (!cookies.length) return { injected: 0, failed };
  try { await cdp.send('Network.enable', {}, 15000); } catch { /* 老版本 CDP 没有也能继续 */ }
  let injected = 0;
  for (const cookie of cookies) {
    try {
      const res = await cdp.send('Network.setCookie', {
        name: cookie.name,
        value: cookie.value,
        url: 'https://www.doubao.com/',
        path: '/',
        secure: true,
      }, 15000);
      if (res && res.success) injected += 1;
      else failed.push(cookie.name);
    } catch {
      failed.push(cookie.name);
    }
  }
  return { injected, failed };
}

/** 读回浏览器里当前真实存在的 cookie 名（httpOnly 也能读到，document.cookie 读不到） */
async function readBrowserCookieNames(cdp: CdpClient): Promise<string[]> {
  const list = await readBrowserCookies(cdp);
  return list.map((item) => item.name);
}

/**
 * 优雅关闭浏览器：先 CDP Browser.close，让 Chrome 把 cookie 刷盘，
 * 再兜底 taskkill。强制 kill 会丢掉刚写入的登录态（实测过）。
 */
async function gracefulClose(cdp: CdpClient | null): Promise<void> {
  if (!cdp) return;
  try { await cdp.send('Browser.close', {}, 8000); } catch { /* 已经关了 / 不支持 */ }
  try { cdp.close(); } catch { /* ignore */ }
  await sleep(1200);
}

async function readBrowserCookies(cdp: CdpClient): Promise<DoubaoSessionCookie[]> {
  try {
    await cdp.send('Network.enable', {}, 15000);
    const res = await cdp.send('Network.getCookies', {
      urls: ['https://www.doubao.com/', 'https://www.doubao.com/chat/'],
    }, 15000);
    const list: any[] = Array.isArray(res?.cookies) ? res.cookies : [];
    return list
      .map((item) => ({ name: String(item?.name || ''), value: String(item?.value || '') }))
      .filter((item) => item.name && item.value);
  } catch {
    return [];
  }
}

/**
 * 扫码登录获取：弹一个真实浏览器窗口（非 headless），用户在窗口里登录豆包，
 * 登录成功后自动把 cookie 读出来保存。适合「本机浏览器没登录 / 浏览器开着读不到 cookie」的情况。
 */
export async function captureDoubaoSessionByLogin(timeoutMs = 180000): Promise<{
  ok: boolean;
  raw: string;
  names: string[];
  detail: string;
}> {
  const profile = `login-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  let cdp: CdpClient | null = null;
  try {
    const port = await invoke<number>('doubao_browser_start', { profile, headless: false });
    cdp = await CdpClient.attach(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable').catch(() => undefined);
    await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await sleep(2500);
      const cookies = await readBrowserCookies(cdp);
      const names = cookies.map((item) => item.name);
      const login = names.some((name) => ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'].includes(name));
      if (login) {
        return {
          ok: true,
          raw: cookies.map((item) => `${item.name}=${item.value}`).join('; '),
          names,
          detail: `登录成功，已获取 ${cookies.length} 个 cookie`,
        };
      }
    }
    return { ok: false, raw: '', names: [], detail: `窗口里 ${Math.round(timeoutMs / 1000)} 秒内没有检测到登录` };
  } finally {
    await gracefulClose(cdp);
    try { await invoke('doubao_browser_stop', { profile }); } catch { /* ignore */ }
    try { await invoke('doubao_reset_guest', { profile }); } catch { /* ignore */ }
  }
}

/**
 * 自动获取登录态：从本机 Edge / Chrome 的 profile 副本里把豆包 cookie 读出来
 * （Rust 侧只负责复制 profile 并起浏览器，cookie 由浏览器自己解密）
 * 浏览器有多份 profile 时会逐个试，直到找到真正登录过豆包的那一份。
 */
export async function importDoubaoSessionFromBrowser(): Promise<{
  ok: boolean;
  raw: string;
  names: string[];
  loginPresent: boolean;
  hasFingerprint: boolean;
  sourceProfile: string;
  detail: string;
}> {
  let total = 1;
  let lastDetail = '这台机器上没有找到可用的浏览器登录数据';
  for (let index = 0; index < Math.min(total, 5); index += 1) {
    let started: { port: number; profile: string; tempDir: string; sourceProfile: string; total?: number } | null = null;
    let cdp: CdpClient | null = null;
    try {
      const boot = await invoke<{ port: number; profile: string; tempDir: string; sourceProfile: string; total?: number }>(
        'doubao_import_session_start',
        { index },
      );
      started = boot;
      total = Number(boot.total) || 1;
      cdp = await CdpClient.attach(boot.port);
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Network.enable').catch(() => undefined);
      // 打开一次豆包：让浏览器把 profile 里的会话带起来，顺便看页面是不是登录态
      await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' }).catch(() => undefined);
      await sleep(6000);
      const cookies = await readBrowserCookies(cdp);
      const names = cookies.map((item) => item.name);
      const loginPresent = names.some((name) => ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'].includes(name));
      const hasFingerprint = names.includes('s_v_web_id');
      if (loginPresent) {
        const page = await cdp.evaluate<{ loginButton: boolean }>(`
          (() => {
            const text = String(document.body && document.body.innerText || '');
            return { loginButton: /(^|\\n)\\s*登录\\s*(\\n|$)/.test(text) };
          })()
        `).catch(() => null);
        const raw = cookies.map((item) => `${item.name}=${item.value}`).join('; ');
        const detail = page && page.loginButton
          ? `读到 ${cookies.length} 个 cookie（含 sessionid），但页面仍显示未登录，cookie 可能已过期`
          : `已从浏览器读到 ${cookies.length} 个 cookie（含登录态）`;
        return { ok: true, raw, names, loginPresent, hasFingerprint, sourceProfile: boot.sourceProfile, detail };
      }
      lastDetail = cookies.length
        ? `第 ${index + 1} 份浏览器数据只有 ${cookies.length} 个 cookie，没有 sessionid（没登录过豆包）`
        : `第 ${index + 1} 份浏览器数据里没有豆包 cookie`;
    } catch (e: any) {
      lastDetail = String(e?.message || e || '读取浏览器登录数据失败');
      if (/读不到 LOCALAPPDATA|没找到 Edge \/ Chrome/.test(lastDetail)) break;
    } finally {
    await gracefulClose(cdp);
      if (started) {
        const done = started;
        try {
          await invoke('doubao_import_session_cleanup', { profile: done.profile, tempDir: done.tempDir });
        } catch { /* ignore */ }
      }
    }
  }
  return {
    ok: false,
    raw: '',
    names: [],
    loginPresent: false,
    hasFingerprint: false,
    sourceProfile: '',
    detail: `没有在浏览器里找到豆包登录态（试了 ${Math.min(total, 5)} 份 profile）。${lastDetail}。请先在 Edge / Chrome 里打开 doubao.com 并登录，再点「自动获取」`,
  };
}

/** 启动一次性游客环境（后台无窗口），返回 CDP 客户端 */
async function bootGuest(
  onProgress: (p: CanvasProgress) => void,
  sessionCookies: DoubaoSessionCookie[] = [],
): Promise<{ cdp: CdpClient; profile: string; sessionInjected: number; sessionFailed: string[] }> {
  const profile = `g-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  onProgress({ stage: 'boot', percent: 4, detail: '正在启动豆包环境' });
  const port = await invoke<number>('doubao_browser_start', { profile, headless: true });
  const cdp = await CdpClient.attach(port);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  let sessionInjected = 0;
  let sessionFailed: string[] = [];
  if (sessionCookies.length) {
    onProgress({ stage: 'guest', percent: 6, detail: `正在注入豆包登录态（${sessionCookies.length} 个 cookie）` });
    const injected = await injectSessionCookies(cdp, sessionCookies);
    sessionInjected = injected.injected;
    sessionFailed = injected.failed;
  }
  onProgress({ stage: 'guest', percent: 8, detail: '正在打开豆包页面' });
  await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });

  let ready = false;
  let reloaded = false;
  let hostFixed = false;
  const started = Date.now();
  while (Date.now() - started < 75000) {
    await sleep(1500);
    try {
      const state = await cdp.evaluate<{ cookie: boolean; device: boolean; readyState: string; host: string }>(guestScript);
      const host = String(state?.host || '').split(':')[0].toLowerCase();
      // 豆包会把 doubao.com 301 到 www.doubao.com：跨域跳转会丢掉 Authorization 头，
      // 上传素材时就会变成 “ApplyImageUpload 400 / 100024”。这里把页面钉死在 www 上。
      if (host && host !== 'www.doubao.com') {
        if (!hostFixed) {
          hostFixed = true;
          await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
        }
        continue;
      }
      if (state && (state.cookie || state.device)) { ready = true; break; }
      if (!reloaded && state && state.readyState === 'complete') {
        reloaded = true;
        await cdp.send('Page.navigate', { url: 'https://www.doubao.com/' });
      }
    } catch { /* 页面还没就绪 */ }
  }
  if (!ready) throw new Error('豆包环境未就绪（页面未加载完成），请检查网络后重试');
  // 注入过登录态时，把浏览器里真实存在的 cookie 名读回来，确认 sessionid 真的落盘了
  let loginPresent = false;
  if (sessionCookies.length) {
    const names = await readBrowserCookieNames(cdp);
    loginPresent = names.some((name) => ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'].includes(name));
    onProgress({
      stage: 'guest',
      percent: 12,
      detail: loginPresent
        ? `已带上豆包登录态（${sessionInjected} 个 cookie）`
        : '登录态没写进浏览器（请检查 cookie 是否过期/格式是否正确），本次按游客身份继续',
    });
  } else {
    onProgress({ stage: 'guest', percent: 12, detail: '豆包环境已就绪' });
  }
  return { cdp, profile, sessionInjected, sessionFailed };
}

/**
 * 账号模式启动：复用该账号自己的 profile 目录（登录态就在目录里，不用 cookie）
 * 静默无窗口，专供生成任务使用。
 */
async function bootAccount(
  onProgress: (p: CanvasProgress) => void,
  accountId: string,
  headless = true,
): Promise<{ cdp: CdpClient; profileKey: string; loginPresent: boolean }> {
  onProgress({ stage: 'boot', percent: 4, detail: '正在启动豆包账号环境（静默）' });
  const port = await invoke<number>('doubao_account_launch', { account: accountId, headless });
  const cdp = await CdpClient.attach(port);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });

  const LOGIN_NAMES = ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'];
  let loginPresent = false;
  let hostFixed = false;
  const started = Date.now();
  while (Date.now() - started < 60000) {
    await sleep(1500);
    try {
      const state = await cdp.evaluate<{ readyState: string; host: string }>(guestScript);
      const host = String(state?.host || '').split(':')[0].toLowerCase();
      if (host && host !== 'www.doubao.com') {
        if (!hostFixed) {
          hostFixed = true;
          await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
        }
        continue;
      }
      const names = await readBrowserCookieNames(cdp);
      if (names.some((name) => LOGIN_NAMES.includes(name))) { loginPresent = true; break; }
      if (state?.readyState === 'complete' && Date.now() - started > 8000) break;
    } catch { /* 页面还没就绪 */ }
  }
  onProgress({
    stage: 'guest',
    percent: 12,
    detail: loginPresent ? '账号登录态已生效' : '账号未登录（请回到豆包配置里重新登录该账号）',
  });
  diagLog('账号环境 ' + accountId + ' port=' + port + ' login=' + loginPresent + ' headless=' + headless);
  return { cdp, profileKey: accountId, loginPresent };
}

/**
 * 账号登录：弹一个真实浏览器窗口（该账号的固定 profile），用户手动登录，
 * 检测到 sessionid 后自动关窗并保留 profile —— 下次生成直接复用。
 */
export async function loginDoubaoAccount(
  accountId: string,
  timeoutMs = 240000,
): Promise<{ ok: boolean; detail: string; cookieCount: number }> {
  if (!accountId) return { ok: false, detail: '账号标识为空', cookieCount: 0 };
  const port = await invoke<number>('doubao_account_launch', { account: accountId, headless: false });
  let cdp: CdpClient | null = null;
  try {
    cdp = await CdpClient.attach(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable').catch(() => undefined);
    await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await sleep(2500);
      const cookies = await readBrowserCookies(cdp);
      const names = cookies.map((item) => item.name);
      if (names.some((name) => ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'].includes(name))) {
        return { ok: true, detail: `账号已登录（${cookies.length} 个 cookie，登录态已保存到该账号）`, cookieCount: cookies.length };
      }
    }
    return { ok: false, detail: `窗口里 ${Math.round(timeoutMs / 1000)} 秒内没有检测到登录`, cookieCount: 0 };
  } finally {
    await gracefulClose(cdp);
    try { await invoke('doubao_account_stop', { account: accountId }); } catch { /* ignore */ }
  }
}

/** 删除账号：停进程 + 删 profile 目录（登录态一起清掉） */
export async function removeDoubaoAccountDir(accountId: string): Promise<void> {
  if (!accountId) return;
  await invoke('doubao_account_delete', { account: accountId });
}

/**
 * 打开账号网站：弹真实浏览器窗口并停在 doubao.com
 * 与「登录后自动关窗」不同 —— 窗口保持打开，由用户自己关；
 * 后台只负责探测登录态，一旦发现 sessionid 就把账号标记为已登录。
 */
const openAccountWatchers = new Map<string, { cdp: CdpClient; timer: number }>();

export async function openDoubaoAccountSite(
  accountId: string,
  onLoginDetected?: () => void,
): Promise<{ ok: boolean; detail: string }> {
  if (!accountId) return { ok: false, detail: '账号标识为空' };
  stopAccountWatcher(accountId);
  const port = await invoke<number>('doubao_account_launch', { account: accountId, headless: false });
  const cdp = await CdpClient.attach(port);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable').catch(() => undefined);
  await cdp.send('Page.navigate', { url: 'https://www.doubao.com/' }).catch(() => undefined);

  const LOGIN_NAMES = ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'];
  const started = Date.now();
  let notified = false;
  const timer = window.setInterval(async () => {
    if (Date.now() - started > 10 * 60 * 1000) { stopAccountWatcher(accountId); return; }
    try {
      const names = await readBrowserCookieNames(cdp);
      const loggedIn = names.some((name) => LOGIN_NAMES.includes(name));
      if (loggedIn && !notified) {
        notified = true;
        onLoginDetected?.();
      }
    } catch {
      // 窗口被用户关掉 → CDP 断开，停止探测
      stopAccountWatcher(accountId);
    }
  }, 3000);
  openAccountWatchers.set(accountId, { cdp, timer });
  return { ok: true, detail: '已打开豆包网站：登录完成后窗口不会自动关闭，登录态会被自动记住' };
}

/** 停止某个账号的登录态探测（不动浏览器窗口，窗口由用户 / 后续流程决定） */
export function stopAccountWatcher(accountId: string): void {
  const watcher = openAccountWatchers.get(accountId);
  if (!watcher) return;
  try { window.clearInterval(watcher.timer); } catch { /* ignore */ }
  openAccountWatchers.delete(accountId);
}

/** 账号额度：订阅状态 + 激励额度 + 重置卡（决定还能不能出片） */
export async function fetchDoubaoAccountQuota(accountId: string): Promise<{
  ok: boolean;
  planName: string;
  activeSubscription: boolean;
  expireAt: number;
  incentiveLeft: number;
  incentiveTotal: number;
  usageExhausted: boolean;
  resetCards: number;
  detail: string;
}> {
  const empty = {
    ok: false, planName: '', activeSubscription: false, expireAt: 0,
    incentiveLeft: 0, incentiveTotal: 0, usageExhausted: false, resetCards: 0,
    detail: '查询失败',
  };
  if (!accountId) return { ...empty, detail: '账号标识为空' };
  const port = await invoke<number>('doubao_account_launch', { account: accountId, headless: true });
  let cdp: CdpClient | null = null;
  try {
    cdp = await CdpClient.attach(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
    await sleep(6000);
    const raw = await cdp.evaluate<any>(`
      (async () => {
        const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || '{}'); } catch (e) { return {}; } };
        const cookie = (name) => { const parts = String(document.cookie || '').split(';'); for (const it of parts) { const i = it.indexOf('='); if (i < 0) continue; if (it.slice(0, i).trim() !== name) continue; return decodeURIComponent(it.slice(i + 1).trim()); } return ''; };
        const common = () => { const device = read('samantha_web_web_id'); const tea = read('__tea_cache_tokens_497858'); const fp = cookie('s_v_web_id');
          const q = new URLSearchParams({ version_code: '20800', language: 'zh', device_platform: 'web', doubao_device_platform: 'web', aid: '497858', real_aid: '497858', pkg_type: 'release_version', device_id: device.web_id || '', pc_version: '3.39.2', doubao_pc_version: '3.39.2', web_id: tea.web_id || tea.user_unique_id || '', tea_uuid: tea.user_unique_id || tea.web_id || '', region: 'CN', sys_region: 'CN', samantha_web: '1', web_platform: 'browser', web_tab_id: crypto.randomUUID() });
          q.set('use-olympus-account', '1'); if (fp) q.set('fp', fp); return q; };
        const call = async (path) => {
          const res = await fetch(path + '?' + common().toString(), { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: '{}' });
          const text = await res.text();
          let json = null; try { json = JSON.parse(text); } catch (e) {}
          return json;
        };
        const summary = await call('/alice/commerce/sale/subscription/quota/summary/');
        const balance = await call('/alice/commerce/marketing/card/balance/');
        return { summary: summary, balance: balance };
      })()
    `, 60000).catch(() => null);
    if (!raw) return { ...empty, detail: '额度接口无返回' };
    const s = (raw.summary && raw.summary.data) || {};
    const sub = s.current_subscription || {};
    const incentive = s.incentive_quota_section || {};
    const b = (raw.balance && raw.balance.data) || {};
    const planName = String((sub.display && (sub.display.short_name || sub.display.product_name)) || '未订阅');
    const activeSubscription = Boolean(s.member_info && s.member_info.hasActiveSubscription);
    const expireAt = Number(sub.end_time || 0);
    const incentiveTotal = Number(incentive.entitlement_count ?? 0);
    const incentiveUsed = Number(incentive.used_count ?? incentive.used_entitlement_count ?? 0);
    const usageExhausted = Boolean(incentive.usage_exhausted);
    const resetCards = Number(b.available_count || 0);
    const detailParts = [planName];
    if (activeSubscription && expireAt) detailParts.push(`到期 ${new Date(expireAt).toLocaleDateString()}`);
    if (incentiveTotal) detailParts.push(`激励额度 ${Math.max(0, incentiveTotal - incentiveUsed)}/${incentiveTotal}`);
    if (usageExhausted) detailParts.push('额度已用尽');
    if (resetCards) detailParts.push(`重置卡 ${resetCards}`);
    return {
      ok: true,
      planName,
      activeSubscription,
      expireAt,
      incentiveLeft: Math.max(0, incentiveTotal - incentiveUsed),
      incentiveTotal,
      usageExhausted,
      resetCards,
      detail: detailParts.join(' · '),
    };
  } catch (e: any) {
    return { ...empty, detail: '额度查询失败：' + (e?.message || e) };
  } finally {
    await gracefulClose(cdp);
    try { await invoke('doubao_account_stop', { account: accountId }); } catch { /* ignore */ }
  }
}

/** 账号体检：静默起一次，看登录态还在不在 */
export async function verifyDoubaoAccount(accountId: string): Promise<{
  ok: boolean;
  loginPresent: boolean;
  detail: string;
}> {
  if (!accountId) return { ok: false, loginPresent: false, detail: '账号标识为空' };
  const port = await invoke<number>('doubao_account_launch', { account: accountId, headless: true });
  let cdp: CdpClient | null = null;
  try {
    cdp = await CdpClient.attach(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
    await sleep(6000);
    const names = await readBrowserCookieNames(cdp);
    const loginPresent = names.some((name) => ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'].includes(name));
    return {
      ok: loginPresent,
      loginPresent,
      detail: loginPresent ? '账号登录态有效' : '账号未登录或登录态已过期，请重新登录该账号',
    };
  } finally {
    await gracefulClose(cdp);
    try { await invoke('doubao_account_stop', { account: accountId }); } catch { /* ignore */ }
  }
}

/**
 * 模型探测：用同一个账号，一次画布里为每个候选 use_model 建一张卡并提交，
 * 读回 tool/exec 的受理结论（task_status / gen_task_info）+ 8 秒后再回查一次卡片状态。
 * 用来区分「model 标识写错」和「账号权益/额度不足」。
 */
export async function probeDoubaoModels(
  accountId: string,
  models: string[],
  prompt = '一只橘猫在窗台伸懒腰，阳光柔和，电影感',
): Promise<Array<{
  model: string;
  execOk: boolean;
  execCode: number | null;
  execMsg: string;
  genCode: number | null;
  genMsg: string;
  taskStatus: number | null;
  assetStatus: number | null;
  verdict: 'ok' | 'no-entitlement' | 'blocked' | 'unknown';
  detail: string;
}>> {
  const list = (models || []).map((m) => String(m || '').trim()).filter(Boolean);
  if (!list.length) return [];
  const port = await invoke<number>('doubao_account_launch', { account: accountId, headless: true });
  let cdp: CdpClient | null = null;
  try {
    cdp = await CdpClient.attach(port);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
    await sleep(6000);
    const raw = await cdp.evaluate<any>(probeModelsScript(list, prompt), 300000);
    if (!raw || raw.ok === false) {
      throw new Error(String(raw?.error || '模型探测没有返回结果'));
    }
    return (raw.results || []).map((item: any) => {
      const genCode = item.genCode === undefined || item.genCode === null ? null : Number(item.genCode);
      let verdict: 'ok' | 'no-entitlement' | 'blocked' | 'unknown' = 'unknown';
      let detail = item.note || '';
      if (item.execOk && genCode === 0) { verdict = 'ok'; detail = detail || '服务端已受理，模型可用'; }
      else if (genCode === 3) { verdict = 'no-entitlement'; detail = detail || '权益不足：需要订阅会员，或当天免费额度已用完'; }
      else if (item.execOk && item.taskStatus) { verdict = 'blocked'; detail = detail || `任务状态 ${item.taskStatus}，未正常进入排队`; }
      else if (!item.execOk) { verdict = 'blocked'; detail = detail || (item.execMsg || '提交被拒绝'); }
      return {
        model: String(item.model || ''),
        execOk: Boolean(item.execOk),
        execCode: item.execCode === undefined || item.execCode === null ? null : Number(item.execCode),
        execMsg: String(item.execMsg || ''),
        genCode,
        genMsg: String(item.genMsg || ''),
        taskStatus: item.taskStatus === undefined || item.taskStatus === null ? null : Number(item.taskStatus),
        assetStatus: item.assetStatus === undefined || item.assetStatus === null ? null : Number(item.assetStatus),
        verdict,
        detail,
      };
    });
  } finally {
    await gracefulClose(cdp);
    try { await invoke('doubao_account_stop', { account: accountId }); } catch { /* ignore */ }
  }
}

/** 页面内：一个画布里给每个 model 建卡＋提交，再回查一次 */
const probeModelsScript = (models: string[], prompt: string) => `
(async () => {
  ${PAGE_HELPERS}
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const models = ${JSON.stringify(models)};
  const prompt = ${JSON.stringify(prompt)};
  const created = await __dc.post('/creativity/canvas_workspace/doc/create', {
    conversation_id: '0', title: '模型探测', initial_assets: [],
    create_new_conversation: true, conversation_init_ext: JSON.stringify({})
  });
  const conversationId = String(created.conversation_id);
  const workspaceId = String(created.snapshot.canvas_workspace_id);
  const first = await __dc.post('/creativity/canvas_workspace/doc/get', {
    conversation_id: conversationId, canvas_workspace_id: workspaceId, need_idgen_session: true
  });
  const idgen = first.idgen_session;
  const now = Math.floor(Date.now() / 1000);
  const results = [];
  let version = String(first.snapshot.version);

  for (let i = 0; i < models.length; i += 1) {
    const model = models[i];
    const itemId = 'pm' + i + '-' + idgen + '-0202';
    const item = {
      id: itemId, type: 102, title: '视频', frame_id: '',
      transform: { x: 0, y: 0, width: 1440, height: 2560, rotation: 0, z_index: 0, flip_horizontal: false, flip_vertical: false },
      status: 1, version: 1, created_by: 2, ext: {},
      asset: { asset_key: '', asset_short_url: '', type: 2, ext: {}, status: 0, video_info: {} }
    };
    const rec = { model: model, execOk: false, execCode: null, execMsg: '', genCode: null, genMsg: '', taskStatus: null, assetStatus: null, itemId: itemId, note: '' };
    try {
      await __dc.post('/creativity/canvas_workspace/doc/actions', {
        canvas_workspace_id: workspaceId, workspace_version: version,
        actions: [{ type: 101, base_version: '0', target_item: item }]
      });
      const latest = await __dc.post('/creativity/canvas_workspace/doc/get', {
        conversation_id: conversationId, canvas_workspace_id: workspaceId, need_idgen_session: false
      });
      version = String(latest.snapshot.version);
      const res = await __dc.post('/creativity/canvas_workspace/tool/exec', {
        canvas_workspace_id: workspaceId,
        biding_item: Object.assign({}, item, { created_at: String(now), updated_at: String(now), source_item_version: '0' }),
        execute_request: {
          request_id: 'probe:' + model + ':' + crypto.randomUUID(),
          operation: {
            canvas_type: 50, generate_type: 1, prompt: prompt, attachments: [],
            use_model: model, video_param: { duration: 5, ratio: '9:16' }
          },
          canvas_context: { conversation_id: conversationId, trigger_scene: 'infinite_canvas_video_generator' }
        },
        callback_args: crypto.randomUUID(),
        workspace_version: version
      });
      const snap = (res && res.task_snapshot) || null;
      const asset = (res && res.binding_item && res.binding_item.asset) || null;
      const gi = (asset && asset.gen_task_info) || null;
      rec.execOk = true;
      rec.taskStatus = snap ? Number(snap.task_status || 0) : null;
      rec.genCode = gi ? Number(gi.code || 0) : null;
      rec.genMsg = gi ? String(gi.message || gi.msg || '') : '';
    } catch (e) {
      rec.execOk = false;
      rec.execMsg = String((e && e.message) || e);
      rec.note = e && e.empty ? '网关空响应（未受理）' : rec.execMsg;
    }
    results.push(rec);
    await sleep(600);
  }

  // 8 秒后回查卡片，补上 asset.status 与 gen_task_info
  await sleep(8000);
  try {
    const after = await __dc.post('/creativity/canvas_workspace/doc/get', {
      conversation_id: conversationId, canvas_workspace_id: workspaceId, need_idgen_session: false
    });
    const items = (after && after.snapshot && after.snapshot.doc && after.snapshot.doc.items) || {};
    results.forEach(function (rec) {
      const it = items[rec.itemId] || null;
      const a = (it && it.asset) || null;
      if (!a) return;
      rec.assetStatus = Number(a.status === undefined ? -1 : a.status);
      const gi = a.gen_task_info || null;
      if (gi) {
        rec.genCode = Number(gi.code || 0);
        rec.genMsg = String(gi.message || gi.msg || '') || rec.genMsg;
      }
    });
  } catch (e) { /* 回查失败就用提交时的结论 */ }

  return { ok: true, conversationId: conversationId, workspaceId: workspaceId, results: results };
})().catch(e => ({ ok: false, error: String((e && e.message) || e) }))
`;

/**
 * 检测登录态：拉起后台环境 → 注入 cookie → 打开豆包 → 读回 cookie 名
 * 给设置面板的「检测」按钮用。不消耗豆包额度（不提交任何生成任务）。
 */
export async function verifyDoubaoSession(
  cookies?: DoubaoSessionCookie[],
): Promise<{
  injected: number;
  failed: string[];
  presentNames: string[];
  loginPresent: boolean;
  loggedIn: boolean;
  host: string;
  detail: string;
}> {
  const list = cookies && cookies.length ? cookies : getDoubaoSessionCookies();
  let profile = '';
  let cdp: CdpClient | null = null;
  try {
    const booted = await bootGuest(() => { /* 静默 */ }, list);
    profile = booted.profile;
    cdp = booted.cdp;
    const names = await readBrowserCookieNames(cdp);
    const loginPresent = names.some((name) => ['sessionid', 'sessionid_ss', 'sid_guard', 'sid_tt'].includes(name));
    // 页面顶部有「登录」按钮 = 还是游客；登录态下没有这个入口
    const page = await cdp.evaluate<{ host: string; loginButton: boolean; avatar: boolean }>(`
      (() => {
        const text = String(document.body && document.body.innerText || '');
        const loginButton = /(^|\\n)\\s*登录\\s*(\\n|$)/.test(text);
        const avatar = Boolean(document.querySelector('[class*="avatar"],[class*="Avatar"],[class*="user-info"]'));
        return { host: location.host, loginButton: loginButton, avatar: avatar };
      })()
    `).catch(() => null);
    const loggedIn = Boolean(page && !page.loginButton);
    return {
      injected: booted.sessionInjected,
      failed: booted.sessionFailed,
      presentNames: names,
      loginPresent,
      loggedIn,
      host: String(page?.host || ''),
      detail: loginPresent
        ? (loggedIn ? '登录态有效：浏览器里已带上 sessionid，页面也是登录状态' : 'cookie 已写入，但页面看起来仍是未登录（cookie 可能已过期）')
        : '浏览器里没有 sessionid：cookie 没写进去，或粘贴的内容不含登录态',
    };
  } finally {
    await gracefulClose(cdp);
    if (profile) {
      try { await invoke('doubao_reset_guest', { profile }); } catch { /* ignore */ }
    }
  }
}

/**
 * 提交画布任务：分三段执行，避免一次 evaluate 干完所有事
 *   ① 建画布 + 建视频节点（拿 conversationId / workspaceId / itemId / item）
 *   ② 按 UPLOAD_CHUNK_SIZE 分批上传素材（可报进度、失败单张重试、不互相牵连）
 *   ③ 带 attachments 提交 tool/exec
 * 这样即使一次要传 20 张，也不会因为单次调用太久而超时，更不会因为某张失败整单作废。
 */
export async function createCanvasTask(
  cdp: CdpClient,
  params: CanvasCreateParams,
  onProgress: (p: CanvasProgress) => void,
): Promise<CanvasTaskRef> {
  const ratio = params.ratio || '9:16';
  // 画布节点尺寸：auto / 未知比例按竖屏兜底（真正的画面比例由 video_param.ratio 决定）
  let width = 1440, height = 2560;
  if (ratio === '16:9') { width = 2560; height = 1440; }
  else if (ratio === '9:16') { width = 1440; height = 2560; }
  else if (ratio === '1:1') { width = 2048; height = 2048; }
  else if (ratio === '4:3') { width = 2304; height = 1728; }
  else if (ratio === '3:4') { width = 1728; height = 2304; }
  else if (ratio === '21:9') { width = 2560; height = 1080; }
  const imageLimit = Math.max(0, Math.min(MAX_CANVAS_IMAGES, Number(params.maxImages ?? MAX_CANVAS_IMAGES)));
  const sources = (params.images || []).slice(0, imageLimit);

  // ① 建画布
  onProgress({ stage: 'canvas', percent: 13, detail: '正在创建豆包画布' });
  const created = await cdp.evaluate<{
    ok: boolean; error?: string; blocked?: boolean;
    conversationId?: string; workspaceId?: string; itemId?: string;
    workspaceVersion?: string; versionBefore?: string;
    item?: unknown; now?: number;
  }>(createScript(params, ratio, width, height), 180000);
  if (!created || !created.ok) {
    diagLog('建画布失败 ' + JSON.stringify(created).slice(0, 400));
    throw new Error(created?.blocked ? `豆包要求人机验证：${created?.error}` : (created?.error || '创建画布失败'));
  }

  const conversationId = String(created.conversationId);
  const workspaceId = String(created.workspaceId);
  const itemId = String(created.itemId);
  // 建完节点之后的版本号（doc/actions 已经把它推进过一位），提交生成必须用它
  const workspaceVersion = String(created.workspaceVersion);
  const versionBefore = String(created.versionBefore || created.workspaceVersion || '');
  const requestId = `canvas-video:${itemId}:${crypto.randomUUID()}`;

  // ② 分批上传素材
  const attachments: Array<{ attachment_type: number; image: { uri: string; width: number; height: number } }> = [];
  const failed: Array<{ index: number; error: string }> = [];
  if (sources.length > 0) {
    const indexed = sources.map((image, index) => ({
      index,
      name: `ref-${index + 1}.png`,
      dataUrl: image.dataUrl,
    }));
    let finished = 0;
    onProgress({ stage: 'upload', percent: 14, detail: `正在上传 ${sources.length} 张参考素材（0/${sources.length}）` });

    for (let start = 0; start < indexed.length; start += UPLOAD_CHUNK_SIZE) {
      const chunk = indexed.slice(start, start + UPLOAD_CHUNK_SIZE);
      const runChunk = async (items: typeof chunk) => {
        try {
          const res = await cdp.evaluate<{ ok: boolean; error?: string; results?: Array<{ index: number; ok: boolean; uri?: string; width?: number; height?: number; error?: string }> }>(
            uploadChunkScript(items),
            300000,
          );
          if (!res || res.ok === false) {
            return items.map(item => ({ index: item.index, ok: false, error: res?.error || '批量上传失败' }));
          }
          return res.results || items.map(item => ({ index: item.index, ok: false, error: '无返回' }));
        } catch (e: any) {
          return items.map(item => ({ index: item.index, ok: false, error: e?.message || '上传调用失败' }));
        }
      };

      let results = await runChunk(chunk);
      // 失败的单张再补试，最多 UPLOAD_IMAGE_RETRY 次
      for (let attempt = 0; attempt < UPLOAD_IMAGE_RETRY; attempt += 1) {
        const retryItems = chunk.filter(item => results.some(r => r.index === item.index && !r.ok));
        if (retryItems.length === 0) break;
        await sleep(600 + attempt * 900);
        const retried = await runChunk(retryItems);
        results = results.map(r => {
          const hit = retried.find(x => x.index === r.index);
          return hit && hit.ok ? hit : r;
        });
      }

      results.forEach(result => {
        if (result.ok && result.uri) {
          attachments.push({
            attachment_type: 1,
            image: { uri: result.uri, width: result.width || 0, height: result.height || 0 },
          });
        } else {
          failed.push({ index: result.index + 1, error: result.error || '上传失败' });
        }
      });

      finished = Math.min(indexed.length, start + chunk.length);
      onProgress({
        stage: 'upload',
        percent: 14 + Math.round((finished / indexed.length) * 5),
        detail: `正在上传参考素材（${Math.min(attachments.length, finished)}/${indexed.length}）${failed.length ? ` · ${failed.length} 张失败` : ''}`,
      });
    }

    // 有图但一张都没成功 → 直接失败，避免生成出与预期不符的片子
    if (attachments.length === 0) {
      throw new Error(`参考素材上传失败（${failed.length} 张全部失败）：${failed.slice(0, 2).map(f => `#${f.index} ${f.error}`).join('；')}`);
    }
  }

  // ③ 提交生成
  onProgress({
    stage: 'submit',
    percent: 20,
    detail: `正在提交画布任务${attachments.length ? `（${attachments.length} 张素材）` : ''}`,
  });
  const submitted = await cdp.evaluate<{
    ok: boolean; error?: string; blocked?: boolean;
    empty?: boolean; http?: number; contentType?: string; len?: number; logid?: string;
    taskStatus?: number | null; genCode?: number | null; genMsg?: string; echoModel?: string;
  }>(
    submitScript({
      conversationId,
      workspaceId,
      requestId,
      workspaceVersion,
      item: created.item,
      now: Number(created.now) || Math.floor(Date.now() / 1000),
      prompt: params.prompt,
      ratio,
      duration: Number(params.duration) || 5,
      model: String(params.model || CANVAS_MODEL),
      resolution: String(params.resolution || ''),
      attachments,
    }),
    180000,
  );
  const ref: CanvasTaskRef = { conversationId, workspaceId, itemId, requestId };
  diagLog('画布就绪 cws=' + workspaceId + ' item=' + itemId + ' 素材=' + attachments.length);
  diagLog('submit 结果 ' + JSON.stringify(submitted).slice(0, 600));
  if (!submitted || !submitted.ok) {
    if (submitted?.blocked) {
      throw new Error(`豆包要求人机验证：${submitted?.error}`);
    }
    // 空响应（HTTP 200 + 空 body）说明请求在豆包网关层就被拦下了，业务层没有任何回执。
    // 但网关拦截不等于一定没受理：先回查画布，版本前进 / 节点出现 asset 就按「已受理」继续，
    // 只有确认画布毫无变化才报失败 —— 并且报出可复现的证据（状态码 / content-type / len / logid）。
    if (submitted?.empty) {
      onProgress({ stage: 'submit', percent: 21, detail: '豆包返回空响应，正在回查画布是否已受理' });
      // 基准版本必须是「建完节点之后」的版本：节点动作本身已经把版本推到 2，
      // 只有再往前推进（3 及以上）才说明 tool/exec 真的写进了画布。
      const verdict = await cdp.evaluate<any>(verifySubmitScript(ref, workspaceVersion), 120000).catch(() => null);
      const accepted = Boolean(verdict && verdict.ok && (verdict.accepted || verdict.videoUrl));
      if (accepted) {
        onProgress({ stage: 'submit', percent: 22, detail: '豆包已受理（空响应但画布已推进），开始生成' });
        return ref;
      }
      throw new Error(
        '豆包没有受理本次生成：tool/exec 返回空响应'
        + `（HTTP ${submitted.http || 200} / ${submitted.contentType || 'no-content-type'} / len=${submitted.len ?? 0}`
        + `${submitted.logid ? ' / logid=' + submitted.logid : ''}），画布版本停在 ${workspaceVersion || '?'}`
        + `${versionBefore && versionBefore !== workspaceVersion ? `（建节点前 ${versionBefore}）` : ''}`
        + '、节点也没有任务。'
        + '这类空响应是豆包网关侧拦截（未登录 / 被限流），先把「豆包配置 → 账号」里选中的账号登录好再重试。',
      );
    }
    throw new Error(submitted?.error || '提交画布任务失败');
  }
  if (failed.length > 0) {
    console.warn('[豆包画布] 部分素材未上传成功：', failed);
  }
  // 服务端在 tool/exec 的响应里就会给出受理结论：权益不足直接抛出，不浪费轮询时间
  if (submitted && typeof submitted.genCode === 'number' && submitted.genCode === 3) {
    throw new Error(
      `豆包权益不足：模型 ${submitted.echoModel || CANVAS_MODEL} 在当前账号不可用`
      + `（gen_task_info.code=3${submitted.genMsg ? ` ${submitted.genMsg}` : ''}）。`
      + '这通常不是模型 ID 的问题，而是账号没有可用额度/权益：'
      + '免费额度按天很有限，用完后 2.0 Fast / 2.0 Mini 也会被服务端拒绝。'
      + '去「豆包配置 → 账号卡片 → 额度」查一下，或换一个有额度的账号。',
    );
  }
  onProgress({ stage: 'submit', percent: 22, detail: '已提交给豆包，开始生成' });
  return ref;
}

/** 查询一次画布节点状态（原始读法：不抛错，交给上层判断是否值得重试） */
export async function pollCanvasTask(cdp: CdpClient, ref: CanvasTaskRef): Promise<CanvasPollOutcome> {
  let raw: any = null;
  try {
    raw = await cdp.evaluate<any>(pollScript(ref));
  } catch (e: any) {
    return { kind: 'transient', detail: e?.message || '画布查询请求失败' };
  }
  // 每轮都留痕：画布扫描到的卡片状态，失败时能直接看到是哪张卡、什么状态
  diagLog(`轮询 http=${raw.http} code=${raw.code} 节点=${raw.itemCount} found=${raw.found} url=${raw.videoUrl ? 'yes' : 'no'} | ${(raw.cards || []).join(' ; ')}`.slice(0, 600));
  const http = Number(raw.http || 0);
  const code = Number(raw.code || 0);
  if (String(raw.decision || '') === 'verify') {
    return { kind: 'blocked', reason: `豆包要求人机验证：${raw.msg || 'verify'}` };
  }
  if (http === 401 || http === 403) return { kind: 'blocked', reason: `豆包要求重新验证（HTTP ${http}）` };
  if (http !== 200) return { kind: 'transient', detail: `画布扫描 HTTP ${http}` };
  if (code !== 0) {
    if (code === 710022002 || code === 710022004) return { kind: 'blocked', reason: `豆包风控要求验证（code ${code}）` };
    return { kind: 'transient', detail: `画布扫描 code=${code}${raw.msg ? ' ' + raw.msg : ''}` };
  }
  // ① 出片：画布里任意一张卡带回视频地址就算完成
  if (raw.videoUrl) {
    return {
      kind: 'ready',
      videoUrl: String(raw.videoUrl),
      definition: raw.definition ? String(raw.definition) : undefined,
      duration: Number(raw.duration) || undefined,
    };
  }
  const assetStatus = Number(raw.assetStatus || 0);
  const modelStatus = raw.modelStatus === null || raw.modelStatus === undefined ? null : Number(raw.modelStatus);
  const genCode = raw.genCode === null || raw.genCode === undefined ? null : Number(raw.genCode);
  const message = String(raw.modelMsg || raw.genMsg || '');
  // ② 明确的失败：卡片给了错误文案 / gen_task_info 报错 / asset 状态异常
  if (message && /失败|不支持|违规|审核|额度|受限|权益|error|fail/i.test(message)) {
    return { kind: 'failed', reason: `豆包侧生成失败：${message}（asset=${assetStatus} gen=${genCode === null ? '-' : genCode} model=${modelStatus === null ? '-' : modelStatus}）` };
  }
  if (genCode !== null && genCode !== 0) {
    return { kind: 'failed', reason: `豆包侧拒绝生成：gen_task_info.code=${genCode}${raw.genMsg ? ' ' + raw.genMsg : ''}` };
  }
  if (assetStatus === 3 || assetStatus === 4) {
    return { kind: 'failed', reason: `豆包侧生成失败（卡片状态 ${assetStatus}）` };
  }
  // ③ 还在跑：把画布扫描到的实时状态返回给预览区
  const detail = raw.found
    ? `画布扫描：${Number(raw.itemCount || 0)} 个节点 · 本卡 asset=${assetStatus}`
      + `${genCode === null ? '' : ` gen=${genCode}`}`
      + `${modelStatus === null ? '' : ` model=${modelStatus}`}`
    : `画布扫描：${Number(raw.itemCount || 0)} 个节点，还没有视频卡`;
  return { kind: 'processing', detail, assetStatus: assetStatus || undefined, taskStatus: modelStatus === null ? undefined : modelStatus };
}

/** 兼容旧接口：把轮询结果映射成三态 */
export async function checkCanvasTask(cdp: CdpClient, ref: CanvasTaskRef): Promise<CanvasStatus> {
  const outcome = await pollCanvasTask(cdp, ref);
  if (outcome.kind === 'ready') return { status: 'completed', videoUrl: outcome.videoUrl, definition: outcome.definition };
  if (outcome.kind === 'failed') return { status: 'failed', failReason: outcome.reason };
  if (outcome.kind === 'blocked') throw new Error(outcome.reason);
  if (outcome.kind === 'transient') throw new Error(outcome.detail);
  return { status: 'processing', detail: outcome.detail, assetStatus: outcome.assetStatus };
}

/** 页面自愈：headless 页面若被跳走/白屏，重新导航回聊天页（同一 profile，会话不变） */
async function recoverGuestPage(cdp: CdpClient, onReport: (p: CanvasProgress) => void): Promise<boolean> {
  try {
    const state = await cdp.evaluate<{ host: string; readyState: string; hasBody: boolean }>(
      '(() => ({ host: location.host, readyState: document.readyState, hasBody: Boolean(document.body && document.body.childElementCount) }))()',
    );
    const host = String(state?.host || '').split(':')[0].toLowerCase();
    if (host === 'www.doubao.com' && state?.hasBody) return false;
    onReport({ stage: 'polling', percent: 26, detail: '豆包页面状态异常，正在恢复会话' });
    await cdp.send('Page.navigate', { url: 'https://www.doubao.com/chat/' });
    await sleep(4000);
    return true;
  } catch {
    return false;
  }
}

/**
 * 完整流程：启动环境（账号 profile / 游客 / cookie）→ 提交 → 轮询 → 无水印原片
 *  · 传了 accountId：复用该账号的持久化 profile（登录态在目录里），静默出片
 *  · 没传：走游客环境（可注入 cookie）
 */
/**
 * 同一账号串行执行：浏览器 profile 是独占的，两个任务同时用同一账号会互相顶掉进程，
 * 表现就是"切个分镜任务就断了"。这里按账号排队，账号之间仍可并行。
 */
const accountQueues = new Map<string, Promise<unknown>>();
function runExclusive<T>(key: string, task: () => Promise<T>): Promise<T> {
  const prev = accountQueues.get(key) || Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  accountQueues.set(key, next.catch(() => undefined));
  return next;
}

export async function generateCanvasVideo(
  params: CanvasCreateParams,
  onProgress?: (progress: CanvasProgress) => void,
): Promise<string> {
  const accountId = String(params.accountId || '').trim();
  if (!accountId) return runCanvasFlow(params, onProgress);
  // 同一账号排队，避免并发任务互相顶掉浏览器
  return runExclusive(`acct:${accountId}`, () => runCanvasFlow(params, onProgress));
}

async function runCanvasFlow(
  params: CanvasCreateParams,
  onProgress?: (progress: CanvasProgress) => void,
): Promise<string> {
  const report = (p: CanvasProgress) => onProgress?.(p);
  const accountId = String(params.accountId || '').trim();
  const useAccount = Boolean(accountId);
  // 用对象持引用，避免闭包里反复赋值导致 TS 把类型收窄成 never
  const holder: { cdp: CdpClient | null; profile: string } = { cdp: null, profile: '' };
  const startedAt = Date.now();
  // cookie 只在「非账号模式」下用：账号模式的登录态在 profile 目录里
  const sessionCookies = (!useAccount && params.sessionCookies && params.sessionCookies.length)
    ? params.sessionCookies
    : (useAccount ? [] : getDoubaoSessionCookies());
  const boot = async () => {
    if (useAccount) {
      const booted = await bootAccount(report, accountId, true);
      holder.profile = booted.profileKey;
      holder.cdp = booted.cdp;
      if (!booted.loginPresent) {
        await gracefulClose(booted.cdp);
        holder.cdp = null;
        try { await invoke('doubao_account_stop', { account: accountId }); } catch { /* ignore */ }
        throw new Error('该豆包账号未登录或登录态已过期：请在「豆包配置 → 账号」里重新登录一次');
      }
      return;
    }
    const booted = await bootGuest(report, sessionCookies);
    holder.profile = booted.profile;
    holder.cdp = booted.cdp;
  };
  try {
    await boot();
    let ref: CanvasTaskRef;    try {
      ref = await createCanvasTask(holder.cdp!, params, report);
    } catch (createError: any) {
      const text = String(createError?.message || '');
      diagLog('生成失败（create 阶段）：' + text.slice(0, 500));
      const authBroken = Boolean(params.images && params.images.length)
        && /ApplyImageUpload|InvalidAuthorization|SignatureDoesNotMatch|100024|凭据|签名串/.test(text);
      // 空响应拦截有可能是「这个环境/这个身份」被限流：重建一次再试，
      // 第二次仍然空响应就把原始证据抛给上层（重试无用）。
      const emptyRejected = /空响应/.test(text);
      if (!authBroken && !emptyRejected) throw createError;
      report({
        stage: authBroken ? 'upload' : 'boot',
        percent: 12,
        detail: authBroken
          ? '上传鉴权异常，正在重建豆包会话后重试'
          : (useAccount ? '豆包返回空响应，正在重启该账号环境重试' : '豆包返回空响应，正在重建环境重试'),
      });
      await gracefulClose(holder.cdp);
      holder.cdp = null;
      if (holder.profile) {
        try {
          if (useAccount) await invoke('doubao_account_stop', { account: holder.profile });
          else await invoke('doubao_reset_guest', { profile: holder.profile });
        } catch { /* ignore */ }
      }
      await boot();
      ref = await createCanvasTask(holder.cdp!, params, report);
    }
    // 提交成功：抓一次 cookie + query，之后用应用侧直连查画布（不再依赖浏览器/CDP）
    const pollCtx = holder.cdp ? await buildPollContext(holder.cdp, ref) : null;
    if (pollCtx && holder.cdp) {
      report({ stage: 'polling', percent: 24, detail: '已接管查询：应用侧直连扫描画布' });
      await gracefulClose(holder.cdp);
      holder.cdp = null;
      try {
        if (useAccount) await invoke('doubao_account_stop', { account: holder.profile });
        else await invoke('doubao_browser_stop', { profile: holder.profile });
      } catch { /* ignore */ }
    }
    return await waitForCanvasResult(holder.cdp, ref, report, Number(params.timeoutMs) || POLL_DEADLINE_MS, pollCtx);
  } finally {
    await gracefulClose(holder.cdp);
    if (holder.profile) {
      try {
        // 账号模式只关进程，profile 目录必须保留（登录态在里面）
        if (useAccount) await invoke('doubao_account_stop', { account: holder.profile });
        else await invoke('doubao_browser_stop', { profile: holder.profile });
      } catch { /* ignore */ }
    }
  }
}

/**
 * 轮询直到出片。设计要点（针对「上次查询失败，重试中」抖动）：
 *  · 单次查询失败不再直接算一次失败：同一轮内最多再补 POLL_RETRY_DELAYS 次（含首次）
 *  · 只把「没数据/网络抖动/code≠0」当可重试，风控验证/明确失败立即结束
 *  · 连续多轮失败才把错误显示出来，并按指数退避拉长间隔，避免越抖越频繁地打接口
 *  · 连续失败达到阈值时顺手做一次页面自愈（页面被跳走/白屏时重新导航）
 *  · 画布内任何节点先出片就取，不依赖单一 itemId
 */
/** 应用侧直连轮询用的上下文：抓一次 cookie + query，之后完全不依赖浏览器 */
export interface CanvasPollContext {
  url: string;
  cookie: string;
  body: string;
}

/** 从后台浏览器里抓一次「doc/get 所需的 query + cookie」 */
async function buildPollContext(cdp: CdpClient, ref: CanvasTaskRef): Promise<CanvasPollContext | null> {
  try {
    const query = await cdp.evaluate<string>(`(() => { ${PAGE_HELPERS} return __dc.query(); })()`, 20000);
    await cdp.send('Network.enable', {}, 10000).catch(() => undefined);
    const res = await cdp.send('Network.getCookies', { urls: ['https://www.doubao.com/'] }, 10000);
    const list: any[] = Array.isArray(res?.cookies) ? res.cookies : [];
    const cookie = list.map((c) => `${c.name}=${c.value}`).join('; ');
    if (!query || !cookie) return null;
    return {
      url: `https://www.doubao.com/creativity/canvas_workspace/doc/get?${query}`,
      cookie,
      body: JSON.stringify({
        req: {
          conversation_id: ref.conversationId,
          canvas_workspace_id: ref.workspaceId,
          need_idgen_session: false,
        },
      }),
    };
  } catch (e: any) {
    diagLog('抓轮询上下文失败：' + String(e?.message || e).slice(0, 200));
    return null;
  }
}

const decodeB64UrlText = (value: string): string => {
  try {
    const s = String(value || '').replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
};

/** 全画布扫描（应用侧）：把 doc/get 的 json 里所有卡片扫一遍，认领本任务 */
export function scanCanvasJson(json: any, ref: CanvasTaskRef): {
  cardCount: number;
  summary: string;
  mine: {
    id: string; status: number; genCode: number | null; genMsg: string;
    modelStatus: number | null; modelMsg: string; url: string; definition: string; duration: number;
  } | null;
} {
  const items = json?.data?.snapshot?.doc?.items || {};
  const ids = Object.keys(items);
  const cards = ids.map((id) => {
    const it: any = items[id] || {};
    const a: any = it.asset || {};
    const vi: any = a.video_info || {};
    let model: any = vi.video_model;
    if (typeof model === 'string') { try { model = JSON.parse(model); } catch { model = null; } }
    const list: any = (model && model.video_list) || {};
    let url = '';
    let definition = '';
    Object.keys(list).forEach((key) => {
      const vv: any = list[key] || {};
      const raw = vv.main_url || vv.backup_url || vv.url || '';
      const u = /^https?:/i.test(raw) ? raw : decodeB64UrlText(raw);
      if (u && /^https?:/i.test(u) && !url) { url = u; definition = String(vv.definition || ''); }
    });
    return {
      id,
      type: Number(it.type || 0),
      created: Number(it.created_at || 0),
      assetKey: String(a.asset_key || ''),
      status: Number(a.status || 0),
      genCode: a.gen_task_info ? Number(a.gen_task_info.code || 0) : null,
      genMsg: a.gen_task_info ? String(a.gen_task_info.message || a.gen_task_info.msg || '') : '',
      modelStatus: model ? Number(model.status || 0) : null,
      modelMsg: model ? String(model.status_msg || model.message || '') : '',
      duration: model ? Number(model.video_duration || 0) : 0,
      url,
      definition,
    };
  });
  const matches = (c: typeof cards[number]) => (c.id === ref.itemId)
    || (ref.requestId && c.assetKey.indexOf(ref.requestId) >= 0)
    || (ref.itemId && c.assetKey.indexOf(ref.itemId) >= 0);
  const videoCards = cards.filter((c) => c.type === 102 || c.url).sort((a, b) => b.created - a.created);
  const mine = cards.find(matches) || videoCards[0] || null;
  const summary = cards
    .map((c) => `${c.id.slice(0, 20)}|st${c.status}|g${c.genCode === null ? '-' : c.genCode}|m${c.modelStatus === null ? '-' : c.modelStatus}${c.url ? '|URL' : ''}`)
    .join(' ; ')
    .slice(0, 400);
  return { cardCount: ids.length, summary, mine };
}

/** 应用侧 HTTP 轮询一次（不经过浏览器） */
async function pollCanvasViaHttp(ctx: CanvasPollContext, ref: CanvasTaskRef): Promise<CanvasPollOutcome> {
  let text = '';
  try {
    text = await invoke<string>('doubao_http_post', { url: ctx.url, cookie: ctx.cookie, body: ctx.body });
  } catch (e: any) {
    return { kind: 'transient', detail: `直连查询失败：${String(e?.message || e).slice(0, 160)}` };
  }
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = null; }
  if (!json) return { kind: 'transient', detail: '直连查询返回非 JSON' };
  if (Number(json.code) !== 0) {
    const code = Number(json.code);
    if (code === 710022002 || code === 710022004) return { kind: 'blocked', reason: `豆包风控要求验证（code ${code}）` };
    return { kind: 'transient', detail: `直连查询 code=${code}${json.msg ? ' ' + json.msg : ''}` };
  }
  const scan = scanCanvasJson(json, ref);
  diagLog(`直连扫描 节点=${scan.cardCount} | ${scan.summary}`);
  const mine = scan.mine;
  if (!mine) return { kind: 'processing', detail: `直连扫描：画布 ${scan.cardCount} 个节点，还没有视频卡` };
  if (mine.url) {
    return { kind: 'ready', videoUrl: mine.url, definition: mine.definition || undefined, duration: mine.duration || undefined };
  }
  const message = mine.modelMsg || mine.genMsg || '';
  if (message && /失败|不支持|违规|审核|额度|受限|权益|error|fail/i.test(message)) {
    return { kind: 'failed', reason: `豆包侧生成失败：${message}（asset=${mine.status} gen=${mine.genCode === null ? '-' : mine.genCode} model=${mine.modelStatus === null ? '-' : mine.modelStatus}）` };
  }
  if (mine.genCode !== null && mine.genCode !== 0) {
    return { kind: 'failed', reason: `豆包侧拒绝生成：gen_task_info.code=${mine.genCode}${mine.genMsg ? ' ' + mine.genMsg : ''}` };
  }
  if (mine.status === 3 || mine.status === 4) {
    return { kind: 'failed', reason: `豆包侧生成失败（卡片状态 ${mine.status}）` };
  }
  return {
    kind: 'processing',
    detail: `直连扫描：${scan.cardCount} 个节点 · 本卡 asset=${mine.status}`
      + `${mine.genCode === null ? '' : ` gen=${mine.genCode}`}`
      + `${mine.modelStatus === null ? '' : ` model=${mine.modelStatus}`}`,
    assetStatus: mine.status || undefined,
    taskStatus: mine.modelStatus === null ? undefined : mine.modelStatus,
  };
}

/**
 * 轮询直到出片。
 * 主路径：应用侧直连（cookie + query 抓一次，之后用 Rust 发请求，完全不依赖浏览器/CDP）；
 * 兜底：直连上下文抓不到时，退回页面内查询。
 */
async function waitForCanvasResult(
  cdp: CdpClient | null,
  ref: CanvasTaskRef,
  report: (p: CanvasProgress) => void,
  deadlineMs: number = POLL_DEADLINE_MS,
  ctx: CanvasPollContext | null = null,
): Promise<string> {
  const pollStartedAt = Date.now();
  let consecutiveFailures = 0;
  let lastFailure = '';
  let lastDetail = '';
  let recoveries = 0;
  let pollCount = 0;
  let pollCtx = ctx;

  for (;;) {
    const elapsedMs = Date.now() - pollStartedAt;
    if (elapsedMs > deadlineMs) {
      const minutes = Math.round(deadlineMs / 60000);
      throw new Error(`豆包画布生成超时（${minutes} 分钟）${lastFailure ? `，最后一次查询错误：${lastFailure}` : lastDetail ? `，最后状态：${lastDetail}` : ''}`);
    }

    let outcome: CanvasPollOutcome | null = null;
    for (let attempt = 0; attempt < POLL_RETRY_DELAYS.length; attempt += 1) {
      if (attempt > 0) await sleep(POLL_RETRY_DELAYS[attempt]);
      outcome = pollCtx
        ? await pollCanvasViaHttp(pollCtx, ref)
        : (cdp ? await pollCanvasTask(cdp, ref) : { kind: 'transient', detail: '没有可用的查询通道' });
      if (outcome.kind !== 'transient') break;
      lastFailure = outcome.detail;
      // 直连失败两次以上，尝试从浏览器重新抓一次上下文（浏览器可能还开着）
      if (attempt === 1 && cdp) {
        const again = await buildPollContext(cdp, ref);
        if (again) pollCtx = again;
      }
    }

    pollCount += 1;

    if (outcome && outcome.kind === 'ready') {
      report({ stage: 'done', percent: 100, detail: '已获取无水印视频' });
      return outcome.videoUrl;
    }
    if (outcome && (outcome.kind === 'blocked' || outcome.kind === 'failed')) {
      throw new Error(outcome.kind === 'blocked' ? outcome.reason : outcome.reason);
    }

    const transient = !outcome || outcome.kind === 'transient';
    if (transient) {
      consecutiveFailures += 1;
      lastFailure = outcome ? outcome.detail : lastFailure;
    } else if (outcome) {
      consecutiveFailures = 0;
      lastDetail = outcome.detail;
    }

    // 连续失败：浏览器还开着就自愈一次，再按指数退避拉长间隔
    let pause = POLL_INTERVAL_MS;
    if (consecutiveFailures >= 3 && cdp && recoveries < 3) {
      const recovered = await recoverGuestPage(cdp, report);
      if (recovered) recoveries += 1;
    }
    if (consecutiveFailures > 0) {
      pause = Math.min(POLL_BACKOFF_MAX_MS, Math.round(POLL_INTERVAL_MS * Math.pow(1.7, Math.min(consecutiveFailures, 5))));
    }

    const elapsed = Math.round((Date.now() - pollStartedAt) / 1000);
    const percent = Math.min(92, 22 + Math.round(elapsed / 2.2));
    const suffix = consecutiveFailures >= 2
      ? ` · 上次查询失败（第 ${consecutiveFailures} 次），正在重试：${lastFailure}`
      : (lastDetail ? ` · ${lastDetail}` : '');
    report({
      stage: 'polling',
      percent,
      detail: `豆包正在生成视频（已 ${elapsed}s，第 ${pollCount} 次查询）${suffix}`,
    });

    await sleep(pause);
  }
}

/** 把远端视频抓成本地可播放地址（后端落盘 → asset 协议，失败回退 blob） */
export async function toPlayableSrc(url: string): Promise<string> {
  return toPlayableVideoSrc(url);
}
