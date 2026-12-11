/**
 * Where a popup menu opens, and how tall it may get.
 *
 * Every menu in the app hangs off something — a button, a press on the page —
 * and every one of them used to open at its natural height. "Add element" grew
 * past the bottom of an iPad in landscape and of every phone held sideways, and
 * the rows past the edge simply could not be reached. So all of them ask here:
 * open below if it fits, above if it fits there, and otherwise take the roomier
 * side and scroll. A side with almost no room at all (a phone in landscape) is
 * no use to scroll in, so then the menu gets the whole screen height.
 */

const PAD = 8;
/** Below this, a scrolling menu shows two rows at a time: use the full height instead. */
const MIN_USEFUL = 220;

export function viewportHeight() {
  return window.visualViewport?.height ?? window.innerHeight;
}

/**
 * `top` and `bottom` are the anchor's edges in viewport pixels (the same number
 * twice for a single point); `height` is the menu's natural height.
 */
export function fitMenu(anchor: { top: number; bottom: number }, height: number, gap = 0): { top: number; maxHeight: number } {
  const vh = viewportHeight();
  const below = vh - PAD - (anchor.bottom + gap);
  const above = anchor.top - gap - PAD;
  if (height <= below) return { top: anchor.bottom + gap, maxHeight: below };
  if (height <= above) return { top: anchor.top - gap - height, maxHeight: above };
  if (Math.max(below, above) < MIN_USEFUL) return { top: PAD, maxHeight: vh - PAD * 2 };
  return below >= above
    ? { top: anchor.bottom + gap, maxHeight: below }
    : { top: PAD, maxHeight: above };
}

/** The height an element would be with no cap on it, borders included. */
export function naturalHeight(el: HTMLElement) {
  return el.scrollHeight + (el.offsetHeight - el.clientHeight);
}
