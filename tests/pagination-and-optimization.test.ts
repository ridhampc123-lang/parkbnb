import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { paginateItems } from '../src/components/ui/pagination-controls';

describe('Pagination Engine, Query Optimizations & Leak Prevention', () => {
  it('paginateItems slices accurately across pages, boundary clamping, and empty inputs', () => {
    const empty = paginateItems([], 3, 15);
    assert.deepEqual(empty, {
      items: [],
      page: 1,
      pageSize: 15,
      totalItems: 0,
      totalPages: 1,
      startIndex: 0,
      endIndex: 0,
    });

    const data = Array.from({ length: 35 }, (_, i) => `item-${i + 1}`);
    const page1 = paginateItems(data, 1, 15);
    assert.equal(page1.items.length, 15);
    assert.equal(page1.items[0], 'item-1');
    assert.equal(page1.items[14], 'item-15');
    assert.equal(page1.totalPages, 3);
    assert.equal(page1.startIndex, 0);
    assert.equal(page1.endIndex, 15);

    const page3 = paginateItems(data, 3, 15);
    assert.equal(page3.items.length, 5);
    assert.equal(page3.items[0], 'item-31');
    assert.equal(page3.items[4], 'item-35');
    assert.equal(page3.page, 3);

    // Out-of-bounds page clamps cleanly to last valid page
    const clamped = paginateItems(data, 99, 15);
    assert.equal(clamped.page, 3);
    assert.equal(clamped.items.length, 5);
  });

  it('eliminates N+1 and duplicate full-table scans on Admin and Host server pages', () => {
    const root = path.resolve(process.cwd());

    const adminUsersPage = fs.readFileSync(
      path.join(root, 'src/app/(admin)/admin/users/page.tsx'),
      'utf8'
    );
    assert.match(adminUsersPage, /getAllVehicles/);
    assert.doesNotMatch(adminUsersPage, /activeProfiles\.map\(async/);

    const adminBookingsPage = fs.readFileSync(
      path.join(root, 'src/app/(admin)/admin/bookings/page.tsx'),
      'utf8'
    );
    assert.match(adminBookingsPage, /getAllProviderProfiles/);
    assert.doesNotMatch(adminBookingsPage, /getAllHosts/);

    const adminPaymentsPage = fs.readFileSync(
      path.join(root, 'src/app/(admin)/admin/payments/page.tsx'),
      'utf8'
    );
    assert.match(adminPaymentsPage, /getAllProviderProfiles/);
    assert.doesNotMatch(adminPaymentsPage, /getAllHosts/);

    const hostDetailPage = fs.readFileSync(
      path.join(root, 'src/app/(admin)/admin/hosts/[id]/page.tsx'),
      'utf8'
    );
    assert.match(hostDetailPage, /getBookingsByProvider/);
    assert.doesNotMatch(hostDetailPage, /getAllBookings/);

    const userDetailPage = fs.readFileSync(
      path.join(root, 'src/app/(admin)/admin/users/[id]/page.tsx'),
      'utf8'
    );
    assert.match(userDetailPage, /getBookingsByCustomer/);
    assert.doesNotMatch(userDetailPage, /getAllBookings/);

    const listingDetailPage = fs.readFileSync(
      path.join(root, 'src/app/(admin)/admin/listings/[id]/page.tsx'),
      'utf8'
    );
    assert.match(listingDetailPage, /getBookingsBySpace/);
    assert.doesNotMatch(listingDetailPage, /getAllBookings/);

    const auditPage = fs.readFileSync(
      path.join(root, 'src/app/(admin)/admin/audit-logs/page.tsx'),
      'utf8'
    );
    assert.match(auditPage, /getServerSession/);
    assert.match(auditPage, /repository\.getAuditLogs/);

    const hostBookingsPage = fs.readFileSync(
      path.join(root, 'src/app/(provider)/host/bookings/page.tsx'),
      'utf8'
    );
    assert.match(hostBookingsPage, /overstayRepo\.getExtensionsForBookingIds/);
  });

  it('wires PaginationControls across Admin, Host, Customer, and Notification views and fixes push/poll leaks', () => {
    const root = path.resolve(process.cwd());
    const paginatedFiles = [
      'src/app/(admin)/admin/bookings/bookings-client.tsx',
      'src/app/(admin)/admin/users/customer-management-client.tsx',
      'src/app/(admin)/admin/hosts/host-management-client.tsx',
      'src/app/(admin)/admin/listings/listings-client.tsx',
      'src/app/(admin)/admin/payments/payments-client.tsx',
      'src/app/(admin)/admin/audit-logs/audit-logs-client.tsx',
      'src/app/(admin)/admin/disputes/disputes-client.tsx',
      'src/app/(admin)/admin/cancellations/cancellations-client.tsx',
      'src/app/(provider)/host/bookings/host-bookings-client.tsx',
      'src/app/(provider)/host/spaces/host-spaces-client.tsx',
      'src/app/(provider)/host/earnings/earnings-client.tsx',
      'src/app/(provider)/host/reviews/reviews-client.tsx',
      'src/app/(customer)/account/bookings/bookings-client.tsx',
      'src/app/(customer)/account/payments/payments-client.tsx',
      'src/app/(customer)/account/notifications/notifications-client.tsx',
      'src/components/notifications/notification-center.tsx',
    ];

    for (const rel of paginatedFiles) {
      const code = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.match(code, /PaginationControls/, `Missing PaginationControls in ${rel}`);
      assert.match(code, /paginateItems/, `Missing paginateItems in ${rel}`);
    }

    const portalSync = fs.readFileSync(path.join(root, 'src/lib/realtime/use-portal-sync.ts'), 'utf8');
    assert.match(portalSync, /EventSource\.OPEN/);
    assert.match(portalSync, /syncInFlightRef/);

    const bell = fs.readFileSync(path.join(root, 'src/components/notifications/notification-bell.tsx'), 'utf8');
    assert.match(bell, /let cancelled = false/);
    assert.match(bell, /clearTimeout\(toastTimer\)/);
  });
});
