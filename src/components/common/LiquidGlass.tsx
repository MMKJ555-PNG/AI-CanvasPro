import { Children, forwardRef, memo, useCallback, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ComponentRef, type ReactNode } from 'react';
import { Button as AntButton, type ButtonProps } from 'antd';
import { useRecoilValue } from 'recoil';
import { h } from 'vue';
import { SegmentedControl, SegmentedControlItem } from '@ui-sdk/vue/segmented-control';
import {
  GlassCard, GlassLayer, GlassSlider, GlassSwitch, GlassTabs, GlassThinkingOrbs, type GlassOptics,
} from '@thegw/liquidglass-vue';
import { useGlassField, useGlassPane, useGlassReady, useGlassSelection, useGlassView, useReducedMotion } from '../../utils/liquidGlass';
import { themeState } from '../../store/themeStore';
import '../../styles/liquid-effects.css';

// Canvas layers need a concrete tint. Match the existing dark control glass in both themes.
const blackGlass = '#050509';

const surfaceOptics: GlassOptics = {
  bendMode: 'bezel', bendDepth: .34, refraction: 2.15, dispersion: .32, saturation: 1.5,
  rimShine: .74, rim: .85, inner: .55, light: .55, mirror: 1.15, cursorLight: true,
  borderColor: '#ffffff', borderAlpha: .46, dark: { tintColor: '#20232b', tint: .64, borderAlpha: .38 },
};

export const GlassPane = memo(function GlassPane({ large = false, frosted = false }: {
  large?: boolean; frosted?: boolean;
}) {
  const create = useCallback(() => h(GlassCard, {
    class: 'studio-pane-surface', except: '.studio-pane ~ *, [data-glass-skip]',
    ...(frosted && { blur: 12, tint: .72 }),
    optics: frosted
      ? { ...surfaceOptics, dark: { ...surfaceOptics.dark, tint: .74 } }
      : large ? { ...surfaceOptics, bendDepth: .06, rimShine: .48, inner: .3 } : surfaceOptics,
  }), [large, frosted]);
  const ref = useGlassPane(create);
  return <span ref={ref} className="studio-pane" aria-hidden="true" />;
});

// The optical host receives the pointer, so the engine can pull it without stretching the label.
export const ButtonLens = memo(function ButtonLens({ primary = false, choice = false }: {
  primary?: boolean; choice?: boolean;
}) {
  const dark = useRecoilValue(themeState) === 'dark';
  const filled = primary && !choice;
  const active = useGlassReady();
  const ref = useGlassView(active ? h(GlassLayer, {
    material: 'clear', trigger: 'button, a, [data-liquid-control]',
    backdrop: '.ant-modal-content, .ant-popover-inner, #root',
    except: '[data-choice-label], .studio-lens ~ *, .ant-btn-icon, [data-glass-skip]',
    swell: true, pull: true, tint: dark ? .56 : filled ? .82 : .62, blur: 2,
    optics: {
      tintColor: choice ? (dark ? '#384554' : '#e8f4ff')
        : dark || filled ? blackGlass : '#ffffff',
      borderColor: dark || filled ? '#ffffff' : '#62758f', borderAlpha: dark ? .15 : .24,
      bendMode: 'bezel', refraction: 2.15, bendDepth: .38, dispersion: .32, rimShine: .68,
      light: .76, rim: .9, inner: .6, cursorLight: true, shadow: .38, shadowOffset: .48,
    },
  }) : null);
  const lens = <span ref={ref} data-glass-host="" aria-hidden="true"
    className={choice ? 'nav-glass' : filled ? 'studio-lens studio-lens-primary' : 'studio-lens'} />;
  // Separate the renderer's pointer pull from the selection's travel between items.
  return choice ? <span data-choice-indicator="" aria-hidden="true">{lens}</span> : lens;
});

