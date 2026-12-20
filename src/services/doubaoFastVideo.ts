/**
 * 豆包无限 2.0 Fast（内置视频模型）
 * ------------------------------------------------------------------
 * 协议对齐本地工作台的在线创作接口：
 *   POST {base}/videos/generations   创建任务（X-API-Key + Idempotency-Key）
 *   GET  {base}/jobs/{job_id}        异步查询状态与无水印视频地址
 * 返回体层级不固定，任务 ID / 状态 / 视频地址均按多候选路径提取。
 */

export const DOUBAO_FAST_MODEL_ID = 'doubao-seedance-2.0-fast';
export const DOUBAO_FAST_MODEL_LABEL = '豆包无限2.0 Fast';
export const DOUBAO_FAST_PROVIDER_ID = 'builtin-doubao-fast';

const DEFAULT_BASE_URL = 'http://101.132.103.170:9000/api/v1/creation';
const KEY_STORAGE = 'doubao_fast_api_key';
const BASE_STORAGE = 'doubao_fast_api_base';

export const getDoubaoFastApiKey = (): string => {
  try { return localStorage.getItem(KEY_STORAGE) || ''; } catch { return ''; }
};

export const setDoubaoFastApiKey = (value: string): void => {
  try { localStorage.setItem(KEY_STORAGE, value.trim()); } catch { /* ignore */ }
};

export const getDoubaoFastBaseUrl = (): string => {
  try {
    const saved = localStorage.getItem(BASE_STORAGE);
    return (saved && saved.trim() ? saved.trim() : DEFAULT_BASE_URL).replace(/\/+$/, '');
  } catch {
    return DEFAULT_BASE_URL;
  }
};

export const setDoubaoFastBaseUrl = (value: string): void => {
  try { localStorage.setItem(BASE_STORAGE, value.trim()); } catch { /* ignore */ }
};

const dig = (obj: any, path: string): any => {
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const index = Number(part);
      cur = Number.isInteger(index) ? cur[index] : undefined;
    } else {
      cur = cur[part];
    }
  }
  return cur;
};

const firstOf = (obj: any, paths: string[]): any => {
  for (const path of paths) {
    const value = dig(obj, path);
    if (value !== undefined && value !== null && value !== '') return value;
  }
  return undefined;
};

const extractJobId = (json: any): string => {
  const value = firstOf(json, [
    'id', 'job_id', 'jobId', 'task_id', 'taskId',
    'job.id', 'job.job_id', 'task.id', 'data.id', 'data.job.id',
    'data.job_id', 'result.id', 'result.job.id',
  ]);
  return value === undefined ? '' : String(value);
};

const extractVideoUrl = (json: any): string => {
  const value = firstOf(json, [
    'output.video_url', 'output.url', 'output.video', 'output.file_url',
    'video_url', 'url', 'result_url', 'result.video_url', 'result.url',
    'result.output.video_url', 'data.output.video_url', 'data.video_url', 'data.url',
    'outputs.0.url', 'outputs.0.video_url', 'videos.0.url', 'assets.0.url',
    'results.0.url', 'results.0.video_url', 'job.results.0.url', 'job.results.0.video_url',
    'data.results.0.url', 'data.results.0.video_url',
  ]);
  if (!value) return '';
  const url = String(value);
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/')) {
    try { return new URL(url, getDoubaoFastBaseUrl()).href; } catch { return url; }
  }
  return url;
};

const request = async (path: string, init: RequestInit): Promise<any> => {
  const apiKey = getDoubaoFastApiKey();
  if (!apiKey) {
    throw new Error('豆包无限2.0 Fast 需要 API Key：请在「参数设置 → 模型设置 → 豆包无限2.0 Fast」里填写');
  }
  const response = await fetch(`${getDoubaoFastBaseUrl()}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': apiKey,
      ...(init.headers || {}),
    },
  });
  const text = await response.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!response.ok) {
    const detail = firstOf(json, ['error_message', 'detail', 'error.message', 'message', 'msg'])
      || text.slice(0, 240)
      || response.statusText;
    throw new Error(`豆包接口 ${response.status}: ${detail}`);
  }
  if (!json || typeof json !== 'object') throw new Error('豆包接口返回不是 JSON');
  return json;
};

export interface DoubaoFastSettings {
  aspect_ratio?: string;
  duration?: string;
  resolution?: string;
}

export interface CreateDoubaoFastParams {
  prompt: string;
  settings: DoubaoFastSettings;
  /** 参考图（本地 base64 或公网 URL） */
  images?: string[];
  clientRequestId: string;
}

export interface DoubaoFastCreateResult {
  taskId: string;
}

export async function createDoubaoFastTask(params: CreateDoubaoFastParams): Promise<DoubaoFastCreateResult> {
  const body: Record<string, unknown> = {
    model: DOUBAO_FAST_MODEL_ID,
    prompt: params.prompt,
    settings: Object.fromEntries(
      Object.entries(params.settings).filter(([, value]) => value !== undefined && value !== null && value !== ''),
    ),
    client_request_id: params.clientRequestId,
  };
  const images = (params.images || []).filter(Boolean);
  if (images.length > 0) {
    body.assets = images.map(url => ({ type: 'image', url }));
  }
  const json = await request('/videos/generations', {
    method: 'POST',
    headers: { 'Idempotency-Key': params.clientRequestId },
    body: JSON.stringify(body),
  });
  const taskId = extractJobId(json);
  if (!taskId) throw new Error('豆包接口未返回任务 ID');
  return { taskId };
}

export type DoubaoFastStatus =
  | { status: 'completed'; videoUrl: string; progress?: number }
  | { status: 'failed'; failReason: string }
  | { status: 'processing'; progress?: number };

export async function checkDoubaoFastTask(taskId: string): Promise<DoubaoFastStatus> {
  const json = await request(`/jobs/${encodeURIComponent(taskId)}`, { method: 'GET' });
  const raw = firstOf(json, ['status', 'state', 'job.status', 'job.state', 'task.status', 'data.status', 'data.job.status', 'result.status']);
  const status = String(raw || '').trim().toLowerCase();
  const videoUrl = extractVideoUrl(json);
  const progressValue = firstOf(json, ['progress', 'percentage', 'data.progress', 'output.progress']);
  const progress = Number.isFinite(Number(progressValue)) ? Number(progressValue) : undefined;

  if (videoUrl && !['failed', 'error', 'canceled', 'cancelled'].includes(status)) {
    return { status: 'completed', videoUrl, progress: 100 };
  }
  if (['completed', 'succeeded', 'success', 'done'].includes(status)) {
    if (videoUrl) return { status: 'completed', videoUrl, progress: 100 };
    return { status: 'failed', failReason: '任务完成但没有返回视频地址' };
  }
  if (['failed', 'error', 'canceled', 'cancelled', 'timeout'].includes(status)) {
    const reason = firstOf(json, ['error_message', 'fail_reason', 'error.message', 'message', 'detail', 'data.error_message']);
    return { status: 'failed', failReason: String(reason || '视频生成失败') };
  }
  return { status: 'processing', progress };
}
