import { UserRole } from '@/types/database';
import { UserSession } from './session';

export type { UserRole };

export type PermissionCode =
  // Customer permissions
  | 'customer:manage_self'
  | 'customer:create_booking'
  | 'customer:cancel_own_booking'
  // Provider / Owner permissions
  | 'provider:manage_spaces'
  | 'provider:view_gate_manifest'
  | 'provider:request_payout'
  // Support Agent permissions
  | 'support:view_tickets'
  | 'support:reply_tickets'
  | 'support:lookup_customer'
  // Verification Manager permissions
  | 'verification:audit_hosts'
  | 'verification:approve_spaces'
  | 'verification:reject_spaces'
  // Operations Manager permissions
  | 'operations:manage_spaces'
  | 'operations:arbitrate_disputes'
  | 'operations:suspend_accounts'
  // Finance Manager permissions
  | 'finance:manage_ledger'
  | 'finance:disburse_payouts'
  | 'finance:view_analytics'
  | 'finance:manage_global_commission'
  | 'finance:manage_owner_commission'
  | 'finance:manage_route_accounts'
  | 'finance:reconcile'
  // Admin permissions
  | 'admin:full_access'
  | 'admin:view_dashboard'
  // Super Admin permissions
  | 'super_admin:all'
  | 'super_admin:manage_roles'
  | 'super_admin:view_security_audit';

export const ROLE_PERMISSIONS: Record<UserRole, PermissionCode[]> = {
  visitor: [],
  customer: [
    'customer:manage_self',
    'customer:create_booking',
    'customer:cancel_own_booking',
  ],
  provider: [
    'provider:manage_spaces',
    'provider:view_gate_manifest',
    'provider:request_payout',
  ],
  support_agent: [
    'support:view_tickets',
    'support:reply_tickets',
    'support:lookup_customer',
  ],
  verification_manager: [
    'verification:audit_hosts',
    'verification:approve_spaces',
    'verification:reject_spaces',
    'operations:manage_spaces',
  ],
  operations_manager: [
    'operations:manage_spaces',
    'operations:arbitrate_disputes',
    'operations:suspend_accounts',
    'support:view_tickets',
    'support:reply_tickets',
    'verification:approve_spaces',
  ],
  finance_manager: [
    'finance:manage_ledger',
    'finance:disburse_payouts',
    'finance:view_analytics',
    'finance:manage_owner_commission',
    'finance:manage_route_accounts',
    'finance:reconcile',
  ],
  admin: [
    'admin:full_access',
    'admin:view_dashboard',
    'support:view_tickets',
    'support:reply_tickets',
    'support:lookup_customer',
    'verification:audit_hosts',
    'verification:approve_spaces',
    'verification:reject_spaces',
    'operations:manage_spaces',
    'operations:arbitrate_disputes',
    'operations:suspend_accounts',
    'finance:manage_ledger',
    'finance:disburse_payouts',
    'finance:view_analytics',
    'finance:manage_owner_commission',
    'finance:manage_route_accounts',
    'finance:reconcile',
  ],
  super_admin: [
    'super_admin:all',
    'super_admin:manage_roles',
    'super_admin:view_security_audit',
    'admin:full_access',
    'admin:view_dashboard',
    'support:view_tickets',
    'support:reply_tickets',
    'support:lookup_customer',
    'verification:audit_hosts',
    'verification:approve_spaces',
    'verification:reject_spaces',
    'operations:manage_spaces',
    'operations:arbitrate_disputes',
    'operations:suspend_accounts',
    'finance:manage_ledger',
    'finance:disburse_payouts',
    'finance:view_analytics',
    'finance:manage_global_commission',
    'finance:manage_owner_commission',
    'finance:manage_route_accounts',
    'finance:reconcile',
  ],
};

/**
 * Validates if the authenticated session has the specific permission code.
 * Super Admin implicitly has all permissions.
 */
export function hasPermission(session: UserSession | null, permission: PermissionCode): boolean {
  if (!session || !session.isAuthenticated || !session.role) {
    return false;
  }

  if (session.role === 'super_admin') {
    return true;
  }

  // Strictly restrict global commission & super-admin governance to super_admin only
  if (
    permission === 'finance:manage_global_commission' ||
    permission === 'super_admin:all' ||
    permission === 'super_admin:manage_roles' ||
    permission === 'super_admin:view_security_audit'
  ) {
    return false;
  }

  const rolePermissions = ROLE_PERMISSIONS[session.role] || [];
  return rolePermissions.includes(permission) || rolePermissions.includes('admin:full_access');
}

