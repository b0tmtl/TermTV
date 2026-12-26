// Virtualized grid / list. Only the rows on screen (plus a small margin) are in the DOM, so a
// category with 20,000 channels or movies stays fast. Arrow keys inside the grid move an index;
// leaving its edges hands the key back to spatial navigation.

import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { focus, focused, registerHandlers, restoreDone, restoreTarget } from '@/navigation/focus';
import type { KeyInfo } from '@/platform/tv';

export interface VGridProps<T> {
  id: string;
  items: T[];
  columns: number;
  rowHeight: number;
  colWidth?: number;
  height: number;
  initialIndex?: number;
  /** Render one cell; spread `cellProps` on the focusable element. */
  render: (item: T, index: number, cellProps: { id: string; onFocus: () => void }) => ComponentChildren;
  onIndex?: (index: number) => void;
  /** Extra keys while an item is focused. */
  onKey?: (k: KeyInfo, index: number) => boolean | void;
  /** Rows kept above the focused one when scrolling. */
  leadRows?: number;
  class?: string;
}

/** Items are recognized by `key` or `id`, whatever the list shows. */
function keyOf(item: unknown): string | undefined {
  const x = item as { key?: string; id?: string } | undefined;
  return x ? x.key || x.id : undefined;
}

/** Where to start when the user comes back to this list; -1 when they don't. */
function restoredIndex(id: string, items: unknown[]): number {
  const r = restoreTarget();
  if (!r || !items.length || r.fid.slice(0, r.fid.lastIndexOf(':')) !== id) return -1;
  const byKey = r.item ? items.findIndex((i) => keyOf(i) === r.item) : -1;
  return byKey >= 0 ? byKey : Math.max(0, Math.min(items.length - 1, Number(r.fid.slice(id.length + 1)) || 0));
}

export function VGrid<T>(p: VGridProps<T>) {
  const { items, columns, rowHeight, height } = p;
  const visibleRows = Math.max(1, Math.floor(height / rowHeight));
  const [restored] = useState(() => restoredIndex(p.id, items));
  const start = restored >= 0 ? restored : p.initialIndex || 0;
  const [index, setIndex] = useState(Math.min(start, Math.max(0, items.length - 1)));
  const [top, setTop] = useState(() => clampTop(Math.floor(start / columns) - (p.leadRows || 0), visibleRows, items.length, columns));
  const pendingFocus = useRef(restored >= 0);
  const root = useRef<HTMLDivElement | null>(null);

  const totalRows = Math.ceil(items.length / columns);
  // Read before this render changes the page: removing the focused item must not lose the focus.
  const focusedNow = focused();
  const hadFocus = !!focusedNow && !!root.current && root.current.contains(focusedNow);

  const moveTo = (next: number) => {
    next = Math.max(0, Math.min(items.length - 1, next));
    const row = Math.floor(next / columns);
    let t = top;
    const lead = p.leadRows || 0;
    if (row < t + lead) t = row - lead;
    else if (row >= t + visibleRows - lead) t = row - visibleRows + 1 + lead;
    t = clampTop(t, visibleRows, items.length, columns);
    pendingFocus.current = true;
    setTop(t);
    setIndex(next);
    if (p.onIndex) p.onIndex(next);
  };

  useLayoutEffect(() => {
    if (hadFocus && !focused()) pendingFocus.current = true;
    if (!pendingFocus.current || index > items.length - 1) return;
    pendingFocus.current = false;
    const el = root.current && (root.current.querySelector(`[data-fid="${p.id}:${index}"]`) as HTMLElement | null);
    if (el) focus(el, { scroll: false });
  });

  useLayoutEffect(() => {
    if (restored < 0) return;
    restoreDone();
    if (p.onIndex) p.onIndex(restored);
  }, []);

  // Items changed (another category): keep the index in range.
  useLayoutEffect(() => {
    if (index > items.length - 1) {
      const last = Math.max(0, items.length - 1);
      setIndex(last);
      setTop((t) => clampTop(t, visibleRows, items.length, columns));
      if (p.onIndex && items.length) p.onIndex(last);
    }
  }, [items]);

  const onKey = (k: KeyInfo): boolean => {
    const el = focused();
    if (!el || !root.current || !root.current.contains(el)) return false;
    const col = index % columns;
    if (p.onKey && p.onKey(k, index)) return true;
    switch (k.key) {
      case 'down':
        if (index + columns < items.length) return moveTo(index + columns), true;
        if (Math.floor(index / columns) < totalRows - 1) return moveTo(items.length - 1), true;
        return false;
      case 'up':
        if (index - columns >= 0) return moveTo(index - columns), true;
        return false;
      case 'right':
        if (col < columns - 1 && index + 1 < items.length) return moveTo(index + 1), true;
        return false;
      case 'left':
        if (col > 0) return moveTo(index - 1), true;
        return false;
      case 'chDown':
      case 'ff':
        return moveTo(index + columns * (visibleRows - 1)), true;
      case 'chUp':
      case 'rw':
        return moveTo(index - columns * (visibleRows - 1)), true;
      default:
        return false;
    }
  };

  const first = Math.max(0, top - 1);
  const last = Math.min(totalRows - 1, top + visibleRows);
  const rows: ComponentChildren[] = [];
  for (let r = first; r <= last; r++) {
    const cells: ComponentChildren[] = [];
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      if (i >= items.length) break;
      cells.push(
        p.render(items[i], i, {
          id: `${p.id}:${i}`,
          onFocus: () => {
            const el = focused();
            const key = keyOf(items[i]);
            if (el && key) el.setAttribute('data-item', key);
            if (i !== index) {
              setIndex(i);
              if (p.onIndex) p.onIndex(i);
            }
          },
        }),
      );
    }
    rows.push(
      <div class="vgrid-row" key={r} style={{ top: r * rowHeight + 'px', height: rowHeight + 'px' }}>
        {cells}
      </div>,
    );
  }

  return (
    <div
      class={'vgrid ' + (p.class || '')}
      data-grid={p.id}
      data-grid-index={index}
      style={{ height: height + 'px' }}
      ref={(el) => {
        root.current = el;
        if (el) registerHandlers(el, { onKey });
      }}
    >
      {/* Rows sit at fixed positions inside one layer that slides: scrolling moves a GPU layer
          instead of repainting every poster on screen, which is what made old TVs stutter. */}
      <div class="vgrid-inner" style={{ transform: `translate3d(0, ${-top * rowHeight}px, 0)` }}>
        {rows}
      </div>
    </div>
  );
}

function clampTop(t: number, visibleRows: number, count: number, columns: number): number {
  const totalRows = Math.ceil(count / columns);
  return Math.max(0, Math.min(t, totalRows - visibleRows));
}
