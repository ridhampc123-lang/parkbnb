import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  savePendingQuickBookIntent,
  consumePendingQuickBookIntent,
  savePendingSpaceBookingIntent,
  consumePendingSpaceBookingIntent,
} from '../src/lib/ui/pending-booking-intent';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

describe('Pending booking intent persistence & guest checkout resume', () => {
  const originalWindow = globalThis.window;
  const originalDateNow = Date.now;

  beforeEach(() => {
    const sessionStorage = createMemoryStorage();
    (globalThis as unknown as { window: { sessionStorage: Storage } }).window = {
      sessionStorage,
    };
  });

  afterEach(() => {
    Date.now = originalDateNow;
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  it('round-trips Quick Book intent and consumes it once', () => {
    savePendingQuickBookIntent({
      spaceId: 'space-qb-1',
      durationMinutes: 90,
      vehiclePlate: 'GJ01AB1234',
      vehicleType: 'car',
      idempotencyKey: 'qb-idem-1',
    });

    const first = consumePendingQuickBookIntent();
    assert.ok(first, 'expected saved Quick Book intent to be restored');
    assert.equal(first.spaceId, 'space-qb-1');
    assert.equal(first.durationMinutes, 90);
    assert.equal(first.vehiclePlate, 'GJ01AB1234');
    assert.equal(first.vehicleType, 'car');
    assert.equal(first.idempotencyKey, 'qb-idem-1');
    assert.ok(typeof first.savedAt === 'number' && first.savedAt > 0);

    const second = consumePendingQuickBookIntent();
    assert.equal(second, null, 'consumed Quick Book intent must not be replayed twice');
  });

  it('expires Quick Book intent after 20 minutes', () => {
    const baseNow = 1_750_000_000_000;
    Date.now = () => baseNow;

    savePendingQuickBookIntent({
      spaceId: 'space-qb-expired',
      durationMinutes: 60,
      vehicleType: 'car',
    });

    Date.now = () => baseNow + 21 * 60 * 1000;
    const restored = consumePendingQuickBookIntent();
    assert.equal(restored, null, 'Quick Book intent older than 20 minutes must expire');
  });

  it('isolates Space Booking intent by spaceId and preserves dates/times until matched', () => {
    savePendingSpaceBookingIntent({
      spaceId: 'space-alpha',
      startDate: '2026-12-11',
      startTime: '10:00',
      endDate: '2026-12-11',
      endTime: '14:00',
      vehicleType: 'suv',
      autoOpenCheckout: true,
    });

    const wrongSpace = consumePendingSpaceBookingIntent('space-beta');
    assert.equal(wrongSpace, null, 'must not restore another listing booking intent');

    const matched = consumePendingSpaceBookingIntent('space-alpha');
    assert.ok(matched, 'must restore intent when returning to matching spaceId');
    assert.equal(matched.startDate, '2026-12-11');
    assert.equal(matched.startTime, '10:00');
    assert.equal(matched.endDate, '2026-12-11');
    assert.equal(matched.endTime, '14:00');
    assert.equal(matched.vehicleType, 'suv');
    assert.equal(matched.autoOpenCheckout, true);

    assert.equal(consumePendingSpaceBookingIntent('space-alpha'), null);
  });

  it('wires inline OTP auto-hold and redirect-preserving auth flows across checkout surfaces', () => {
    const root = path.resolve(process.cwd());

    const quickBook = fs.readFileSync(
      path.join(root, 'src/app/(marketplace)/quick-book/quick-book-client.tsx'),
      'utf8'
    );
    assert.match(quickBook, /handleInlineSendOtp/);
    assert.match(quickBook, /handleInlineVerifyAndReserve/);
    assert.match(quickBook, /lockHoldForCandidate/);
    assert.match(quickBook, /savePendingQuickBookIntent/);
    assert.match(quickBook, /consumePendingQuickBookIntent/);

    const spaceDetail = fs.readFileSync(
      path.join(root, 'src/app/(marketplace)/parking/[slug]/space-detail-client.tsx'),
      'utf8'
    );
    assert.match(spaceDetail, /savePendingSpaceBookingIntent/);
    assert.match(spaceDetail, /consumePendingSpaceBookingIntent/);
    assert.match(spaceDetail, /recoverFromStaleServerAction/);

    const navbar = fs.readFileSync(
      path.join(root, 'src/components/ui/navbar-client.tsx'),
      'utf8'
    );
    assert.match(navbar, /authRedirectQuery/);

    const loginPage = fs.readFileSync(
      path.join(root, 'src/app/(auth)/login/page.tsx'),
      'utf8'
    );
    assert.match(loginPage, /resolvePostLoginUrl/);
    assert.match(loginPage, /\/register\?redirect=/);

    const registerPage = fs.readFileSync(
      path.join(root, 'src/app/(auth)/register/page.tsx'),
      'utf8'
    );
    assert.match(registerPage, /resolvePostRegisterUrl/);
    assert.match(registerPage, /searchParams\.get\('redirect'\)/);
  });
});
