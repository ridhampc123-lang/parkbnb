import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  realtimeBus,
  canUserReceiveEvent,
  type RealtimeDomain,
} from '../src/lib/realtime/event-bus';

test('Admin Decisions & Rules Real-Time Sync Across All Panels', async (t) => {
  await t.test('1. Event bus supports all admin decision/rule domains with strict role isolation', () => {
    const domains: RealtimeDomain[] = [
      'user',
      'payout',
      'legal',
      'guide',
      'location',
      'system',
      'space',
      'booking',
      'cancellation',
      'dispute',
      'verification',
    ];

    for (const domain of domains) {
      const evt = realtimeBus.emit({
        domain,
        action: `TEST_${domain.toUpperCase()}`,
        userId: 'user-123',
        providerId: 'host-456',
      });
      assert.equal(evt.domain, domain);
      assert.equal(canUserReceiveEvent(evt, 'admin-1', 'admin'), true);
      assert.equal(canUserReceiveEvent(evt, 'user-123', 'customer'), true);
      assert.equal(canUserReceiveEvent(evt, 'host-456', 'provider'), true);
      assert.equal(canUserReceiveEvent(evt, 'other-user', 'customer'), false);
    }

    const publicRuleEvt = realtimeBus.emit({
      domain: 'system',
      action: 'PLATFORM_SETTINGS_UPDATED',
      isPublic: true,
      patch: { platformCommissionRate: 0.12 },
    });
    assert.equal(canUserReceiveEvent(publicRuleEvt, null, 'guest'), true);
  });

  await t.test('2. Every admin action file emits realtimeBus events for decisions and rules', () => {
    const checks: Array<{ file: string; expectedActions: string[] }> = [
      {
        file: 'src/server/actions/admin-actions.ts',
        expectedActions: [
          'USER_SUSPENDED',
          'USER_ROLE_UPDATED',
          'HOST_KYC_UPDATED',
          'HOST_COMMISSION_OVERRIDDEN',
          'HOST_PAYOUT_DISBURSED',
          'ADMIN_COMMISSION_SETTLED',
          'space_approved',
          'space_activated',
          'space_pricing_updated',
          'ADMIN_FORCE_COMPLETED',
          'ADMIN_CANCELLED_BOOKING',
          'PLATFORM_SETTINGS_UPDATED',
          'ADMIN_PROFILE_UPDATED',
          'LISTING_TITLE_OPTIONS_UPDATED',
          'OWNER_SUSPENDED',
          'OWNER_REACTIVATED',
        ],
      },
      {
        file: 'src/server/actions/cancellation-actions.ts',
        expectedActions: [
          'rejected',
          'approved_and_refunded',
          'refund_retried',
          'refund_reconciled',
          'owner_restriction_updated',
          'policy_version_created',
        ],
      },
      {
        file: 'src/server/actions/overstay-actions.ts',
        expectedActions: ['OVERSTAY_RESOLVED'],
      },
      {
        file: 'src/server/actions/legal-actions.ts',
        expectedActions: [
          'LEGAL_BUSINESS_SETTINGS_UPDATED',
          'LEGAL_DOCUMENT_DRAFT_CREATED',
          'LEGAL_DOCUMENT_PUBLISHED',
          'DELETION_REQUEST_REVIEWED',
          'DELETION_REQUEST_EXECUTED',
        ],
      },
      {
        file: 'src/server/actions/guide-actions.ts',
        expectedActions: ['GUIDE_CREATED', 'GUIDE_TOGGLED', 'GUIDE_DELETED'],
      },
      {
        file: 'src/server/actions/location-actions.ts',
        expectedActions: [
          'STATE_CREATED',
          'STATE_UPDATED',
          'CITY_CREATED',
          'CITY_UPDATED',
          'CITY_DELETED',
          'LOCALITY_CREATED',
        ],
      },
    ];

    for (const { file, expectedActions } of checks) {
      const content = fs.readFileSync(path.join(process.cwd(), file), 'utf8');
      assert.ok(content.includes('realtimeBus.emit'), `${file} must call realtimeBus.emit`);
      for (const action of expectedActions) {
        assert.ok(
          content.includes(action),
          `${file} must emit realtime action "${action}"`
        );
      }
    }
  });

  await t.test('3. Portal realtime hook subscribes to admin, customer, provider, and public updates', () => {
    const hookSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/lib/realtime/use-portal-sync.ts'),
      'utf8'
    );
    assert.ok(hookSrc.includes("table: 'platform_settings'"));
    assert.ok(hookSrc.includes('PLATFORM_SETTINGS_UPDATED'));
    assert.ok(hookSrc.includes("table: 'profiles'"));
    assert.ok(hookSrc.includes("table: 'provider_profiles'"));
    assert.ok(hookSrc.includes("table: 'legal_documents'"));
    assert.ok(hookSrc.includes("table: 'how_it_works_guides'"));
    assert.ok(hookSrc.includes('evt.isPublic'));
  });

  await t.test('4. Client panels sync local state on prop refresh and realtime events', () => {
    const settingsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/(admin)/admin/settings/settings-client.tsx'),
      'utf8'
    );
    assert.ok(settingsSrc.includes('setSettings(initialSettings)'));
    assert.ok(settingsSrc.includes('patch.platformCommissionRate'));

    const legalSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/(admin)/admin/legal/legal-admin-client.tsx'),
      'utf8'
    );
    assert.ok(legalSrc.includes('subscribePortalRealtimeEvents'));
    assert.ok(legalSrc.includes('setDocuments(initialDocuments)'));

    const locationsSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/(admin)/admin/locations/locations-client.tsx'),
      'utf8'
    );
    assert.ok(locationsSrc.includes('setCities(initialCities)'));

    const hostSpaceSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/app/(provider)/host/spaces/[id]/space-detail-client.tsx'),
      'utf8'
    );
    assert.ok(hostSpaceSrc.includes('setIsActive(space.is_active)'));
  });
});
