import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import {
  checkMaintenanceGuard,
  ensureServiceNotInMaintenance,
  getMaintenanceState,
  rejectIfMaintenanceForApi,
  setMaintenanceMode,
} from '../src/lib/maintenance/maintenance-service';
import { canUserReceiveEvent, realtimeBus } from '../src/lib/realtime/event-bus';
import { getLocalStore } from '../src/lib/store/marketplace-store';

describe('Root Platform Maintenance Mode Security, Isolation & Live Lockout', () => {
  it('1. Toggling maintenance mode persists state, logs audit trail, and emits public system event', async () => {
    const store = getLocalStore();
    const prev = store.getPlatformSettings().emergencyMaintenanceMode;
    const revBefore = realtimeBus.getRevision();

    try {
      const enabledState = await setMaintenanceMode({
        enabled: true,
        adminId: 'admin-1',
        adminEmail: 'superadmin@parkbnb.in',
      });
      assert.equal(enabledState.enabled, true);

      const liveState = await getMaintenanceState();
      assert.equal(liveState.enabled, true);

      const eventsAfterEnable = realtimeBus.getEventsSince(revBefore, null, 'guest');
      const sysEnableEvt = eventsAfterEnable.find(
        (e) => e.domain === 'system' && e.action === 'MAINTENANCE_ENABLED'
      );
      assert.ok(sysEnableEvt, 'Expected MAINTENANCE_ENABLED public system event');
      assert.equal(sysEnableEvt?.patch?.emergencyMaintenanceMode, true);
      assert.equal(canUserReceiveEvent(sysEnableEvt!, null, 'guest'), true);

      const disabledState = await setMaintenanceMode({
        enabled: false,
        adminId: 'admin-1',
        adminEmail: 'superadmin@parkbnb.in',
      });
      assert.equal(disabledState.enabled, false);

      const auditLogs = store.getAuditLogs();
      assert.ok(auditLogs.some((l) => l.action === 'MAINTENANCE_MODE_ENABLED'));
      assert.ok(auditLogs.some((l) => l.action === 'MAINTENANCE_MODE_DISABLED'));
    } finally {
      await setMaintenanceMode({ enabled: prev, adminEmail: 'test-cleanup@parkbnb.in' });
    }
  });

  it('2. Blocks customer, owner/provider, and unauthenticated callers while keeping all staff roles operational', async () => {
    const store = getLocalStore();
    const prev = store.getPlatformSettings().emergencyMaintenanceMode;

    try {
      await setMaintenanceMode({ enabled: true, adminEmail: 'admin@parkbnb.in' });

      for (const role of [null, undefined, 'visitor', 'customer', 'provider'] as const) {
        const guard = await checkMaintenanceGuard(role);
        assert.equal(guard.blocked, true, `Role ${String(role)} must be blocked during maintenance`);
        const actionBlock = await ensureServiceNotInMaintenance(role);
        assert.ok(actionBlock?.error, `Action guard must reject role ${String(role)}`);
        const apiRes = await rejectIfMaintenanceForApi(role);
        assert.ok(apiRes, `API guard must return 503 response for role ${String(role)}`);
        assert.equal(apiRes?.status, 503);
        assert.match(apiRes?.headers.get('cache-control') || '', /no-store/i);
      }

      for (const staffRole of [
        'admin',
        'super_admin',
        'operations_manager',
        'finance_manager',
        'support_agent',
        'verification_manager',
      ] as const) {
        const guard = await checkMaintenanceGuard(staffRole);
        assert.equal(guard.blocked, false, `Staff role ${staffRole} must remain allowed`);
        assert.equal(await ensureServiceNotInMaintenance(staffRole), null);
        assert.equal(await rejectIfMaintenanceForApi(staffRole), null);
      }
    } finally {
      await setMaintenanceMode({ enabled: prev, adminEmail: 'test-cleanup@parkbnb.in' });
    }
  });

  it('3. Permits all roles cleanly when maintenance mode is disabled', async () => {
    const store = getLocalStore();
    const prev = store.getPlatformSettings().emergencyMaintenanceMode;

    try {
      await setMaintenanceMode({ enabled: false, adminEmail: 'admin@parkbnb.in' });

      assert.equal((await checkMaintenanceGuard('customer')).blocked, false);
      assert.equal((await checkMaintenanceGuard('provider')).blocked, false);
      assert.equal((await checkMaintenanceGuard(null)).blocked, false);
      assert.equal(await ensureServiceNotInMaintenance('customer'), null);
      assert.equal(await rejectIfMaintenanceForApi('provider'), null);
    } finally {
      await setMaintenanceMode({ enabled: prev, adminEmail: 'test-cleanup@parkbnb.in' });
    }
  });

  it('4. Root middleware, portal layouts, auth layout, and admin header enforce maintenance controls', () => {
    const middlewareSrc = fs.readFileSync('src/middleware.ts', 'utf8');
    const customerLayoutSrc = fs.readFileSync('src/app/(customer)/account/layout.tsx', 'utf8');
    const hostLayoutSrc = fs.readFileSync('src/app/(provider)/host/layout.tsx', 'utf8');
    const shellSrc = fs.readFileSync('src/components/layout/adaptive-marketplace-shell.tsx', 'utf8');
    const authLayoutSrc = fs.readFileSync('src/app/(auth)/layout.tsx', 'utf8');
    const adminLayoutSrc = fs.readFileSync('src/app/(admin)/admin/layout.tsx', 'utf8');

    assert.ok(middlewareSrc.includes('isMaintenanceModeActive'));
    assert.ok(middlewareSrc.includes("'/maintenance'"));
    assert.ok(middlewareSrc.includes("'/api/admin/'"));
    assert.ok(middlewareSrc.includes('status: 503'));
    assert.ok(fs.existsSync('src/app/api/admin/maintenance/route.ts'));

    assert.ok(customerLayoutSrc.includes('MaintenanceGuard'));
    assert.ok(customerLayoutSrc.includes('MaintenanceScreen'));
    assert.ok(hostLayoutSrc.includes('MaintenanceGuard'));
    assert.ok(hostLayoutSrc.includes('MaintenanceScreen'));
    assert.ok(shellSrc.includes('MaintenanceGuard'));
    assert.ok(shellSrc.includes('MaintenanceScreen'));
    assert.ok(authLayoutSrc.includes('MaintenanceGuard'));
    assert.ok(authLayoutSrc.includes('MaintenanceScreen'));
    assert.ok(adminLayoutSrc.includes('AdminMaintenanceToggle'));
  });

  it('5. Middleware skips RSC rewrite and MaintenanceGuard locks in-place without blank white screen race', () => {
    const middlewareSrc = fs.readFileSync('src/middleware.ts', 'utf8');
    const guardSrc = fs.readFileSync('src/components/maintenance/maintenance-guard.tsx', 'utf8');
    const syncSrc = fs.readFileSync('src/lib/realtime/use-portal-sync.ts', 'utf8');
    const streamSrc = fs.readFileSync('src/app/api/realtime/stream/route.ts', 'utf8');

    assert.ok(middlewareSrc.includes('isRscRequest'));
    assert.ok(middlewareSrc.includes('if (!isRscRequest)'));
    assert.ok(!guardSrc.includes("from 'next/navigation'"));
    assert.ok(syncSrc.includes('evt.patch?.emergencyMaintenanceMode === true'));
    assert.ok(streamSrc.includes('maintCheckInterval'));
  });
});
