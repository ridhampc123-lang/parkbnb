import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getPortalHomePath,
  getProfileDisplayName,
  getProfilePagePath,
  hasVerifiedSession,
  isStaffRole,
} from '../src/lib/auth/rbac';

const ROOT = path.resolve(process.cwd());
const readSrc = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('Session Gating, Navbar Role Routing & Profile Crash Prevention', () => {
  test('1. hasVerifiedSession rejects unauthenticated, orphaned, and suspended sessions', () => {
    assert.equal(hasVerifiedSession(null), false);
    assert.equal(hasVerifiedSession(undefined), false);
    assert.equal(
      hasVerifiedSession({ isAuthenticated: false, user: null, profile: null }),
      false
    );
    assert.equal(
      hasVerifiedSession({
        isAuthenticated: true,
        user: { id: 'usr-1' },
        profile: null,
      }),
      false,
      'Must never consider an orphaned session without profile verified'
    );
    assert.equal(
      hasVerifiedSession({
        isAuthenticated: true,
        user: null,
        profile: { id: 'usr-1', status: 'active' },
      }),
      false
    );
    assert.equal(
      hasVerifiedSession({
        isAuthenticated: true,
        user: { id: 'usr-1' },
        profile: { id: 'usr-1', status: 'suspended' },
      }),
      false
    );
    assert.equal(
      hasVerifiedSession({
        isAuthenticated: true,
        user: { id: 'usr-1' },
        profile: { id: 'usr-1', status: 'active' },
      }),
      true
    );
  });

  test('2. Role portal and profile destinations map cleanly across customer, provider, and all staff roles', () => {
    assert.equal(getPortalHomePath('customer'), '/account');
    assert.equal(getProfilePagePath('customer'), '/account/profile');

    assert.equal(getPortalHomePath('provider'), '/host');
    assert.equal(getProfilePagePath('provider'), '/host/settings');

    for (const staffRole of [
      'admin',
      'super_admin',
      'operations_manager',
      'finance_manager',
      'support_agent',
      'verification_manager',
    ]) {
      assert.equal(isStaffRole(staffRole), true, `${staffRole} must be treated as staff`);
      assert.equal(getPortalHomePath(staffRole), '/admin');
      assert.equal(getProfilePagePath(staffRole), '/admin');
    }
  });

  test('3. getProfileDisplayName avoids raw "ParkBnB" label for default administrator profile', () => {
    assert.equal(
      getProfileDisplayName('ParkBnB Administrator', 'admin@parkbnb.in', 'super_admin'),
      'Administrator'
    );
    assert.equal(
      getProfileDisplayName('Aarav Patel', 'aarav@example.com', 'customer'),
      'Aarav'
    );
    assert.equal(getProfileDisplayName('', 'driver@parkbnb.in', 'customer'), 'driver');
    assert.equal(getProfileDisplayName('', null, 'customer'), 'My Account');
  });

  test('4. NavbarClient and CustomerBottomNav strictly hide profile & logout controls for unauthenticated visitors', () => {
    const navbarClient = readSrc('src/components/ui/navbar-client.tsx');
    assert.ok(navbarClient.includes('Boolean(session.isAuthenticated && session.profile)'));
    assert.ok(navbarClient.includes('getProfilePagePath(session.role)'));
    assert.ok(navbarClient.includes('isStaffRole(session.role)'));

    const navbarServer = readSrc('src/components/ui/navbar.tsx');
    assert.ok(navbarServer.includes('hasVerifiedSession(session)'));

    const bottomNav = readSrc('src/components/layout/customer-bottom-nav.tsx');
    assert.ok(bottomNav.includes("label: 'Sign In'"));
    assert.ok(bottomNav.includes("label: 'Register'"));
    assert.ok(bottomNav.includes('isStaffRole(userRole)'));
  });

  test('5. Session resolver, shell, and all portal/profile routes reject missing profiles and route roles safely', () => {
    const sessionSrc = readSrc('src/lib/auth/session.ts');
    assert.ok(sessionSrc.includes("if (!profile || profile.status === 'suspended')"));

    const profilePage = readSrc('src/app/(customer)/account/profile/page.tsx');
    assert.equal(profilePage.includes('profile!'), false, 'Non-null assertion on profile must be removed');
    assert.ok(profilePage.includes('if (!profile || profile.status === \'suspended\')'));
    assert.ok(profilePage.includes('isStaffRole(profile.role)'));

    const accountLayout = readSrc('src/app/(customer)/account/layout.tsx');
    assert.ok(accountLayout.includes('hasVerifiedSession(session)'));
    assert.ok(accountLayout.includes("if (isStaffRole(session.role))"));

    const accountPage = readSrc('src/app/(customer)/account/page.tsx');
    assert.ok(accountPage.includes('hasVerifiedSession(session)'));
    assert.ok(accountPage.includes("if (isStaffRole(session.role))"));

    const hostLayout = readSrc('src/app/(provider)/host/layout.tsx');
    assert.ok(hostLayout.includes('hasVerifiedSession(session)'));
    assert.ok(hostLayout.includes("if (isStaffRole(session.role))"));

    const hostSettingsPage = readSrc('src/app/(provider)/host/settings/page.tsx');
    assert.ok(hostSettingsPage.includes('hasVerifiedSession(session)'));

    const adminLayout = readSrc('src/app/(admin)/admin/layout.tsx');
    assert.ok(adminLayout.includes('hasVerifiedSession(session)'));

    const shell = readSrc('src/components/layout/adaptive-marketplace-shell.tsx');
    assert.ok(shell.includes('hasVerifiedSession(session)'));
  });
});
