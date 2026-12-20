import { memo, useMemo, type CSSProperties, type MouseEventHandler } from 'react';
import { computed, defineComponent, h, nextTick, ref, shallowRef, type PropType, type VNode } from 'vue';
import { GlassPopupAnchor, GlassPopupSurface, useGlassPopup } from '@thegw/liquidglass-vue';
import {
  Select as SelectRoot, SelectClear, SelectContent, SelectEmpty, SelectGroup, SelectGroupLabel,
  SelectInput, SelectItem, SelectLabel, SelectList, SelectTrigger, SelectValue,
} from '@ui-sdk/vue/select';
import { useGlassField } from '../../utils/liquidGlass';
import styles from './GlassSelect.module.css';

type Value = string | number;
type Option<T extends Value = Value> = { value: T; label: string; disabled?: boolean };
type NamedItem<T extends Value> = { id: T; name?: string };
type Group<T extends Value> = { label: string; options: Option<T>[] };
type Entry = Option | { type: 'group'; label: string; items: Option[] };

type SelectProps<T extends Value> = {
  label: string;
  value?: T;
  options: readonly (Option<T> | Group<T> | NamedItem<T>)[];
  placeholder?: string;
  disabled?: boolean;
  showSearch?: boolean;
  size?: 'small' | 'large';
  className?: string;
  style?: CSSProperties;
  popupWidth?: number;
  previewFont?: boolean;
  onClick?: MouseEventHandler<HTMLSpanElement>;
} & (
  | { allowClear: true; onChange: (value: T | undefined) => void }
  | { allowClear?: false; onChange?: (value: T) => void }
);

const ROW = 40;
const OVERSCAN = 4;
const VISIBLE_ROWS = 8;