export function GlassChoiceGroup({ label, value, className, children }: {
  label: string; value: string | number | null | undefined; className: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useGlassSelection(ref, value);
  return <div ref={ref} role="group" aria-label={label} data-choice-group="" className={className}>{children}</div>;
}

// A list of media cards only needs one moving surface, regardless of its length.
export function CardSelection() {
  return <span data-choice-indicator="" className="card-selection" aria-hidden="true" />;
}

// Compact native buttons retain their original dimensions, refs and event handlers.
type ControlProps = ButtonHTMLAttributes<HTMLButtonElement> & { primary?: boolean };
export const GlassControl = forwardRef<HTMLButtonElement, ControlProps>(function GlassControl(
  { children, primary, type = 'button', ...props }, ref,
) {
  const choice = props['aria-pressed'] != null;
  return (
    <button ref={ref} type={type} {...props} data-liquid-control={choice ? 'choice' : primary ? 'primary' : 'default'}>
      {!props.disabled && <ButtonLens primary={primary} choice={choice} />}
      {choice ? <span data-choice-label="">{children}</span> : children}
    </button>
  );
});

// Keep Ant's ref, keyboard handling, loading state, icons, and tooltip/popconfirm triggers.
export const Button = forwardRef<ComponentRef<typeof AntButton>, ButtonProps>(function Button(
  { children, className, ...props }, ref,
) {
  const hasLens = (children != null || !!props.icon) && !props.disabled && !props.loading && !props.danger &&
    (!props.type || props.type === 'primary' || props.type === 'default');
  const iconOnly = hasLens && children == null;
  return (
    <AntButton {...props} ref={ref} className={iconOnly ? `ant-btn-icon-only ${className ?? ''}` : className}>
      {hasLens ? [<ButtonLens key="glass" primary={props.type === 'primary' && !props.ghost} />, ...Children.toArray(children)] : children}
    </AntButton>
  );
});

type Choice = string | { value: string; label: string };
interface TabProps {
  label: string;
  value: string | null;
  options: readonly Choice[];
  onChange: (value: string) => void;
  className?: string;
}

export const LensTabs = memo(function LensTabs({ value, label, options, onChange, className = '' }: TabProps) {
  // Keep text in the DOM above the moving lens, outside of its refraction texture.
  const ready = useGlassReady();
  const [focused, setFocused] = useState(false);
  const update = (next: string | null) => { if (next !== null && next !== value) onChange(next); };
  // Keep the same keyboard control while shaders are cold. Do not replace a focused tab.
  const ref = useGlassView(!ready || focused ? h(SegmentedControl, {
    'aria-label': label, modelValue: value, 'onUpdate:modelValue': update,
    onFocusin: () => setFocused(true),
    onFocusout: (event: FocusEvent) => {
      if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) setFocused(false);
    },
  }, () => options.map(item => {
    const key = typeof item === 'string' ? item : item.value;
    return h(SegmentedControlItem, {
      key, value: key, class: 'glass-native relative inline-flex items-center justify-center rounded-full',
    }, () => [
      key === value && h('span', { 'data-glass-highlight': '', class: 'absolute inset-0 rounded-full', 'aria-hidden': 'true' }),
      h('span', { class: 'relative' }, typeof item === 'string' ? item : item.label),
    ]);
  })) : h(GlassTabs, {
    label, modelValue: value, options: options.map(item => ({
      value: typeof item === 'string' ? item : item.value,
      label: '', 'aria-label': typeof item === 'string' ? item : item.label,
    })),
    'onUpdate:modelValue': update,
  }, {
    icon: ({ option }: { option: { 'aria-label': string } }) =>
      h('span', { 'data-glass-lens-skip': '' }, option['aria-label']),
  }));
  const reducedMotion = useReducedMotion();
  const previous = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const group = ref.current!;
    const selected = group.querySelector<HTMLElement>('[aria-checked="true"]');
    const from = previous.current;
    previous.current = selected;
    if (!from?.isConnected || !selected || selected === from || reducedMotion) return;
    // At non-default app zoom the library's canvas uses screen pixels. Animate the
    // highlight in layout coordinates there, and on machines without WebGL.
    const canvas = group.querySelector('canvas');
    if (canvas?.offsetWidth && getComputedStyle(canvas).visibility !== 'hidden') return;
    const dx = from.offsetLeft - selected.offsetLeft;
    const animation = selected.querySelector('[data-glass-highlight]')?.animate([
      { transform: `translateX(${dx}px)` },
      { transform: `translateX(${dx * .45}px) scale(1.16, .91)`, offset: .35 },
      { transform: `translateX(${-Math.sign(dx) * 2}px) scale(.98, 1.035)`, offset: .75 },
      { transform: 'none' },
    ], { duration: 340, easing: 'cubic-bezier(.25,.68,.4,1)' });
    return () => animation?.cancel();
  }, [value, reducedMotion, ref]);
  return <span ref={ref} className={'studio-tabs ' + className} />;
});

interface ToggleProps {
  checked: boolean;
  disabled?: boolean;
  showLabel?: boolean;
  size?: 'small';
  'aria-label': string;
  onChange: (value: boolean) => void;
}
export function Switch({ checked, disabled, showLabel, size, onChange, 'aria-label': label }: ToggleProps) {
  const theme = useRecoilValue(themeState);
  const ref = useGlassField(h(GlassSwitch, {
    modelValue: checked, 'onUpdate:modelValue': onChange, theme, disabled, color: blackGlass,
    size: size === 'small' ? 'sm' : 'md', label, labelSide: 'left',
  }));
  return <span className="studio-switch" data-show-label={showLabel} ref={ref} />;
}

interface RangeProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
}
export function Slider({ value, onChange, ...options }: RangeProps) {
  const theme = useRecoilValue(themeState);
  const ref = useGlassField(h(GlassSlider, {
    ...options, modelValue: value, 'onUpdate:modelValue': onChange, showValue: false, size: 'sm', theme, color: blackGlass,
  }));
  return <span className="studio-slider" ref={ref} />;
}

export function ThinkingIndicator({ size = 48, label = '加载中' }: { size?: number; label?: string }) {
  const paused = useReducedMotion();
  const ready = useGlassReady();
  const ref = useGlassView(h(GlassThinkingOrbs, {
    state: 'thinking', size, label: ready ? label : undefined, paused,
  }));
  return <span className="studio-thinking" role="status" aria-label={label}>
    <span ref={ref} aria-hidden="true" />{!ready && label}
  </span>;
}
