import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { observeNearby } from './observeNearby';
import { createApp, render, shallowRef, type VNode } from 'vue';

// Shader compilation in the glass library is synchronous. Show the CSS surfaces
// first, then upgrade once, after a quiet interval. Never delay a button handler.
const waiting = new Set<() => void>();
let ready = false;
let timer: number | undefined;
let idle: number | undefined;
// Capture scroll on nested lists as well. Touch inertia and dragging a scrollbar
// can continue long after the last wheel or pointer event.
const activity = ['pointerdown', 'keydown', 'wheel', 'scroll', 'input', 'visibilitychange'];

function stopWaiting() {
  clearTimeout(timer);
  if (idle !== undefined) window.cancelIdleCallback?.(idle);
  for (const event of activity) document.removeEventListener(event, waitForIdle, true);
}

function activateGlass() {
  if (document.hidden) return;
  ready = true;
  stopWaiting();
  waiting.forEach(notify => notify());
  waiting.clear();
}

function waitForIdle() {
  clearTimeout(timer);
  if (idle !== undefined) window.cancelIdleCallback?.(idle);
  if (document.hidden) return;
  timer = window.setTimeout(() => {
    if (typeof window.requestIdleCallback === 'function') {
      idle = window.requestIdleCallback(activateGlass, { timeout: 800 });
    } else {
      activateGlass();
    }
  }, 420);
}

function subscribeReady(notify: () => void) {
  if (ready) return () => {};
  if (!waiting.size) {
    for (const event of activity) document.addEventListener(event, waitForIdle, { capture: true, passive: true });
    waitForIdle();
  }
  waiting.add(notify);
  return () => {
    waiting.delete(notify);
    if (!waiting.size && !ready) stopWaiting();
  };
}

export function useGlassReady() {
  return useSyncExternalStore(subscribeReady, () => ready);
}

// The renderer joins nearby buttons on the same page. A dialog is a separate surface,
// so freeze the layers below it, including dialogs that Ant keeps mounted while hidden.
const dialogs = new Map<HTMLElement, { count: number; observer: MutationObserver }>();

let scheduled = false;
function scheduleGlassLayers() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(updateGlassLayers);
}

function freeze(element: HTMLElement, frozen: boolean) {
  // Each live lens observes this attribute, even a write of the same value wakes it.
  if (element.dataset.glassFrozen !== String(frozen)) element.dataset.glassFrozen = String(frozen);
}

function updateGlassLayers() {
  scheduled = false;
  let front: HTMLElement | null = null;
  let z = -Infinity;
  for (const dialog of dialogs.keys()) {
    const style = getComputedStyle(dialog);
    const order = Number.parseInt(style.zIndex) || 0;
    const above = !front || order > z || (order === z && front.compareDocumentPosition(dialog) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (style.display !== 'none' && dialog.isConnected && above) {
      front = dialog;
      z = order;
    }
  }
  const root = document.getElementById('root');
  if (root) freeze(root, document.hidden || !!front);
  for (const dialog of dialogs.keys()) freeze(dialog, document.hidden || dialog !== front);
}

document.addEventListener('visibilitychange', scheduleGlassLayers);
if (document.hidden) scheduleGlassLayers();
if (import.meta.hot) {
  import.meta.hot.dispose(() => document.removeEventListener('visibilitychange', scheduleGlassLayers));
}

function registerGlassLayer(host: HTMLElement) {
  const dialog = host.closest<HTMLElement>('.ant-modal-wrap');
  if (!dialog) return;
  let layer = dialogs.get(dialog);
  if (!layer) {
    const observer = new MutationObserver(scheduleGlassLayers);
    observer.observe(dialog, { attributes: true, attributeFilter: ['style', 'class'] });
    layer = { count: 0, observer };
    dialogs.set(dialog, layer);
    // Ant attaches the portal after its children have run their layout effects.
    freeze(dialog, document.hidden);
    scheduleGlassLayers();
  }
  layer.count++;
  return () => {
    if (--layer.count) return;
    layer.observer.disconnect();
    dialogs.delete(dialog);
    delete dialog.dataset.glassFrozen;
    scheduleGlassLayers();
  };
}

// A pane is decorative. Keep the React card and its controls in the DOM, but
// allocate its Vue tree, canvas and per-view listeners only near the viewport.
export function useGlassPane(create: () => VNode) {
  const host = useRef<HTMLSpanElement>(null);
  const active = useGlassReady();
  useLayoutEffect(() => {
    if (!active) return;
    const element = host.current!;
    const unregister = registerGlassLayer(element);
    let mounted = false;
    let release: number | undefined;
    const unmount = () => {
      if (mounted) render(null, element);
      mounted = false;
    };
    const show = (visible: boolean) => {
      clearTimeout(release);
      if (visible && !mounted) {
        render(create(), element);
        mounted = true;
      } else if (!visible && mounted) {
        // Keep a warm surface when the scroll direction reverses at a card edge.
        release = window.setTimeout(unmount, 200);
      }
    };
    const stop = observeNearby(element, show);
    return () => {
      stop();
      clearTimeout(release);
      unmount();
      unregister?.();
    };
  }, [create, active]);
  return host;
}

// Vue only owns the descendants of this leaf. Keep its engine and spring state across React renders.
export function useGlassView(view: VNode | null) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = host.current!;
    const unregister = registerGlassLayer(element);
    return () => {
      render(null, element);
      unregister?.();
    };
  }, []);
  useLayoutEffect(() => {
    render(view, host.current!);
  }, [view]);
  return host;
}