/**
 * Checks whether user has any administrative or staff privilege.
 */
export function isStaffRole(role?: UserRole | string | null): boolean {
  if (!role) return false;
  return [
    'admin',
    'super_admin',
    'support_agent',
    'operations_manager',
    'finance_manager',
    'verification_manager',
  ].includes(role);
}

/**
 * Verifies that a session has both an authenticated user identity and an active database profile.
 * Prevents orphaned cookies or missing profiles from exposing profile/logout controls.
 */
export function hasVerifiedSession(
  session?: {
    isAuthenticated?: boolean;
    user?: { id?: string | null } | null;
    profile?: { id?: string | null; status?: string | null } | null;
  } | null
): boolean {
  return Boolean(
    session?.isAuthenticated &&
      session?.user?.id &&
      session?.profile?.id &&
      session.profile.status !== 'suspended'
  );
}

/**
 * Resolves the authoritative portal home route for an authenticated user's role.
 */
export function getPortalHomePath(role?: string | null): '/admin' | '/host' | '/account' {
  if (isStaffRole(role)) {
    return '/admin';
  }
  if (role === 'provider') {
    return '/host';
  }
  return '/account';
}

export type LoginPortalContext =
  | 'customer_booking'
  | 'customer_portal'
  | 'host_portal'
  | 'admin_portal'
  | 'general';

export interface RoleMismatchInfo {
  code: string;
  title: string;
  message: string;
  actualRole: string;
  expectedPortalPath: '/admin' | '/host' | '/account';
  expectedPortalLabel: string;
}

export function isCustomerRole(role?: string | null): boolean {
  return role === 'customer';
}

export function isProviderRole(role?: string | null): boolean {
  return role === 'provider';
}

function normalizeInternalPathname(target?: string | null): string | null {
  if (!target || typeof target !== 'string') return null;
  const trimmed = target.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null;
  }
  return trimmed.split('?')[0].split('#')[0] || '/';
}

export function isBookingPath(pathname?: string | null): boolean {
  const clean = normalizeInternalPathname(pathname);
  if (!clean) return false;
  return (
    clean === '/parking' ||
    clean.startsWith('/parking/') ||
    clean === '/quick-book' ||
    clean.startsWith('/quick-book/')
  );
}

/**
 * Determines which portal / workflow a login redirect target belongs to.
 */
export function getLoginPortalContext(redirectTarget?: string | null): LoginPortalContext {
  const clean = normalizeInternalPathname(redirectTarget);
  if (!clean) return 'general';

  if (isBookingPath(clean) || clean === '/search' || clean.startsWith('/search/')) {
    return 'customer_booking';
  }
  if (clean === '/account' || clean.startsWith('/account/')) {
    return 'customer_portal';
  }
  if (clean === '/host' || clean.startsWith('/host/')) {
    return 'host_portal';
  }
  if ((clean === '/admin' || clean.startsWith('/admin/')) && !clean.startsWith('/admin/login')) {
    return 'admin_portal';
  }
  return 'general';
}

/**
 * Checks whether a post-login / post-register redirect URL is strictly permitted for the given user role.
 * Ensures users can NEVER be redirected into another role's portal or booking panel.
 */
