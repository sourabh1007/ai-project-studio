/** Edges of an element along the tab strip's scroll axis (e.g. from getBoundingClientRect). */
export interface HorizontalExtent {
  left: number;
  right: number;
}

/**
 * How far to scroll a horizontally scrolling tab strip so `tab` is fully
 * visible with `margin` px to spare: negative scrolls left, positive right,
 * 0 when it is already visible. A tab wider than the strip aligns its start.
 */
export function tabScrollDelta(strip: HorizontalExtent, tab: HorizontalExtent, margin = 24): number {
  const visible = strip.right - strip.left;
  if (tab.left < strip.left + margin || tab.right - tab.left + margin * 2 > visible) {
    return tab.left - strip.left - margin;
  }
  if (tab.right > strip.right - margin) return tab.right - strip.right + margin;
  return 0;
}