// Each independently mounted form control needs a unique prefix for its label and input IDs.
export function useGlassField(view: VNode) {
  const id = useId();
  const host = useRef<HTMLSpanElement>(null);
  const [current] = useState(() => shallowRef(view));
  useLayoutEffect(() => {
    const unregister = registerGlassLayer(host.current!);
    const app = createApp({ render: () => current.value });
    app.config.idPrefix = 'glass-' + id;
    app.mount(host.current!);
    return () => {
      app.unmount();
      unregister?.();
    };
  }, [id, current]);
  useLayoutEffect(() => { current.value = view; }, [current, view]);
  return host;
}

const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
function subscribe(callback: () => void) {
  motion.addEventListener('change', callback);
  return () => motion.removeEventListener('change', callback);
}

export function useReducedMotion() {
  return useSyncExternalStore(subscribe, () => motion.matches);
}

// Animate the optical layer alone, including unequal widths and wrapped rows.
export function useGlassSelection(group: RefObject<HTMLElement>, value: string | number | null | undefined, suspended = false) {
  const previous = useRef<HTMLElement | null>(null);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const root = group.current;
    const current = suspended ? null : root?.querySelector<HTMLElement>('[aria-current], [aria-pressed="true"]') ?? null;
    const from = previous.current;
    previous.current = current;
    if (!root || reduced || !current || !from?.isConnected || from === current) return;
    const lens = current.querySelector<HTMLElement>(':scope > [data-choice-indicator]');
    if (!lens || !root.offsetWidth || !current.offsetWidth || !from.offsetWidth) return;
    const before = from.getBoundingClientRect();
    const after = current.getBoundingClientRect();
    const zoom = root.getBoundingClientRect().width / root.offsetWidth;
    if (!zoom || !after.width || !after.height) return;
    const x = (before.x - after.x + (before.width - after.width) / 2) / zoom;
    const y = (before.y - after.y + (before.height - after.height) / 2) / zoom;
    if (!x && !y) return;
    const vertical = Math.abs(y) > Math.abs(x);
    const stretch = vertical ? 'scale(.96, 1.38)' : 'scale(1.18, .93)';
    const settle = vertical ? 'scale(1.02, .94)' : 'scale(.97, 1.04)';
    const animation = lens.animate([
      { transform: `translate(${x}px,${y}px) scale(${before.width / after.width},${before.height / after.height})`, pointerEvents: 'none' },
      { transform: `translate(${x * .46}px,${y * .46}px) ${stretch}`, offset: .32 },
      { transform: `translate(${-Math.sign(x) * 2}px,${-Math.sign(y) * 3}px) ${settle}`, offset: .71 },
      { transform: 'none', pointerEvents: 'none' },
    ], { duration: 380, easing: 'cubic-bezier(.24,.66,.38,1)' });
    return () => animation.cancel();
  }, [group, value, suspended, reduced]);
}
