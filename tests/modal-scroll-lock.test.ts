import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import {
  canElementScrollVertically,
  MODAL_OVERLAY_SELECTOR,
  SCROLL_LOCK_CLASS,
  shouldPreventBackgroundScroll,
} from '../src/lib/ui/scroll-lock';

describe('Global Modal Background Scroll Lock & Scroll-Chaining Prevention', () => {
  it('1. Allows scrolling inside an overflowing modal container when scroll range remains', () => {
    const innerModalBody = {
      scrollHeight: 900,
      clientHeight: 500,
      scrollTop: 120,
      overflowY: 'auto',
    };

    assert.equal(canElementScrollVertically(innerModalBody, 40), true);
    assert.equal(canElementScrollVertically(innerModalBody, -40), true);
    assert.equal(shouldPreventBackgroundScroll([innerModalBody], 40), false);
    assert.equal(shouldPreventBackgroundScroll([innerModalBody], -40), false);
  });

  it('2. Blocks scroll chaining when inner container hits top/bottom boundary or user drags backdrop', () => {
    const atTop = {
      scrollHeight: 900,
      clientHeight: 500,
      scrollTop: 0,
      overflowY: 'auto',
    };
    const atBottom = {
      scrollHeight: 900,
      clientHeight: 500,
      scrollTop: 400,
      overflowY: 'auto',
    };
    const backdrop = {
      scrollHeight: 700,
      clientHeight: 700,
      scrollTop: 0,
      overflowY: 'visible',
    };

    // Trying to scroll up past top of modal -> blocked so page behind won't scroll
    assert.equal(shouldPreventBackgroundScroll([atTop, backdrop], -20), true);
    // Still allowed to scroll down into modal content
    assert.equal(shouldPreventBackgroundScroll([atTop, backdrop], 20), false);

    // Trying to scroll down past bottom of modal -> blocked so page behind won't scroll
    assert.equal(shouldPreventBackgroundScroll([atBottom, backdrop], 20), true);
    // Still allowed to scroll up inside modal
    assert.equal(shouldPreventBackgroundScroll([atBottom, backdrop], -20), false);

    // Dragging/wheeling directly on backdrop -> always blocked
    assert.equal(shouldPreventBackgroundScroll([backdrop], 30), true);
    assert.equal(shouldPreventBackgroundScroll([backdrop], -30), true);
  });

  it('3. RootLayout and globals.css wire ModalScrollLock and CSS lock selectors across all overlays', () => {
    const layoutSource = fs.readFileSync(
      path.join(process.cwd(), 'src', 'app', 'layout.tsx'),
      'utf8'
    );
    const globalsCss = fs.readFileSync(
      path.join(process.cwd(), 'src', 'styles', 'globals.css'),
      'utf8'
    );

    assert.ok(layoutSource.includes('ModalScrollLock'));
    assert.ok(globalsCss.includes(SCROLL_LOCK_CLASS));
    assert.ok(globalsCss.includes('overscroll-behavior: contain'));
    assert.ok(MODAL_OVERLAY_SELECTOR.includes('.fixed.inset-0'));
  });
});