// SDK 保留完整数据用于搜索、键盘定位和读屏。长列表仅挂载视口附近的行，
// 避免玻璃动画每一帧都需要为数百个不可见的选项计算样式。
function useOptionList(props: { items: Entry[]; previewFont: boolean }) {
  const virtual = computed(() => props.items.reduce((n, e) => n + ('items' in e ? e.items.length : 1), 0) > 48);
  const list = shallowRef<{ $el: HTMLElement }>();
  const first = ref(0);
  let visible: Entry[] = [];

  function reveal(_: unknown, { index, event }: { index: number; event?: Event }) {
    if (!virtual.value || index < 0 || event?.type === 'pointermove') return;
    nextTick(() => {
      const el = list.value?.$el;
      if (!el?.clientHeight) return;
      // SDK 的 index 不计分组标题，滚动坐标需要计入标题的高度。
      let row = index, count = 0;
      for (const entry of visible) {
        if ('items' in entry) { row++; count += entry.items.length; }
        else count++;
        if (count > index) break;
      }
      const top = row * ROW;
      if (top < el.scrollTop) el.scrollTop = top;
      else if (top + ROW > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW - el.clientHeight;
      first.value = Math.floor(el.scrollTop / ROW);
    });
  }

  function rows({ state }: { state: { items: Entry[] } }) {
    visible = state.items;
    const totalRows = virtual.value
      ? state.items.reduce((count, entry) => count + ('items' in entry ? entry.items.length + 1 : 1), 0)
      : 0;
    // Filtering can shrink the result set while the list is scrolled near its end.
    // Clamp the cached viewport before calculating spacer heights so old scroll
    // coordinates never leave a large blank area above the new results.
    const currentFirst = virtual.value
      ? Math.min(first.value, Math.max(0, totalRows - VISIBLE_ROWS))
      : 0;
    if (currentFirst !== first.value) first.value = currentFirst;
    const start = virtual.value ? Math.max(0, currentFirst - OVERSCAN) : 0;
    const end = virtual.value ? currentFirst + VISIBLE_ROWS + OVERSCAN : Infinity;
    const nodes: VNode[] = [];
    let row = 0, index = 0;
    function option({ value, label, disabled }: Option, at: number, position: number) {
      return h(SelectItem, {
        key: value, value, label, disabled, title: label, index: virtual.value ? at : undefined,
        style: { '--glass-i': Math.max(0, position - currentFirst), fontFamily: props.previewFont && value ? String(value) : undefined },
      }, () => h('span', label));
    }
    for (const entry of visible) {
      if ('value' in entry) {
        if (row >= start && row < end) nodes.push(option(entry, index, row));
        row++;
        index++;
        continue;
      }
      const heading = row++;
      const children: VNode[] = [];
      if (heading >= start && heading < end) children.push(h(SelectGroupLabel, {
        'data-glass-item': '', style: { '--glass-i': Math.max(0, heading - currentFirst) },
      }, () => entry.label));
      for (let i = Math.max(0, start - row); i < Math.min(entry.items.length, end - row); i++) {
        children.push(option(entry.items[i], index + i, row + i));
      }
      if (children.length) nodes.push(h(SelectGroup, { key: 'group-' + heading, 'aria-label': entry.label }, () => children));
      row += entry.items.length;
      index += entry.items.length;
    }
    if (!virtual.value) return nodes;
    return h('div', { style: { paddingTop: start * ROW + 'px', paddingBottom: Math.max(0, row - end) * ROW + 'px' } }, nodes);
  }

  const renderList = () => h(SelectList, {
    ref: list,
    onScroll: virtual.value ? (e: Event) => { first.value = Math.floor((e.currentTarget as HTMLElement).scrollTop / ROW); } : undefined,
  }, { default: rows });
  function resetViewport() {
    first.value = 0;
    nextTick(() => {
      const el = list.value?.$el;
      if (el) el.scrollTop = 0;
    });
  }
  return { virtual, reveal, renderList, resetViewport };
}

// 与 GlassSelect 共用触发器、浮层和弹簧。组合底层控件以支持分组、搜索及非字符串值。
const Field = defineComponent({
  props: {
    label: { type: String, required: true },
    items: { type: Array as PropType<Entry[]>, required: true },
    value: [String, Number],
    placeholder: String,
    disabled: Boolean,
    allowClear: Boolean,
    showSearch: Boolean,
    previewFont: Boolean,
    popupWidth: Number,
  },
  emits: { change: (_value: Value | null) => true },
  setup(props, { emit }) {
    const popup = useGlassPopup(() => ({ opening: 'stretch', tempo: 'quick' }));
    const { virtual, reveal, renderList, resetViewport } = useOptionList(props);
    const title = computed(() => {
      if (props.value == null) return props.placeholder;
      for (const entry of props.items) {
        const item = 'items' in entry ? entry.items.find(item => item.value === props.value) : entry;
        if (item?.value === props.value) return item.label;
      }
    });
    return () => h(SelectRoot, {
      items: props.items, value: props.value ?? null, placeholder: props.placeholder,
      disabled: props.disabled, filter: 'contains',
      virtualFocus: virtual.value, onHighlight: reveal,
      onQueryChange: resetViewport,
      onValueChange: (value: Value | null) => emit('change', value),
    }, () => [
      h(SelectLabel, { class: 'sr-only' }, () => props.label),
      h(SelectTrigger, { 'data-glass-host': '', class: styles.trigger, title: title.value }, () => [
        h(GlassPopupAnchor, { popup: popup.value }),
        h(SelectValue, { style: { fontFamily: props.previewFont && props.value ? String(props.value) : undefined } }),
        h('svg', { 'aria-hidden': 'true', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
          'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }, [h('path', { d: 'm6 9 6 6 6-6' })]),
      ]),
      props.allowClear && props.value != null && !props.disabled
        ? h(SelectClear, { 'aria-label': '清空' + props.label, class: styles.clear }, () => '×') : null,
      h(SelectContent, {
        'data-glass-popup': '', 'data-glass-skip': '', sideOffset: 12, class: [styles.popup, virtual.value && styles.virtual],
        style: props.popupWidth ? { width: props.popupWidth + 'px' } : undefined,
      }, () => [
        h(GlassPopupSurface, { popup: popup.value }),
        props.showSearch ? h(SelectInput, {
          'aria-label': '搜索' + props.label, placeholder: '搜索' + props.label, 'data-glass-item': '',
        }) : null,
        h(SelectEmpty, { 'data-glass-item': '' }, () => props.items.length ? '无匹配项' : '暂无数据'),
        renderList(),
      ]),
    ]);
  },
});

function SelectField<T extends Value>(props: SelectProps<T>) {
  const { options, value, label, size, className, style, onClick } = props;
  // 复用页面的数据数组，输入提示词、接收流式文本时无需反复构建模型列表。
  const items = useMemo(() => options.map((entry): Entry => {
    if ('options' in entry) return { type: 'group', label: entry.label, items: entry.options };
    if ('id' in entry) return { value: entry.id, label: entry.name || String(entry.id) };
    return entry;
  }), [options]);
  const ref = useGlassField(h(Field, {
    label, items, value, placeholder: props.placeholder, disabled: props.disabled,
    showSearch: props.showSearch, allowClear: props.allowClear, previewFont: props.previewFont,
    popupWidth: props.popupWidth,
    onChange: (next: Value | null) => {
      if (next === null) {
        if (props.allowClear) props.onChange(undefined);
      } else if (next !== value) props.onChange?.(next as T);
    },
  }));

  return <span ref={ref} className={`${styles.field} ${className ?? ''}`}
    data-size={size} style={style} onClick={onClick}
    onKeyDown={event => {
      // 下拉框已处理的 Esc 不应继续关闭外层 Ant 弹窗。
      if (event.key === 'Escape' && event.defaultPrevented) event.stopPropagation();
    }} />;
}

export const Select = memo(SelectField) as typeof SelectField;
