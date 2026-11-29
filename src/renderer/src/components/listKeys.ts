import React, { useState } from 'react';

/**
 * ↑ / ↓ (PageUp / PageDown for bigger steps) through a list while the focus stays in its search box. `defaultIndex` is
 * what Enter picks before any arrow is pressed (-1 = nothing); typing (`resetKey`) goes back to it.
 */
export function useListKeys(count: number, defaultIndex: number, resetKey: string) {
  const [moved, setMoved] = useState<{ key: string; index: number } | null>(null);
  const active = moved && moved.key === resetKey ? Math.min(moved.index, count - 1) : defaultIndex;
  return {
    active,
    /** True when the key was an arrow and has been dealt with. */
    onArrow(e: React.KeyboardEvent): boolean {
      const step = ({ ArrowDown: 1, ArrowUp: -1, PageDown: 5, PageUp: -5 } as Record<string, number>)[e.key];
      if (!step || count === 0) return false;
      e.preventDefault();
      setMoved({ key: resetKey, index: Math.max(0, Math.min(count - 1, active < 0 ? 0 : active + step)) });
      return true;
    },
  };
}

/** Ref for the highlighted row: keeps it in view. */
export const scrollIntoViewRef = (el: HTMLElement | null) => { el?.scrollIntoView?.({ block: 'nearest' }); };
