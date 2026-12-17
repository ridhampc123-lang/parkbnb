import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getLoginPortalContext,
  getPortalHomePath,
  getRoleMismatchMessage,
  isBookingPath,
  isCustomerRole,
  isProviderRole,
  isRedirectAllowedForRole,
} from '../src/lib/auth/rbac';
import {
  clearPendingBookingIntents,
  consumePendingQuickBookIntent,
  consumePendingSpaceBookingIntent,
  savePendingQuickBookIntent,
  savePendingSpaceBookingIntent,
} from '../src/lib/ui/pending-booking-intent';

const ROOT = path.resolve(process.cwd());
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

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

describe('Strict Role-Portal Isolation & Owner Booking Guard', () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    const sessionStorage = createMemoryStorage();
    (globalThis as unknown as { window: { sessionStorage: Storage } }).window = {
      sessionStorage,
    };
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window;
    } else {
      globalThis.window = originalWindow;
    }
  });

  it('1. Identifies customer, provider, booking paths, and login portal contexts accurately', () => {
    assert.equal(isCustomerRole('customer'), true);
    assert.equal(isCustomerRole('provider'), false);
    assert.equal(isProviderRole('provider'), true);
    assert.equal(isProviderRole('customer'), false);

    assert.equal(isBookingPath('/parking/spc-001'), true);
    assert.equal(isBookingPath('/quick-book?city=Ahmedabad'), true);
    assert.equal(isBookingPath('/host/spaces'), false);
    assert.equal(isBookingPath('/account/bookings'), false);

    assert.equal(getLoginPortalContext('/parking/spc-001?start_date=2026-12-16'), 'customer_booking');
    assert.equal(getLoginPortalContext('/quick-book'), 'customer_booking');
    assert.equal(getLoginPortalContext('/search?city=Ahmedabad'), 'customer_booking');
    assert.equal(getLoginPortalContext('/account/bookings'), 'customer_portal');
    assert.equal(getLoginPortalContext('/host/spaces'), 'host_portal');
    assert.equal(getLoginPortalContext('/admin/bookings'), 'admin_portal');
    assert.equal(getLoginPortalContext(null), 'general');
    assert.equal(getLoginPortalContext('https://evil.com/parking/1'), 'general');
  });

  it('2. isRedirectAllowedForRole strictly blocks cross-role redirects across all panels', () => {
    // Parking Owner (provider) must NEVER be redirected to driver booking or customer/admin panels
    assert.equal(isRedirectAllowedForRole('/host', 'provider'), true);
    assert.equal(isRedirectAllowedForRole('/host/spaces/new', 'provider'), true);
    assert.equal(isRedirectAllowedForRole('/parking/spc-001', 'provider'), false);
    assert.equal(isRedirectAllowedForRole('/quick-book', 'provider'), false);
    assert.equal(isRedirectAllowedForRole('/search', 'provider'), false);
    assert.equal(isRedirectAllowedForRole('/account', 'provider'), false);
    assert.equal(isRedirectAllowedForRole('/account/bookings', 'provider'), false);
    assert.equal(isRedirectAllowedForRole('/admin', 'provider'), false);
    assert.equal(isRedirectAllowedForRole('/', 'provider'), false);

    // Driver (customer) must NEVER be redirected to host or admin panels
    assert.equal(isRedirectAllowedForRole('/account', 'customer'), true);
    assert.equal(isRedirectAllowedForRole('/account/bookings', 'customer'), true);
    assert.equal(isRedirectAllowedForRole('/parking/spc-001', 'customer'), true);
    assert.equal(isRedirectAllowedForRole('/quick-book', 'customer'), true);
    assert.equal(isRedirectAllowedForRole('/host', 'customer'), false);
    assert.equal(isRedirectAllowedForRole('/host/spaces', 'customer'), false);
    assert.equal(isRedirectAllowedForRole('/admin', 'customer'), false);

    // Staff / Admin must ONLY be redirected to /admin/*
    assert.equal(isRedirectAllowedForRole('/admin', 'super_admin'), true);
    assert.equal(isRedirectAllowedForRole('/admin/hosts', 'admin'), true);
    assert.equal(isRedirectAllowedForRole('/parking/spc-001', 'admin'), false);
    assert.equal(isRedirectAllowedForRole('/quick-book', 'super_admin'), false);
    assert.equal(isRedirectAllowedForRole('/account', 'admin'), false);
    assert.equal(isRedirectAllowedForRole('/host', 'admin'), false);

    // Open-redirect protection
    assert.equal(isRedirectAllowedForRole('//evil.com', 'customer'), false);
    assert.equal(isRedirectAllowedForRole('https://evil.com', 'provider'), false);
    assert.equal(isRedirectAllowedForRole('/\\evil.com', 'customer'), false);
  });

  it('3. getRoleMismatchMessage returns actionable warnings for owner-trying-to-book and all cross-role attempts', () => {
    const ownerBookingMismatch = getRoleMismatchMessage('provider', 'customer_booking');
    assert.ok(ownerBookingMismatch, 'Provider trying to login from booking flow must be rejected');
    assert.equal(ownerBookingMismatch.code, 'ROLE_MISMATCH_PROVIDER');
    assert.equal(ownerBookingMismatch.expectedPortalPath, '/host');
    assert.match(ownerBookingMismatch.message, /Parking Owner/i);

    const ownerAccountMismatch = getRoleMismatchMessage('provider', 'customer_portal');
    assert.ok(ownerAccountMismatch);
    assert.equal(ownerAccountMismatch.code, 'ROLE_MISMATCH_PROVIDER');
    assert.equal(ownerAccountMismatch.expectedPortalPath, '/host');

    const staffBookingMismatch = getRoleMismatchMessage('admin', 'customer_booking');
    assert.ok(staffBookingMismatch);
    assert.equal(staffBookingMismatch.code, 'ROLE_MISMATCH_STAFF');
    assert.equal(staffBookingMismatch.expectedPortalPath, '/admin');

    const driverHostMismatch = getRoleMismatchMessage('customer', 'host_portal');
    assert.ok(driverHostMismatch);
    assert.equal(driverHostMismatch.code, 'ROLE_MISMATCH_CUSTOMER');
    assert.equal(driverHostMismatch.expectedPortalPath, '/account');

    // Matching roles must pass cleanly
    assert.equal(getRoleMismatchMessage('customer', 'customer_booking'), null);
    assert.equal(getRoleMismatchMessage('customer', 'customer_portal'), null);
    assert.equal(getRoleMismatchMessage('provider', 'host_portal'), null);
    assert.equal(getRoleMismatchMessage('admin', 'admin_portal'), null);
    assert.equal(getRoleMismatchMessage('provider', 'general'), null);
    assert.equal(getRoleMismatchMessage('customer', 'general'), null);
    assert.equal(getPortalHomePath('provider'), '/host');
    assert.equal(getPortalHomePath('customer'), '/account');
  });

  it('4. clearPendingBookingIntents clears saved Quick Book and Space Booking intents', () => {
    savePendingQuickBookIntent({
      spaceId: 'space-1',
      durationMinutes: 60,
      vehiclePlate: 'GJ01AA1111',
    });
    savePendingSpaceBookingIntent({
      spaceId: 'space-2',
      startDate: '2026-12-16',
      startTime: '10:00',
      endDate: '2026-12-16',
      endTime: '12:00',
      autoOpenCheckout: true,
    });

    clearPendingBookingIntents();

    assert.equal(consumePendingQuickBookIntent(), null);
    assert.equal(consumePendingSpaceBookingIntent('space-2'), null);
  });

  it('5. Server actions and API routes enforce customer-only booking and role-isolated login', () => {
    const authActions = readSrc('src/server/actions/auth-actions.ts');
    assert.ok(authActions.includes('getRoleMismatchMessage'));
    assert.ok(authActions.includes('clearRejectedAuthSession'));
    assert.ok(authActions.includes("session.role !== 'customer'"));

    const otpActions = readSrc('src/server/actions/otp-actions.ts');
    assert.ok(otpActions.includes('getRoleMismatchMessage'));
    assert.ok(otpActions.includes('canBook: isCustomer'));
    assert.ok(otpActions.includes("session.role !== 'customer'"));

    const bookingActions = readSrc('src/server/actions/booking-actions.ts');
    assert.ok(bookingActions.includes("if (session.role !== 'customer')"));
    assert.ok(bookingActions.includes('CUSTOMER_ROLE_REQUIRED'));

    const qbActions = readSrc('src/server/actions/quick-book-actions.ts');
    assert.ok(qbActions.includes("if (session.role !== 'customer')"));
    assert.ok(qbActions.includes('CUSTOMER_ROLE_REQUIRED'));

    const qbApi = readSrc('src/app/api/quick-book/holds/route.ts');
    assert.ok(qbApi.includes("if (session.role !== 'customer')"));
    assert.ok(qbApi.includes('status: 403'));

    const cancelActions = readSrc('src/server/actions/cancellation-actions.ts');
    assert.ok(cancelActions.includes("if (session.role !== 'customer')"));
    assert.ok(cancelActions.includes('PROVIDER_ROLE_REQUIRED'));

    const spaceActions = readSrc('src/server/actions/space-actions.ts');
    assert.ok(spaceActions.includes("if (session.role !== 'provider')"));

    const hostActions = readSrc('src/server/actions/host-actions.ts');
    assert.ok(hostActions.includes("if (session.role !== 'provider')"));
  });

  it('6. UI login, register, checkout modals, and portals enforce role isolation and warnings', () => {
    const loginPage = readSrc('src/app/(auth)/login/page.tsx');
    assert.ok(loginPage.includes('getLoginPortalContext'));
    assert.ok(loginPage.includes('isRedirectAllowedForRole'));
    assert.ok(loginPage.includes('clearPendingBookingIntents'));
    assert.ok(loginPage.includes("ROLE_MISMATCH"));

    const registerPage = readSrc('src/app/(auth)/register/page.tsx');
    assert.ok(registerPage.includes('isRedirectAllowedForRole'));
    assert.ok(registerPage.includes('clearPendingBookingIntents'));

    const spaceDetail = readSrc('src/app/(marketplace)/parking/[slug]/space-detail-client.tsx');
    assert.ok(spaceDetail.includes("portalContext', 'customer_booking'"));
    assert.ok(spaceDetail.includes("portalContext: 'customer_booking'"));
    assert.ok(spaceDetail.includes('isNonCustomerSignedIn'));
    assert.ok(spaceDetail.includes('roleMismatchWarning'));

    const quickBook = readSrc('src/app/(marketplace)/quick-book/quick-book-client.tsx');
    assert.ok(quickBook.includes("portalContext', 'customer_booking'"));
    assert.ok(quickBook.includes("portalContext: 'customer_booking'"));
    assert.ok(quickBook.includes('isNonCustomerSignedIn'));
    assert.ok(quickBook.includes('drawerRoleWarning'));

    const hostLayout = readSrc('src/app/(provider)/host/layout.tsx');
    assert.equal(hostLayout.includes('Driver View'), false);
    assert.ok(hostLayout.includes("session.role !== 'provider'"));

    const hostNavbar = readSrc('src/components/layout/host-navbar.tsx');
    assert.equal(hostNavbar.includes('Driver Search'), false);

    const accountLayout = readSrc('src/app/(customer)/account/layout.tsx');
    assert.ok(accountLayout.includes("session.role !== 'customer'"));
  });
});
