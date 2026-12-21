'use client';

import { useEffect } from 'react';
import { usePathname } from 'next/navigation';
import {
  MODAL_OVERLAY_SELECTOR,
  SCROLL_LOCK_CLASS,
  ScrollableElementLike,
  shouldPreventBackgroundScroll,
} from '@/lib/ui/scroll-lock';

function isElementVisibleOverlay(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden')) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el.classList.contains('hidden') || el.classList.contains('pointer-events-none')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
    // Allow fade-in animating overlays whose inline style isn't forcing invisible state
    if (style.animationName === 'none') return false;
  }
  return true;
}

function getVisibleOverlays(): HTMLElement[] {
  const candidates = Array.from(document.querySelectorAll<HTMLElement>(MODAL_OVERLAY_SELECTOR));
  return candidates.filter((el) => {
    // Skip nested backdrop divs inside an already-matched outer fixed inset-0 overlay
    const parentOverlay = el.parentElement?.closest<HTMLElement>(MODAL_OVERLAY_SELECTOR);
    if (parentOverlay && candidates.includes(parentOverlay)) {
      return false;
    }
    return isElementVisibleOverlay(el);
  });
}

function collectScrollableAncestors(
  target: EventTarget | null,
  boundaryOverlay: HTMLElement
): ScrollableElementLike[] {
  const chain: ScrollableElementLike[] = [];
  let cursor = target instanceof HTMLElement ? target : null;
  while (cursor && cursor !== document.body && cursor !== document.documentElement) {
    const style = window.getComputedStyle(cursor);
    chain.push({
      scrollHeight: cursor.scrollHeight,
      clientHeight: cursor.clientHeight,
      scrollTop: cursor.scrollTop,
      overflowY: style.overflowY,
    });
    if (cursor === boundaryOverlay) break;
    cursor = cursor.parentElement;
  }
  return chain;
}

/**
 * Global scroll-lock guardian mounted once in RootLayout.
 * Automatically locks html/body background scrolling whenever any modal, popup,
 * drawer, or dialog overlay is active in the DOM, and prevents mobile touch /
 * trackpad wheel scroll-chaining onto the background page.
 */
export function ModalScrollLock() {
  const pathname = usePathname();

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    let isLocked = false;
    let prevHtmlOverflow = '';
    let prevBodyOverflow = '';
    let prevBodyPaddingRight = '';
    let prevHtmlOverscroll = '';
    let prevBodyOverscroll = '';
    let lastTouchY: number | null = null;
    let rafId: number | null = null;

    const attachScrollListeners = () => {
      document.addEventListener('wheel', onWheel, { passive: false });
      document.addEventListener('touchstart', onTouchStart, { passive: true });
      document.addEventListener('touchmove', onTouchMove, { passive: false });
    };

    const detachScrollListeners = () => {
      document.removeEventListener('wheel', onWheel);
      document.removeEventListener('touchstart', onTouchStart);
      document.removeEventListener('touchmove', onTouchMove);
    };

    const lockScroll = () => {
      if (isLocked) return;
      isLocked = true;

      const html = document.documentElement;
      const body = document.body;

      prevHtmlOverflow = html.style.overflow;
      prevBodyOverflow = body.style.overflow;
      prevBodyPaddingRight = body.style.paddingRight;
      prevHtmlOverscroll = html.style.overscrollBehavior;
      prevBodyOverscroll = body.style.overscrollBehavior;

      const scrollbarWidth = Math.max(0, window.innerWidth - html.clientWidth);
      const computedPaddingRight = parseFloat(window.getComputedStyle(body).paddingRight || '0') || 0;

      html.classList.add(SCROLL_LOCK_CLASS);
      body.classList.add(SCROLL_LOCK_CLASS);
      html.style.overflow = 'hidden';
      body.style.overflow = 'hidden';
      html.style.overscrollBehavior = 'none';
      body.style.overscrollBehavior = 'none';

      if (scrollbarWidth > 0) {
        body.style.paddingRight = `${computedPaddingRight + scrollbarWidth}px`;
      }

      // Only register non-passive wheel/touch listeners while a modal is actually open
      // so normal page scrolling always runs on the compositor thread.
      attachScrollListeners();
    };

    const unlockScroll = () => {
      if (!isLocked) return;
      isLocked = false;
      detachScrollListeners();

      const html = document.documentElement;
      const body = document.body;

      html.classList.remove(SCROLL_LOCK_CLASS);
      body.classList.remove(SCROLL_LOCK_CLASS);
      html.style.overflow = prevHtmlOverflow;
      body.style.overflow = prevBodyOverflow;
      body.style.paddingRight = prevBodyPaddingRight;
      html.style.overscrollBehavior = prevHtmlOverscroll;
      body.style.overscrollBehavior = prevBodyOverscroll;
    };

    const syncLockState = () => {
      const overlays = getVisibleOverlays();
      if (overlays.length > 0) {
        lockScroll();
      } else {
        unlockScroll();
      }
    };

    const scheduleSync = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        syncLockState();
      });
    };

    const findOwningOverlay = (target: EventTarget | null, overlays: HTMLElement[]): HTMLElement | null => {
      if (!(target instanceof Node)) return overlays[overlays.length - 1] || null;
      for (let i = overlays.length - 1; i >= 0; i--) {
        if (overlays[i].contains(target)) {
          return overlays[i];
        }
      }
      return overlays[overlays.length - 1] || null;
    };

    const onWheel = (e: WheelEvent) => {
      if (!isLocked) return;
      if (Math.abs(e.deltaY) < 0.01) return;
      const overlays = getVisibleOverlays();
      if (overlays.length === 0) return;

      const owner = findOwningOverlay(e.target, overlays);
      if (!owner) return;
      // Allow interactive selects / range controls naturally inside modal
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
        return;
      }

      const ancestors = collectScrollableAncestors(e.target, owner);
      if (shouldPreventBackgroundScroll(ancestors, e.deltaY)) {
        e.preventDefault();
      }
    };

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 1) {
        lastTouchY = e.touches[0].clientY;
      } else {
        lastTouchY = null;
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!isLocked) return;
      if (e.touches.length !== 1) return;

      const overlays = getVisibleOverlays();
      if (overlays.length === 0) return;

      const currentY = e.touches[0].clientY;
      // Touch dragging down moves finger down -> deltaY < 0 (scroll content up)
      const deltaY = lastTouchY !== null ? lastTouchY - currentY : 0;
      lastTouchY = currentY;

      const owner = findOwningOverlay(e.target, overlays);
      if (!owner) return;

      const ancestors = collectScrollableAncestors(e.target, owner);
      if (shouldPreventBackgroundScroll(ancestors, deltaY)) {
        e.preventDefault();
      }
    };

    const observer = new MutationObserver(() => {
      scheduleSync();
    });

    // Avoid observing high-frequency `class`/`style` changes across the entire DOM tree
    // (hover toggles, Leaflet pan/zoom transforms, CSS transitions).
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'aria-hidden', 'data-modal-open'],
    });

    syncLockState();

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      detachScrollListeners();
      unlockScroll();
    };
  }, [pathname]);

  return null;
}