export function isRedirectAllowedForRole(target?: string | null, role?: string | null): boolean {
  const clean = normalizeInternalPathname(target);
  if (!clean || !role) return false;

  if (isStaffRole(role)) {
    return (clean === '/admin' || clean.startsWith('/admin/')) && !clean.startsWith('/admin/login');
  }

  if (role === 'provider') {
    if (
      clean === '/' ||
      clean === '/account' ||
      clean.startsWith('/account/') ||
      clean === '/admin' ||
      clean.startsWith('/admin/') ||
      clean === '/parking' ||
      clean.startsWith('/parking/') ||
      clean === '/quick-book' ||
      clean.startsWith('/quick-book/') ||
      clean === '/search' ||
      clean.startsWith('/search/')
    ) {
      return false;
    }
    return true;
  }

  if (role === 'customer') {
    if (
      clean === '/host' ||
      clean.startsWith('/host/') ||
      clean === '/admin' ||
      clean.startsWith('/admin/')
    ) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Returns a structured warning when an authenticated/logging-in account's registered role
 * does not match the panel or booking flow the user tried to open.
 */
export function getRoleMismatchMessage(
  actualRole: string | null | undefined,
  context: LoginPortalContext
): RoleMismatchInfo | null {
  if (!actualRole || context === 'general') {
    return null;
  }

  const portalPath = getPortalHomePath(actualRole);
  const portalLabel = isStaffRole(actualRole)
    ? 'Admin Console'
    : actualRole === 'provider'
      ? 'Host Portal'
      : 'Driver Account';

  if (context === 'customer_booking' && actualRole !== 'customer') {
    if (actualRole === 'provider') {
      return {
        code: 'ROLE_MISMATCH_PROVIDER',
        title: 'Parking Owner Account Cannot Book Parking',
        message:
          'This account is registered as a Parking Owner (Host). Parking Owners cannot book parking or open the Driver booking panel. Please sign in with a Driver / Customer account to book, or open your Host Portal.',
        actualRole,
        expectedPortalPath: '/host',
        expectedPortalLabel: 'Host Portal',
      };
    }
    return {
      code: 'ROLE_MISMATCH_STAFF',
      title: 'Staff / Admin Account Cannot Book Parking',
      message:
        'This account is registered as ParkBnB Staff / Admin. Staff accounts cannot book parking from the Driver panel. Please sign in with a Driver / Customer account.',
      actualRole,
      expectedPortalPath: portalPath,
      expectedPortalLabel: portalLabel,
    };
  }

  if (context === 'customer_portal' && actualRole !== 'customer') {
    if (actualRole === 'provider') {
      return {
        code: 'ROLE_MISMATCH_PROVIDER',
        title: 'Parking Owner Account Detected',
        message:
          'This account is registered as a Parking Owner (Host), not a Driver / Customer. Please open your Host Portal instead.',
        actualRole,
        expectedPortalPath: '/host',
        expectedPortalLabel: 'Host Portal',
      };
    }
    return {
      code: 'ROLE_MISMATCH_STAFF',
      title: 'Staff / Admin Account Detected',
      message:
        'This account is registered as ParkBnB Staff / Admin, not a Driver / Customer. Please sign in via the Admin Portal.',
      actualRole,
      expectedPortalPath: '/admin',
      expectedPortalLabel: 'Admin Console',
    };
  }

  if (context === 'host_portal' && actualRole !== 'provider') {
    return {
      code: actualRole === 'customer' ? 'ROLE_MISMATCH_CUSTOMER' : 'ROLE_MISMATCH_STAFF',
      title:
        actualRole === 'customer'
          ? 'Driver Account Cannot Open Host Portal'
          : 'Staff / Admin Account Detected',
      message:
        actualRole === 'customer'
          ? 'This account is registered as a Driver / Customer, not a Parking Owner (Host). Drivers cannot open the Host Portal.'
          : 'This account is registered as ParkBnB Staff / Admin, not a Parking Owner (Host). Please use the Admin Console.',
      actualRole,
      expectedPortalPath: portalPath,
      expectedPortalLabel: portalLabel,
    };
  }

  if (context === 'admin_portal' && !isStaffRole(actualRole)) {
    return {
      code: 'ROLE_MISMATCH_NON_STAFF',
      title: 'Restricted Admin Portal',
      message:
        'This account is not authorized for the Admin Console. Please open your registered panel instead.',
      actualRole,
      expectedPortalPath: portalPath,
      expectedPortalLabel: portalLabel,
    };
  }

  return null;
}

/**
 * Resolves the safe profile/settings destination for an authenticated user's role.
 */
export function getProfilePagePath(
  role?: string | null
): '/admin' | '/host/settings' | '/account/profile' {
  if (isStaffRole(role)) {
    return '/admin';
  }
  if (role === 'provider') {
    return '/host/settings';
  }
  return '/account/profile';
}

/**
 * Formats a concise, role-appropriate display label for navbar profile buttons.
 * Avoids displaying generic brand prefix "ParkBnB" for default admin accounts.
 */
export function getProfileDisplayName(
  fullName?: string | null,
  email?: string | null,
  role?: string | null
): string {
  const trimmed = (fullName || '').trim();
  if (isStaffRole(role)) {
    if (!trimmed) return 'Admin';
    const withoutBrand = trimmed.replace(/^ParkBnB\s+/i, '').trim();
    return withoutBrand ? withoutBrand.split(/\s+/)[0] : 'Admin';
  }
  if (trimmed) {
    return trimmed.split(/\s+/)[0];
  }
  if (email && email.includes('@')) {
    return email.split('@')[0];
  }
  return 'My Account';
}

/**
 * Strict server assertion guard.
 */
export function assertPermission(session: UserSession | null, permission: PermissionCode, errorMessage?: string): void {
  if (!hasPermission(session, permission)) {
    throw new Error(errorMessage || `Access Denied: Missing required permission [${permission}].`);
  }
}
