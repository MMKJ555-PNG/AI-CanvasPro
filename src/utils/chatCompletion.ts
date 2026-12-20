import { fetch } from './httpClient';

const WAIT_MS = 120_000;
const REFRESH_MS = 40;

export interface StreamMetrics {
  headersMs: number;
  firstTextMs: number;
  totalMs: number;
  frames: number;
  deliveries: number;
  maxGapMs: number;
  format: 'SSE' | 'JSON';
}

const timings = new WeakMap<Response, { start: number; headersMs: number }>();

export async function fetchChat(url: string, init: RequestInit, timeoutMs = WAIT_MS) {
  const start = performance.now();
  const timeout = new AbortController();
  const signal = init.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal;
  const timer = setTimeout(() => timeout.abort(new DOMException('等待模型响应超时', 'TimeoutError')), timeoutMs);
  try {
    signal.throwIfAborted();
    const response = await fetch(url, { ...init, signal });
    signal.throwIfAborted();
    timings.set(response, { start, headersMs: performance.now() - start });
    return response;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

interface ReadOptions {
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
  onMetrics?: (sample: StreamMetrics) => void;
  idleMs?: number;
}

export async function readChatCompletion(response: Response, options: ReadOptions = {}) {
  const { signal, onChunk, idleMs = WAIT_MS } = options;
  signal?.throwIfAborted();
  const reader = response.body?.getReader();
  if (!reader) throw new Error('模型没有返回内容');
  const { start, headersMs } = timings.get(response) ?? { start: performance.now(), headersMs: 0 };
  const decoder = new TextDecoder();
  let buffer = '', content = '', sse = false, finished = false;
  let frames = 0, deliveries = 0, lastDelivery = -1, firstTextMs = 0, maxGapMs = 0;
  let lastText = 0, delivery = 0, emitted = 0, lastFlush = 0;
  let refresh: ReturnType<typeof setTimeout> | undefined;
  let watchdog: ReturnType<typeof setTimeout>;
  let failure: unknown;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const arm = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => {
      failure = new DOMException('模型长时间没有返回新数据，请检查网络或重试', 'TimeoutError');
      cancel();
    }, idleMs);
  };
  function flush() {
    clearTimeout(refresh);
    refresh = undefined;
    if (!onChunk || emitted === content.length || signal?.aborted) return;
    emitted = content.length;
    lastFlush = performance.now();
    onChunk(content);
  }
  function consume(payload: string) {
    if (!payload) return;
    if (payload === '[DONE]') { finished = true; return; }
    let frame;
    try { frame = JSON.parse(payload); }
    catch { throw new Error('模型返回了无法识别的数据，请检查接口或重试'); }
    if (frame?.error) throw new Error(String(frame.error.message || frame.error).slice(0, 300));
    const choice = frame?.choices?.[0];
    const raw = choice?.delta?.content ?? choice?.message?.content ?? choice?.text;
    const piece = Array.isArray(raw)
      ? raw.map(part => typeof part?.text === 'string' ? part.text : '').join('')
      : raw;
    if (typeof piece === 'string' && piece) {
      const now = performance.now();
      if (!frames) firstTextMs = now - start;
      else maxGapMs = Math.max(maxGapMs, now - lastText);
      lastText = now;
      if (lastDelivery !== delivery) deliveries++;
      lastDelivery = delivery;
      frames++;
      content += piece;
      const delay = REFRESH_MS - (now - lastFlush);
      if (frames === 1 || delay <= 0) flush();
      else if (onChunk && !refresh) {
        refresh = setTimeout(() => {
          try { flush(); } catch (error) { failure = error; cancel(); }
        }, delay);
      }
    }
    const reason = choice?.finish_reason;
    if (reason === 'length' || reason === 'max_tokens') throw new Error('输出达到长度上限，请分段生成或提高模型输出上限');
    if (reason && reason !== 'stop') throw new Error('模型提前停止（' + reason + '），请检查输入或更换模型');
    if (reason === 'stop') finished = true;
  }

  signal?.addEventListener('abort', cancel, { once: true });
  arm();
  try {
    while (!finished) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (failure) throw failure;
      delivery++;
      buffer += decoder.decode(value, { stream: !done });
      if (!sse && /^(?:data:|:|event:|id:|retry:)/.test(buffer.trimStart())) sse = true;
      if (sse) {
        const lines = buffer.split('\n');
        buffer = done ? '' : lines.pop() || '';
        let active = false;
        for (const line of lines) {
          const field = line.trim();
          if (!field.startsWith('data:')) continue;
          const payload = field.slice(5).trim();
          if (payload) active = true;
          consume(payload);
          signal?.throwIfAborted();
          if (finished) break;
        }
        // Reasoning frames count as activity. Comment-only keepalives do not.
        if (active) arm();
      } else if (value?.length) arm();
      if (done) break;
    }
    if (!sse && buffer.trim()) consume(buffer.trim());
    if (sse && !finished) throw new Error('连接中断，未收到模型结束信号。请检查网络后重试');
    if (!content.trim()) throw new Error('模型返回内容为空，请重试或更换模型');
    flush();
    signal?.throwIfAborted();
    options.onMetrics?.({ headersMs, firstTextMs, totalMs: performance.now() - start,
      frames, deliveries, maxGapMs, format: sse ? 'SSE' : 'JSON' });
    return content;
  } catch (error) {
    // Desktop HTTP may reject an aborted read with a string instead of AbortError.
    signal?.throwIfAborted();
    if (!failure) flush();
    throw error;
  } finally {
    clearTimeout(watchdog!);
    clearTimeout(refresh);
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
