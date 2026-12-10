export const SCROLL_LOCK_CLASS = 'parkbnb-scroll-locked';

export const MODAL_OVERLAY_SELECTOR = [
  '.fixed.inset-0',
  '[role="dialog"][aria-modal="true"]',
  '[data-modal-open="true"]',
  '.fixed.inset-x-0.top-14.bottom-0',
].join(', ');

export interface ScrollableElementLike {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  overflowY: string;
}

/**
 * Determines whether an element inside a modal can vertically scroll
 * in the requested direction (`deltaY > 0` = scrolling down, `< 0` = up).
 * When `deltaY === 0` or omitted, returns true if the container overflows vertically.
 */
export function canElementScrollVertically(
  el: ScrollableElementLike,
  deltaY = 0
): boolean {
  const isScrollableStyle = el.overflowY === 'auto' || el.overflowY === 'scroll' || el.overflowY === 'overlay';
  if (!isScrollableStyle) return false;
  if (el.scrollHeight <= el.clientHeight + 1) return false;

  if (deltaY === 0) return true;
  if (deltaY > 0) {
    return el.scrollTop + el.clientHeight < el.scrollHeight - 1;
  }
  return el.scrollTop > 1;
}

/**
 * Checks whether a touch/wheel event inside a locked viewport should be prevented
 * from propagating to the background document.
 * Allows natural scrolling inside overflowing modal containers; blocks backdrop
 * drag/wheel and scroll-boundary chaining to the background body.
 */
export function shouldPreventBackgroundScroll(
  ancestorsInsideModal: ScrollableElementLike[],
  deltaY = 0
): boolean {
  for (const node of ancestorsInsideModal) {
    if (canElementScrollVertically(node, deltaY)) {
      return false;
    }
  }
  return true;
}
