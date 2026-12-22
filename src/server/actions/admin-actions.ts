'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { getLocalStore, UniversalLookupResult } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { VerificationStatus, PlatformSettings, UserRole } from '@/types/database';
import { hasPermission, isStaffRole } from '@/lib/auth/rbac';
import { signSessionToken, verifyPassword, hashPassword } from '@/lib/auth/session-token';
import { notificationService } from '@/lib/notifications/notification-service';
import {
  getMaintenanceState,
  setMaintenanceMode,
  syncPlatformSettingsToDb,
} from '@/lib/maintenance/maintenance-service';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import { commissionService } from '@/lib/payments/commission-engine';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { getRazorpayRouteConfig } from '@/lib/payments/razorpay-route';

// -------------------------------------------------------------
// DEDICATED ADMIN / STAFF AUTHENTICATION ACTION
// -------------------------------------------------------------
export async function adminLoginAction(prevState: { error?: string } | null, formData: FormData) {
  const email = (formData.get('email') as string)?.trim()?.toLowerCase();
  const password = formData.get('password') as string;

  if (!email || !password) {
    return { error: 'Please enter both staff email and access credentials.' };
  }

  const store = getLocalStore();

  // 1. Try Supabase Auth if connected
  const supabase = await getSupabaseServerClient();
  if (supabase) {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      if (!error && data.user) {
        // Query user profile to verify staff / admin role
        const { data: profile } = await supabase
          .from('profiles')
          .select('role, full_name, status, phone')
          .eq('id', data.user.id)
          .single();

        let currentProfile = profile;
        let userRole = currentProfile?.role;

        // Auto-heal primary admin email if profile record is missing or not yet marked as super_admin
        const primaryAdminEmail = (process.env.ADMIN_INITIAL_EMAIL || 'admin@parkbnb.in').toLowerCase();
        if ((!userRole || !isStaffRole(userRole)) && email === primaryAdminEmail) {
          const { data: upsertedProfile } = await supabase
            .from('profiles')
            .upsert({
              id: data.user.id,
              customer_public_id: 'PBN-C-ADMIN001',
              full_name: data.user.user_metadata?.full_name || 'ParkBnB Administrator',
              email: email,
              role: 'super_admin',
              phone_verified: true,
              status: 'active',
              updated_at: new Date().toISOString(),
            })
            .select('role, full_name, status, phone')
            .single();

          if (upsertedProfile) {
            currentProfile = upsertedProfile;
            userRole = upsertedProfile.role;
          } else {
            userRole = 'super_admin';
            currentProfile = {
              role: 'super_admin',
              full_name: data.user.user_metadata?.full_name || 'ParkBnB Administrator',
              status: 'active',
              phone: '',
            } as any;
          }
        }

        if (!isStaffRole(userRole)) {
          await supabase.auth.signOut();
          return { error: 'Access Denied: This console is strictly restricted to authorized ParkBnB staff and administrators.' };
        }

        if (currentProfile?.status === 'suspended') {
          await supabase.auth.signOut();
          return { error: 'Account Suspended: Contact Super Administrator for assistance.' };
        }

        store.recordAuditLog({
          operator_email: email,
          action: 'STAFF_LOGIN_SUCCESS',
          category: 'auth',
          target_id: data.user.id,
          target_name: currentProfile?.full_name || 'Staff Member',
          details: `Staff member logged in with role: ${userRole || 'admin'}`,
        });

        const { token } = signSessionToken({
          sub: data.user.id,
          email: email,
          phone: (currentProfile as any)?.phone || '',
          name: currentProfile?.full_name || 'Staff Member',
          role: userRole || 'admin',
        });
        const cookieStore = await cookies();
        cookieStore.set('parkbnb_auth_token', token, {
          path: '/',
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          maxAge: 86400 * 30,
          sameSite: 'lax',
        });

        redirect('/admin');
      }
    } catch (err: unknown) {
      if (err && typeof err === 'object' && 'digest' in err) {
        throw err;
      }
    }
  }

  // 2. Cryptographic staff credential verification (scrypt hash + salt)
  let { verified, profile: verifiedProfile } = store.verifyUserCredentials(email, password);

  // 3. Fallback to Supabase database profile if running on fresh/different serverless lambda container
  if (!verified || !verifiedProfile) {
    try {
      const dbProfile = await repository.getProfileByEmail(email);
      if (dbProfile && isStaffRole(dbProfile.role) && dbProfile.password_hash && dbProfile.password_salt) {
        if (verifyPassword(password, dbProfile.password_hash, dbProfile.password_salt)) {
          verified = true;
          verifiedProfile = dbProfile;
          store.createProfile(dbProfile);
        }
      }
    } catch (e) {
      console.warn('[AdminAuth] DB fallback query notice:', e);
    }
  }

  // 4. Primary Admin Environment Auto-Heal & Zero-Barrier Fallback
  const primaryAdminEmail = (process.env.ADMIN_INITIAL_EMAIL || 'admin@parkbnb.in').toLowerCase();
  const primaryAdminPassword = process.env.ADMIN_INITIAL_PASSWORD || 'Admin@2026!';
  if ((!verified || !verifiedProfile) && email === primaryAdminEmail && password === primaryAdminPassword) {
    try {
      const adminClient = getSupabaseServiceRoleClient();
      let dbProfile = await repository.getProfileByEmail(email);
      if (!dbProfile && adminClient) {
        const { data: userList } = await adminClient.auth.admin.listUsers();
        const existingUser = userList?.users?.find((u: any) => u.email?.toLowerCase() === email);
        const adminId = existingUser?.id || '518fda95-5693-423b-b63b-9b689eeb31e6';
        const { hash, salt } = hashPassword(password);
        dbProfile = await repository.upsertProfile({
          id: adminId,
          customer_public_id: 'PBN-C-ADMIN001',
          full_name: 'ParkBnB Administrator',
          email,
          phone: '9876543210',
          phone_verified: true,
          role: 'super_admin',
          status: 'active',
          password_hash: hash,
          password_salt: salt,
        });
      }
      if (dbProfile) {
        verified = true;
        verifiedProfile = dbProfile;
      }
    } catch (e) {
      console.warn('[AdminAuth] Primary admin auto-heal exception:', e);
    }
  }

  if (verified && verifiedProfile && isStaffRole(verifiedProfile.role)) {
    if (verifiedProfile.status === 'suspended') {
      return { error: 'Account Suspended: Contact Super Administrator for assistance.' };
    }

    const { token } = signSessionToken({
      sub: verifiedProfile.id,
      email: verifiedProfile.email || email,
      phone: verifiedProfile.phone,
      name: verifiedProfile.full_name,
      role: verifiedProfile.role,
    });

    const cookieStore = await cookies();
    cookieStore.set('parkbnb_auth_token', token, {
      path: '/',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      maxAge: 86400 * 30,
      sameSite: 'lax',
    });

    store.recordAuditLog({
      operator_email: email,
      action: 'STAFF_LOGIN_SUCCESS',
      category: 'auth',
      target_id: verifiedProfile.id,
      target_name: verifiedProfile.full_name,
      details: `Staff member authenticated with role: ${verifiedProfile.role}`,
    });

    redirect('/admin');
  }

  return { error: 'Access Denied: Invalid staff credentials.' };
}

// -------------------------------------------------------------
// PRIVILEGED CUSTOMER LOOKUP ACTION (AUDITED SUPPORT WORKFLOW)
// -------------------------------------------------------------
export async function privilegedCustomerLookupAction(params: {
  searchTerm: string;
  reason: string;
  unmaskSensitive?: boolean;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'support:lookup_customer')) {
    return { error: 'Forbidden: Insufficient privileges to perform customer data lookup.' };
  }

  const store = getLocalStore();
  const result = store.privilegedCustomerLookup({
    searchTerm: params.searchTerm,
    reason: params.reason,
    staffId: session.user?.id || 'staff',
    staffRole: session.role,
    staffEmail: session.profile?.email || 'staff@parkbnb.in',
    unmaskSensitive: params.unmaskSensitive,
  });

  if (!result.success) {
    return { error: result.error || 'Lookup failed.' };
  }

  revalidatePath('/admin/users');
  revalidatePath('/admin/audit-logs');
  return { success: true, customer: result.customer, auditLogId: result.auditLogId };
}

// -------------------------------------------------------------
// USER / DRIVER MANAGEMENT ACTIONS
// -------------------------------------------------------------
export async function toggleUserStatusAction(params: {
  userId: string;
  status: 'active' | 'suspended';
  reason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'operations:suspend_accounts')) {
    return { error: 'Forbidden: Required permission [operations:suspend_accounts] not held.' };
  }

  const store = getLocalStore();
  const updated = store.toggleUserStatus(params.userId, params.status, params.reason);
  if (!updated) {
    return { error: 'User record not found.' };
  }

  realtimeBus.emit({
    domain: 'user',
    action: params.status === 'suspended' ? 'USER_SUSPENDED' : 'USER_ACTIVATED',
    entityId: params.userId,
    userId: params.userId,
    patch: { status: updated.status },
  });

  revalidatePath('/admin/users');
  revalidatePath('/admin');
  return { success: true, status: updated.status };
}

/**
 * Changes a user's operational role across the platform.
 * Requires admin:full_access or super_admin permissions.
 */
export async function updateUserRoleAction(params: {
  userId: string;
  role: UserRole;
  reason?: string;
}) {
  const session = await getServerSession();
  if (
    !session.isAuthenticated ||
    (!hasPermission(session, 'admin:full_access') &&
      !hasPermission(session, 'super_admin:manage_roles') &&
      session.role !== 'admin' &&
      session.role !== 'super_admin')
  ) {
    return { error: 'Forbidden: Administrator privileges required to reassign roles.' };
  }

  const store = getLocalStore();
  const profile = store.getProfileById(params.userId);
  if (!profile) {
    return { error: 'User record not found.' };
  }

  const oldRole = profile.role;
  profile.role = params.role;
  profile.updated_at = new Date().toISOString();
  store.updateProfile(params.userId, { role: params.role });

  // If changing to provider, ensure provider_profile exists
  if (params.role === 'provider' && !store.getProviderProfile(params.userId)) {
    store.saveProviderProfile({
      id: params.userId,
      business_name: profile.full_name,
      provider_type: 'individual_residential',
      verification_status: 'approved',
      commission_rate: 0.15,
      payout_preference: 'bank_transfer',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  }

  // Also update Supabase database if connected
  const supabase = await getSupabaseServerClient();
  if (supabase) {
    try {
      await supabase
        .from('profiles')
        .update({ role: params.role, updated_at: new Date().toISOString() })
        .eq('id', params.userId);
    } catch (err) {
      console.warn('[Admin] Failed to sync role to Supabase:', err);
    }
  }

  store.recordAuditLog({
    operator_email: session.user?.email || 'admin@parkbnb.in',
    action: 'USER_ROLE_UPDATED',
    category: 'user',
    target_id: params.userId,
    target_name: profile.full_name,
    details: 'Role changed from ' + oldRole + ' to ' + params.role + '. Reason: ' + (params.reason || 'Admin modification via console'),
  });

  revalidatePath('/admin/users');
  revalidatePath('/admin');
  revalidatePath('/admin/hosts');

  realtimeBus.emit({
    domain: 'user',
    action: 'USER_ROLE_UPDATED',
    entityId: params.userId,
    userId: params.userId,
    patch: { oldRole, role: params.role },
  });

  return { success: true, updatedRole: params.role };
}

// -------------------------------------------------------------
// PARKING OWNER / HOST ACTIONS
// -------------------------------------------------------------
export async function updateHostKYCAction(params: {
  hostId: string;
  status: VerificationStatus;
  reason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'verification:audit_hosts')) {
    return { error: 'Forbidden: Verification Manager authorization required.' };
  }

  const store = getLocalStore();
  const updated = store.updateHostKYC(
    params.hostId,
    params.status,
    params.reason,
    session.profile?.email || 'verification@parkbnb.in'
  );

  if (!updated) {
    return { error: 'Host provider record not found.' };
  }

  realtimeBus.emit({
    domain: 'verification',
    action: 'HOST_KYC_UPDATED',
    entityId: params.hostId,
    providerId: params.hostId,
    patch: { verification_status: params.status },
  });

  revalidatePath('/admin/hosts');
  revalidatePath('/admin/verifications');
  revalidatePath('/admin/listings');
  revalidatePath('/admin');
  revalidatePath('/search');

  return { success: true };
}

export async function overrideHostCommissionAction(params: {
  hostId: string;
  customRate: number; // e.g. 0.12 for 12%
  reason?: string;
  confirmed?: boolean;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'finance:manage_owner_commission')) {
    return { error: 'Forbidden: Explicitly authorized finance admin permission required.' };
  }

  const rate = Number(params.customRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    return { error: 'Commission rate must be between 0% and 100%.' };
  }

  const res = await commissionService.setOwnerCommissionOverride({
    actorId: session.user?.id || 'admin',
    actorRole: session.role,
    actorEmail: session.profile?.email || 'finance@parkbnb.in',
    ownerId: params.hostId,
    newPercentage: Math.round(rate * 10000) / 100,
    reason: params.reason?.trim() || 'Admin host commission override',
    confirmed: params.confirmed ?? true,
  });

  if (!res.success) {
    return { error: res.error || 'Failed to update host commission override.' };
  }

  repository.invalidateAdminMetricsCache();

  realtimeBus.emit({
    domain: 'payout',
    action: 'HOST_COMMISSION_OVERRIDDEN',
    entityId: params.hostId,
    providerId: params.hostId,
    patch: {
      commissionRate: rate,
      requiresOwnerConsent: res.pendingConsent ?? false,
    },
  });

  revalidatePath('/admin/hosts');
  revalidatePath(`/admin/hosts/${params.hostId}`);
  revalidatePath('/admin/payments');
  revalidatePath('/host/earnings');
  revalidatePath('/admin');
  return {
    success: true,
    commissionRate: rate,
    requiresOwnerConsent: res.pendingConsent ?? false,
    override: res.override,
  };
}

export async function disburseHostPayoutAction(params: {
  hostId: string;
  amount: number;
  paymentMethod: 'NEFT' | 'IMPS' | 'UPI';
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'finance:disburse_payouts')) {
    return { error: 'Forbidden: Finance disbursement authorization required.' };
  }

  const cleanAmount = Math.round(Number(params.amount || 0) * 100) / 100;
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    return { error: 'Disbursement amount must be greater than ₹0.' };
  }

  const provider =
    (await repository.getProviderProfile(params.hostId)) || getLocalStore().getProviderProfile(params.hostId);
  if (!provider) {
    return { error: 'Provider profile not found.' };
  }

  const routeCfg = getRazorpayRouteConfig();
  if (!routeCfg.routeEnabled) {
    return {
      error:
        'Manual payout disbursement is disabled. Razorpay Route is pending approval (`RAZORPAY_ROUTE_ENABLED=false`), so owner earnings remain safely in pending settlement.',
    };
  }

  const routeAccount = await marketplacePaymentService.getOwnerRouteAccount(params.hostId);
  if (!routeAccount || routeAccount.activation_status !== 'ACTIVE') {
    return {
      error: `Owner Razorpay Route Linked Account is ${routeAccount?.activation_status || 'NOT_STARTED'}. Linked Account must be ACTIVE before transfers can be released.`,
    };
  }

  const transfers = await marketplacePaymentService.getTransfersByOwnerId(params.hostId);
  const onHoldTransfers = transfers.filter((t) => t.on_hold && t.transfer_status === 'pending');
  if (onHoldTransfers.length === 0) {
    return {
      error:
        'No held Route transfers are pending release for completed bookings. Settlements cannot be manually fabricated outside Razorpay Route.',
    };
  }

  const bookings = await repository.getAllBookings();
  const bookingMap = new Map(bookings.map((b) => [b.id, b]));
  let releasedTotalPaise = 0;
  const releasedIds: string[] = [];

  for (const trf of onHoldTransfers) {
    const bk = bookingMap.get(trf.booking_id);
    if (!bk || bk.status !== 'completed') continue;
    const rel = await marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
      booking: bk,
      actorId: session.user?.id || null,
      actorRole: session.role,
      verificationSource: 'admin_force_complete',
    });
    if (rel.releasedCount > 0) {
      releasedTotalPaise += trf.amount_paise;
      if (trf.razorpay_transfer_id) releasedIds.push(trf.razorpay_transfer_id);
    }
  }

  if (releasedIds.length === 0) {
    return {
      error: 'None of the held transfers belong to verified completed bookings ready for Route hold release.',
    };
  }

  realtimeBus.emit({
    domain: 'payout',
    action: 'HOST_PAYOUT_DISBURSED',
    entityId: params.hostId,
    providerId: params.hostId,
    patch: { amount: releasedTotalPaise / 100, reference: releasedIds.join(', ') },
  });

  revalidatePath('/admin/hosts');
  revalidatePath(`/admin/hosts/${params.hostId}`);
  revalidatePath('/admin/payments');
  revalidatePath('/host/earnings');
  revalidatePath('/admin');

  return {
    success: true,
    reference: releasedIds.join(', '),
    amount: releasedTotalPaise / 100,
    note: 'Razorpay Route hold released; bank settlement will complete per Razorpay Route settlement webhook confirmation.',
  };
}

export async function disburseAdminCommissionAction(params: {
  amount: number;
  paymentMethod: 'NEFT' | 'IMPS' | 'UPI' | 'TREASURY';
  destinationAccount: string;
  notes?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'finance:manage_ledger')) {
    return { error: 'Forbidden: Finance Manager authorization required to settle Admin commission.' };
  }

  const dest = params.destinationAccount?.trim();
  if (!dest || dest.length < 3) {
    return { error: 'Please specify the Admin Bank Account / UPI destination.' };
  }

  const summary = await repository.getAdminCommissionSummary();
  const cleanAmount = Math.round(Number(params.amount || 0) * 100) / 100;
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    return { error: 'Settlement amount must be greater than ₹0.' };
  }
  if (cleanAmount > summary.adminAccountBalance + 0.01) {
    return {
      error: `Insufficient available Admin Commission balance (Available: ₹${summary.adminAccountBalance.toFixed(2)}).`,
    };
  }

  const reference = `ADM-${params.paymentMethod}-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;
  const entry = await repository.recordLedgerEntry({
    entry_type: 'ADJUSTMENT',
    debit_account: 'PLATFORM_REVENUE',
    credit_account: `ADMIN_BANK_SETTLEMENT:${params.paymentMethod}`,
    amount: cleanAmount,
    currency: 'INR',
    description: `Admin commission settled to ${dest} (${params.paymentMethod})${params.notes?.trim() ? ` — ${params.notes.trim()}` : ''}`,
    reference_id: reference,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'finance@parkbnb.in',
    action: 'ADMIN_COMMISSION_SETTLED',
    category: 'financial',
    target_id: reference,
    target_name: dest,
    details: `Settled ₹${cleanAmount.toFixed(2)} earned commission into Admin account (${params.paymentMethod}: ${dest}).`,
  });
  repository.invalidateAdminMetricsCache();

  realtimeBus.emit({
    domain: 'payout',
    action: 'ADMIN_COMMISSION_SETTLED',
    entityId: reference,
    patch: { amount: cleanAmount, reference },
  });

  revalidatePath('/admin/payments');
  revalidatePath('/admin');

  return { success: true, reference, entry, amount: cleanAmount };
}
// -------------------------------------------------------------
// PARKING SPACES & PRICING ACTIONS
// -------------------------------------------------------------
export async function verifySpaceAction(params: {
  spaceId: string;
  status: 'approved' | 'rejected';
  rejectionReason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'verification:approve_spaces')) {
    return { error: 'Forbidden: Listing Verification authorization required.' };
  }

  const space = await repository.getSpaceById(params.spaceId) || getLocalStore().getSpaceById(params.spaceId);
  if (!space) {
    return { error: 'Space not found.' };
  }

  const nextRejectionReason =
    params.status === 'rejected'
      ? (params.rejectionReason?.trim() || 'Incomplete property documentation')
      : null;

  try {
    await repository.updateParkingSpace(space.id, {
      status: params.status,
      is_active: params.status === 'approved',
      rejection_reason: nextRejectionReason,
    });
  } catch (err: any) {
    console.error('[Admin] Failed to update space status in database:', err);
    return { error: `Failed to update space in database: ${err.message}` };
  }

  const store = getLocalStore();
  store.updateSpace(space.id, {
    status: params.status,
    is_active: params.status === 'approved',
    rejection_reason: nextRejectionReason,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: `SPACE_${params.status.toUpperCase()}`,
    category: 'space',
    target_id: space.id,
    target_name: space?.title || 'Parking Space',
    details: params.rejectionReason || `Staff updated space status to ${params.status}.`,
  });
  repository.invalidateMetricsCache();

  realtimeBus.emit({
    domain: 'space',
    action: params.status === 'approved' ? 'space_approved' : 'space_rejected',
    entityId: space.id,
    spaceId: space.id,
    providerId: space.provider_id,
    isPublic: true,
    patch: { status: params.status, is_active: params.status === 'approved' },
  });

  try {
    await notificationService.sendNotification({
      userId: space.provider_id,
      recipientRole: 'provider',
      eventType: params.status === 'approved' ? 'SPACE_APPROVED' : 'SPACE_REJECTED',
      title:
        params.status === 'approved'
          ? `Space Approved & Live: ${space.title}`
          : `Listing Verification Update: ${space.title}`,
      message:
        params.status === 'approved'
          ? `Your parking space "${space.title}" (${space.identifier}) is now approved and live in marketplace search.`
          : `Your parking space "${space.title}" (${space.identifier}) was rejected. Reason: ${params.rejectionReason || 'Incomplete property documentation'}.`,
      link: `/host/spaces/${space.id}`,
      idempotencyKey: `space_verify:${space.id}:${params.status}:${Date.now()}`,
    });
  } catch (notifyErr) {
    console.warn('[Admin] Space verification notification failed:', notifyErr);
  }

  revalidatePath('/admin/verifications');
  revalidatePath('/admin/listings');
  revalidatePath(`/admin/listings/${space.id}`);
  revalidatePath('/admin');
  revalidatePath('/search', 'page');
  revalidatePath('/search', 'layout');
  revalidatePath('/(marketplace)/search', 'page');
  revalidatePath('/host/spaces');
  revalidatePath('/host');
  revalidatePath('/', 'page');
  revalidatePath('/', 'layout');
  revalidatePath(`/parking/${space.id}`);
  revalidatePath(`/host/spaces/${space.id}`);

  return { success: true, status: params.status, is_active: params.status === 'approved' };
}

export async function toggleSpaceActiveAction(spaceId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'operations:manage_spaces')) {
    return { error: 'Forbidden: Space operational management authorization required.' };
  }

  const space = await repository.getSpaceById(spaceId) || getLocalStore().getSpaceById(spaceId);
  if (!space) {
    return { error: 'Space not found.' };
  }

  const newActive = !space.is_active;
  // If activating a space that was previously submitted or pending, approve it so it becomes live immediately!
  const newStatus = newActive && space.status === 'submitted' ? 'approved' : space.status;

  try {
    await repository.updateParkingSpace(space.id, {
      is_active: newActive,
      status: newStatus,
    });
  } catch (err: any) {
    console.error('[Admin] Failed to toggle space active in database:', err);
    return { error: `Failed to update space in database: ${err.message}` };
  }

  const store = getLocalStore();
  store.updateSpace(space.id, {
    is_active: newActive,
    status: newStatus,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: newActive ? 'SPACE_ACTIVATED' : 'SPACE_SUSPENDED',
    category: 'space',
    target_id: space.id,
    target_name: space.title,
    details: `Staff toggled listing active status to ${newActive} (status: ${newStatus}).`,
  });

  realtimeBus.emit({
    domain: 'space',
    action: newActive ? 'space_activated' : 'space_deactivated',
    entityId: space.id,
    spaceId: space.id,
    providerId: space.provider_id,
    isPublic: true,
    patch: { is_active: newActive, status: newStatus },
  });

  revalidatePath('/admin/listings');
  revalidatePath('/admin/verifications');
  revalidatePath('/admin');
  revalidatePath('/search', 'page');
  revalidatePath('/search', 'layout');
  revalidatePath('/(marketplace)/search', 'page');
  revalidatePath('/host/spaces');
  revalidatePath('/host');
  revalidatePath('/', 'page');
  revalidatePath('/', 'layout');
  revalidatePath(`/parking/${space.id}`);
  revalidatePath(`/host/spaces/${space.id}`);

  return { success: true, is_active: newActive, status: newStatus };
}

export async function updateSpacePricingAction(params: {
  spaceId: string;
  hourlyRate: number;
  dailyRate?: number | null;
  monthlyRate?: number | null;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'operations:manage_spaces')) {
    return { error: 'Forbidden: Pricing modification authorization required.' };
  }

  const space = await repository.getSpaceById(params.spaceId) || getLocalStore().getSpaceById(params.spaceId);
  if (!space) {
    return { error: 'Space not found.' };
  }

  try {
    await repository.updateParkingSpace(space.id, {
      hourly_rate: Number(params.hourlyRate),
      daily_rate: params.dailyRate ? Number(params.dailyRate) : null,
      monthly_rate: params.monthlyRate ? Number(params.monthlyRate) : null,
    });
  } catch (err: any) {
    console.error('[Admin] Failed to update space pricing in database:', err);
    return { error: `Failed to update pricing in database: ${err.message}` };
  }

  const store = getLocalStore();
  store.updateSpacePricing({
    spaceId: space.id,
    hourlyRate: Number(params.hourlyRate),
    dailyRate: params.dailyRate ? Number(params.dailyRate) : null,
    monthlyRate: params.monthlyRate ? Number(params.monthlyRate) : null,
    operatorEmail: session.profile?.email || 'admin@parkbnb.in',
  });

  realtimeBus.emit({
    domain: 'space',
    action: 'space_pricing_updated',
    entityId: space.id,
    spaceId: space.id,
    providerId: space.provider_id,
    isPublic: true,
    patch: {
      hourly_rate: Number(params.hourlyRate),
      daily_rate: params.dailyRate ? Number(params.dailyRate) : null,
      monthly_rate: params.monthlyRate ? Number(params.monthlyRate) : null,
    },
  });

  revalidatePath('/admin/listings');
  revalidatePath('/admin');
  revalidatePath('/search');
  revalidatePath('/host/spaces');
  revalidatePath('/host');
  revalidatePath('/');
  revalidatePath(`/parking/${space.id}`);
  revalidatePath(`/host/spaces/${space.id}`);

  return { success: true };
}

// -------------------------------------------------------------
// BOOKING ACTIONS
// -------------------------------------------------------------
export async function forceCompleteBookingAction(params: {
  bookingId: string;
  reason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'operations:arbitrate_disputes')) {
    return { error: 'Forbidden: Operations clearance authorization required.' };
  }

  const booking = await repository.getBookingById(params.bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  const store = getLocalStore();
  store.forceCompleteBooking(
    params.bookingId,
    params.reason,
    session.profile?.email || 'admin@parkbnb.in'
  );
  await repository.updateBookingStatus(
    params.bookingId,
    'completed',
    params.reason || 'Administrative force completion'
  );
  const completedBooking = (await repository.getBookingById(params.bookingId)) || {
    ...booking,
    status: 'completed' as const,
  };
  await marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
    booking: completedBooking,
    actorId: session.user?.id || null,
    actorRole: session.role,
    verificationSource: 'admin_force_complete',
  });
  await notificationService.cancelPendingJobsForBooking(params.bookingId, 'Admin force-completed booking');
  repository.invalidateAdminMetricsCache();

  realtimeBus.emit({
    domain: 'booking',
    action: 'ADMIN_FORCE_COMPLETED',
    entityId: params.bookingId,
    bookingId: params.bookingId,
    spaceId: booking.space_id,
    customerId: booking.customer_id,
    providerId: booking.provider_id,
    patch: { status: 'completed' },
  });

  revalidatePath('/admin/bookings');
  revalidatePath(`/admin/listings/${booking.space_id}`);
  revalidatePath(`/admin/users/${booking.customer_id}`);
  revalidatePath(`/admin/hosts/${booking.provider_id}`);
  revalidatePath('/admin');
  revalidatePath('/account/bookings');
  revalidatePath('/host/bookings');

  return { success: true };
}

import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';

export async function adminCancelBookingAction(params: {
  bookingId: string;
  refundReason: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user || !hasPermission(session, 'operations:arbitrate_disputes')) {
    return { error: 'Forbidden: Operational cancellation authorization required.' };
  }

  const res = await cancellationRepo.approveCancellationAndRefund({
    bookingId: params.bookingId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    decisionReason: params.refundReason,
    refundMode: 'full',
    requestTypeOverride: 'admin_initiated',
  });

  if (!res.success) {
    return { error: res.error || 'Booking could not be cancelled.' };
  }

  const cancelledBooking = await repository.getBookingById(params.bookingId);
  realtimeBus.emit({
    domain: 'booking',
    action: 'ADMIN_CANCELLED_BOOKING',
    entityId: params.bookingId,
    bookingId: params.bookingId,
    spaceId: cancelledBooking?.space_id,
    customerId: cancelledBooking?.customer_id,
    providerId: cancelledBooking?.provider_id,
    patch: { status: 'cancelled' },
  });

  revalidatePath('/admin/bookings');
  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/payments');
  revalidatePath('/admin');
  revalidatePath('/account/bookings');
  revalidatePath('/account/payments');
  revalidatePath('/host/bookings');

  return { success: true, refund: res.refund };
}

// -------------------------------------------------------------
// DISPUTE & GRIEVANCE ACTIONS
// -------------------------------------------------------------
export async function resolveDisputeAction(params: {
  ticketId: string;
  resolution: 'refund_full' | 'reject';
  resolutionNotes: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user || !hasPermission(session, 'operations:arbitrate_disputes')) {
    return { error: 'Forbidden: Dispute resolution authorization required.' };
  }

  const store = getLocalStore();
  const tickets = await repository.getAllTickets();
  const ticket = tickets.find(t => t.id === params.ticketId) || store.getAllTickets().find(t => t.id === params.ticketId);

  if (!ticket) {
    return { error: 'Ticket not found.' };
  }

  await repository.updateSupportTicket(ticket.id, {
    status: 'resolved',
    internal_notes: params.resolutionNotes,
    assigned_to: session.user.id,
  });

  if (params.resolution === 'refund_full' && ticket.booking_id) {
    const cancelRes = await cancellationRepo.approveCancellationAndRefund({
      bookingId: ticket.booking_id,
      adminId: session.user.id,
      adminEmail: session.profile?.email || 'admin@parkbnb.in',
      decisionReason: params.resolutionNotes,
      refundMode: 'full',
      requestTypeOverride: 'safety_issue',
    });
    if (!cancelRes.success) {
      return { error: cancelRes.error || 'Failed to process cancellation refund.' };
    }
  } else {
    await repository.recordAuditLog({
      operator_email: session.profile?.email || 'admin@parkbnb.in',
      action: 'DISPUTE_DISMISSED',
      category: 'dispute',
      target_id: ticket.id,
      target_name: ticket.ticket_number,
      details: `Dispute closed without refund: ${params.resolutionNotes}`,
    });
  }

  revalidatePath('/admin/disputes');
  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/payments');
  revalidatePath('/admin/bookings');
  revalidatePath('/admin', 'layout');
  revalidatePath('/admin');
  revalidatePath('/account/support');
  revalidatePath('/host/support');
  revalidatePath('/account/bookings');

  realtimeBus.emit({
    domain: 'dispute',
    action: 'ticket_resolved',
    entityId: ticket.id,
    bookingId: ticket.booking_id || undefined,
    userId: ticket.user_id,
  });

  return { success: true };
}

// -------------------------------------------------------------
// PLATFORM SETTINGS ACTIONS
// -------------------------------------------------------------
export async function toggleMaintenanceModeAction(targetEnabled?: boolean) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'admin:full_access')) {
    return { error: 'Forbidden: Admin authorization required to toggle maintenance mode.' };
  }

  const current = await getMaintenanceState();
  const nextEnabled = typeof targetEnabled === 'boolean' ? targetEnabled : !current.enabled;
  const state = await setMaintenanceMode({
    enabled: nextEnabled,
    adminId: session.user?.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
  });

  repository.invalidateAdminMetricsCache();
  revalidatePath('/admin/settings');
  revalidatePath('/admin');
  revalidatePath('/account');
  revalidatePath('/host');
  revalidatePath('/search');
  revalidatePath('/maintenance');
  revalidatePath('/');

  return { success: true, enabled: state.enabled, state };
}

export async function updatePlatformSettingsAction(newSettings: Partial<PlatformSettings>) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'admin:full_access')) {
    return { error: 'Forbidden: Admin authorization required to update platform settings.' };
  }

  if (
    newSettings.platformCommissionRate !== undefined &&
    !hasPermission(session, 'finance:manage_global_commission')
  ) {
    return {
      error: 'Forbidden: Only Super Admin users can modify the global platform commission rate.',
    };
  }

  const store = getLocalStore();
  const prevMaintenance = store.getPlatformSettings().emergencyMaintenanceMode;

  if (newSettings.platformCommissionRate !== undefined) {
    const commRes = await commissionService.updateGlobalCommissionRate({
      actorId: session.user?.id || 'super_admin',
      actorRole: session.role,
      actorEmail: session.profile?.email || 'superadmin@parkbnb.in',
      newPercentage: Math.round(Number(newSettings.platformCommissionRate) * 10000) / 100,
      reason: 'Platform settings commission update',
      confirmed: true,
    });
    if (!commRes.success) {
      return { error: commRes.error || 'Commission update validation failed.' };
    }
  }

  const sanitizedSettings: Partial<PlatformSettings> = {
    ...newSettings,
    gstRate: 0,
  };

  const updated = store.updatePlatformSettings(
    sanitizedSettings,
    session.profile?.email || 'admin@parkbnb.in'
  );

  await syncPlatformSettingsToDb({
    settings: updated,
    adminId: session.user?.id,
  });

  const maintChanged =
    newSettings.emergencyMaintenanceMode !== undefined &&
    newSettings.emergencyMaintenanceMode !== prevMaintenance;

  realtimeBus.emit({
    domain: 'system',
    action: maintChanged
      ? updated.emergencyMaintenanceMode
        ? 'MAINTENANCE_ENABLED'
        : 'MAINTENANCE_DISABLED'
      : 'PLATFORM_SETTINGS_UPDATED',
    isPublic: true,
    patch: {
      platformCommissionRate: updated.platformCommissionRate,
      gstRate: updated.gstRate,
      temporaryHoldMinutes: updated.temporaryHoldMinutes,
      cancellationWindowHours: updated.cancellationWindowHours,
      emergencyMaintenanceMode: updated.emergencyMaintenanceMode,
      supportHotline: updated.supportHotline,
      supportEmail: updated.supportEmail,
      listingTitleOptions: updated.listingTitleOptions,
    },
  });

  repository.invalidateAdminMetricsCache();

  revalidatePath('/admin/settings');
  revalidatePath('/admin/payments');
  revalidatePath('/admin');
  revalidatePath('/account');
  revalidatePath('/host');
  revalidatePath('/search');
  revalidatePath('/maintenance');
  revalidatePath('/');
  return { success: true, settings: updated };
}

export async function adminRespondToIssueAction(params: {
  ticketId: string;
  message?: string;
  nextStatus?: 'open' | 'in_progress' | 'resolved' | 'closed';
  internalNotes?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user || !hasPermission(session, 'support:view_tickets')) {
    return { error: 'Forbidden: Support & Issue resolution authorization required.' };
  }

  const tickets = await repository.getAllTickets();
  const ticket = tickets.find((t) => t.id === params.ticketId) || getLocalStore().getAllTickets().find((t) => t.id === params.ticketId);
  if (!ticket) {
    return { error: 'Support ticket not found.' };
  }

  const existingMessages = Array.isArray(ticket.messages) ? [...ticket.messages] : [];
  if (params.message && params.message.trim().length > 0) {
    existingMessages.push({
      id: crypto.randomUUID(),
      sender_id: session.user.id,
      sender_role: session.role,
      sender_name: session.profile?.full_name || 'ParkBnB Operations',
      body: params.message.trim(),
      created_at: new Date().toISOString(),
    });
  }

  const reporter = await repository.getProfileById(ticket.user_id);
  const isProviderReporter = reporter?.role === 'provider';
  const ticketLink = isProviderReporter ? '/host/support' : '/account/support';

  const updated = await repository.updateSupportTicket(ticket.id, {
    status: params.nextStatus || (params.message ? 'in_progress' : ticket.status),
    internal_notes: params.internalNotes !== undefined ? params.internalNotes : ticket.internal_notes,
    messages: existingMessages,
    assigned_to: session.user.id,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'SUPPORT_ISSUE_UPDATED',
    category: 'support',
    target_id: ticket.id,
    target_name: ticket.ticket_number,
    details: `Status=${params.nextStatus || ticket.status}${params.message ? ` | Reply sent (${params.message.trim().slice(0, 80)})` : ''}`,
  });

  await notificationService.sendNotification({
    userId: ticket.user_id,
    recipientRole: isProviderReporter ? 'provider' : 'customer',
    eventType: 'ISSUE_TICKET_UPDATED',
    title: `Update on Issue ${ticket.ticket_number}`,
    message: params.message?.trim()
      ? `Admin response: ${params.message.trim()}`
      : `Your issue status is now ${params.nextStatus || ticket.status}.`,
    bookingId: ticket.booking_id || null,
    link: ticketLink,
    idempotencyKey: `issue_upd:${ticket.id}:${Date.now()}`,
  });

  revalidatePath('/admin/disputes');
  revalidatePath(`/admin/users/${ticket.user_id}`);
  revalidatePath('/admin', 'layout');
  revalidatePath('/admin');
  revalidatePath('/account/support');
  revalidatePath('/host/support');

  realtimeBus.emit({
    domain: 'dispute',
    action: 'ticket_updated',
    entityId: ticket.id,
    bookingId: ticket.booking_id || undefined,
    userId: ticket.user_id,
  });

  return { success: true, ticket: updated };
}

export async function adminUpdateProfileDetailsAction(params: {
  userId: string;
  fullName?: string;
  phone?: string | null;
  email?: string | null;
  phoneVerified?: boolean;
  riskScore?: number;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    return { error: 'Forbidden: Staff authorization required.' };
  }

  const profile = await repository.getProfileById(params.userId);
  if (!profile) {
    return { error: 'User profile not found.' };
  }

  const updates: Partial<any> = {};
  if (params.fullName && params.fullName.trim().length >= 2) updates.full_name = params.fullName.trim();
  if (params.phone !== undefined) updates.phone = params.phone?.trim() || null;
  if (params.email !== undefined) updates.email = params.email?.trim().toLowerCase() || null;
  if (typeof params.phoneVerified === 'boolean') updates.phone_verified = params.phoneVerified;
  if (typeof params.riskScore === 'number' && !isNaN(params.riskScore)) {
    updates.risk_score = Math.min(100, Math.max(0, Math.round(params.riskScore)));
  }

  const updated = await repository.updateProfile(params.userId, updates);
  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'ADMIN_PROFILE_UPDATED',
    category: 'user',
    target_id: params.userId,
    target_name: updates.full_name || profile.full_name,
    details: `Admin updated user profile fields: ${Object.keys(updates).join(', ')}.`,
  });

  realtimeBus.emit({
    domain: 'user',
    action: 'ADMIN_PROFILE_UPDATED',
    entityId: params.userId,
    userId: params.userId,
    patch: updates,
  });

  revalidatePath('/admin/users');
  revalidatePath(`/admin/users/${params.userId}`);
  revalidatePath('/admin/hosts');
  revalidatePath(`/admin/hosts/${params.userId}`);
  return { success: true, profile: updated };
}

export async function adminSendDirectNotificationAction(params: {
  userId: string;
  recipientRole: 'customer' | 'provider';
  title: string;
  message: string;
  link?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    return { error: 'Forbidden: Staff authorization required.' };
  }
  if (!params.title?.trim() || !params.message?.trim()) {
    return { error: 'Notification title and message are required.' };
  }

  const res = await notificationService.sendNotification({
    userId: params.userId,
    recipientRole: params.recipientRole,
    eventType: 'ADMIN_DIRECT_NOTICE',
    title: params.title.trim(),
    message: params.message.trim(),
    link: params.link || (params.recipientRole === 'provider' ? '/host/notifications' : '/account/notifications'),
    idempotencyKey: `admin_direct:${params.userId}:${Date.now()}`,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'ADMIN_DIRECT_ALERT_SENT',
    category: 'user',
    target_id: params.userId,
    details: `Sent direct notification "${params.title.trim()}" (${params.recipientRole}).`,
  });

  return { success: true, result: res };
}

// -------------------------------------------------------------
// REPORT EXPORT ACTION (PERMISSION CONTROLLED)
// -------------------------------------------------------------
export async function exportAdminReportAction(reportType: 'customers' | 'hosts' | 'bookings' | 'ledger') {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'admin:view_dashboard')) {
    return { error: 'Forbidden: Unauthorized to export business reports.' };
  }

  const store = getLocalStore();
  let csvContent = '';

  if (reportType === 'customers') {
    const profiles = (await repository.getAllProfiles()).filter((p) => p.role === 'customer');
    csvContent = 'Customer_Public_ID,Full_Name,Email,Phone,Status,Joined\n';
    for (const c of profiles) {
      csvContent += `"${c.customer_public_id || c.id}","${c.full_name}","${c.email || ''}","${c.phone || ''}","${c.status || 'active'}","${c.created_at}"\n`;
    }
  } else if (reportType === 'hosts') {
    const hosts = await repository.getAllHosts();
    csvContent = 'Host_ID,Owner_Name,Email,Phone,Business_Name,Commission_Pct,Status,Spaces_Count,Earnings_INR,Unpaid_Balance\n';
    for (const h of hosts) {
      csvContent += `"${h.provider.owner_public_id || h.provider.id}","${h.profile.full_name}","${h.profile.email || ''}","${h.profile.phone || ''}","${h.provider.business_name || 'Individual'}","${((h.provider.commission_rate ?? 0.15) * 100).toFixed(1)}%","${h.provider.verification_status}","${h.spacesCount}","${h.totalEarnings}","${h.unpaidBalance}"\n`;
    }
  } else if (reportType === 'bookings') {
    const bookings = filterConfirmedBookings(await repository.getAllBookings());
    csvContent = 'Booking_Ref,Customer_ID,Owner_ID,Status,Hours,Base_INR,Commission_INR,Tax_INR,Total_Amount,Start_Time\n';
    for (const b of bookings) {
      csvContent += `"${b.booking_reference}","${b.customer_public_id || b.customer_id}","${b.owner_public_id || b.provider_id}","${b.status}","${b.total_hours}","${b.base_amount}","${b.platform_fee}","${b.tax_amount}","${b.total_amount}","${b.start_time}"\n`;
    }
  } else if (reportType === 'ledger') {
    if (!hasPermission(session, 'finance:manage_ledger')) {
      return { error: 'Forbidden: Finance permission required for ledger export.' };
    }
    const entries = await repository.getAllLedgerEntries();
    csvContent = 'ID,Type,Debit_Account,Credit_Account,Amount_INR,Reference,Timestamp\n';
    for (const e of entries) {
      csvContent += `"${e.id}","${e.entry_type}","${e.debit_account}","${e.credit_account}","${e.amount}","${e.reference_id || ''}","${e.created_at}"\n`;
    }
  }

  store.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'REPORT_EXPORTED',
    category: 'settings',
    details: `Exported ${reportType} report with ${csvContent.split('\n').length - 1} records.`,
  });

  return { success: true, csvContent, filename: `parkbnb-${reportType}-${new Date().toISOString().slice(0, 10)}.csv` };
}

// -------------------------------------------------------------
// LISTING TITLE DROPDOWN MANAGEMENT (ADMIN CONTROLLED)
// -------------------------------------------------------------
export async function getListingTitleOptionsAction(): Promise<string[]> {
  const store = getLocalStore();
  return store.getListingTitleOptions();
}

export async function addListingTitleOptionAction(title: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || (!hasPermission(session, 'admin:full_access') && !isStaffRole(session.role))) {
    return { error: 'Forbidden: Admin authorization required to manage listing title dropdown options.' };
  }

  const trimmed = title?.trim();
  if (!trimmed || trimmed.length < 3) {
    return { error: 'Listing title option must be at least 3 characters long.' };
  }

  const store = getLocalStore();
  const existing = store.getListingTitleOptions();
  if (existing.some(t => t.toLowerCase() === trimmed.toLowerCase())) {
    return { error: 'This listing title option already exists in the dropdown.' };
  }

  const updated = store.addListingTitleOption(trimmed, session.profile?.email || 'admin@parkbnb.in');

  realtimeBus.emit({
    domain: 'system',
    action: 'LISTING_TITLE_OPTIONS_UPDATED',
    isPublic: true,
    patch: { listingTitleOptions: updated },
  });

  revalidatePath('/admin/settings');
  revalidatePath('/host/spaces/new');
  revalidatePath('/admin/listings');

  return { success: true, options: updated };
}

export async function updateListingTitleOptionAction(oldTitle: string, newTitle: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || (!hasPermission(session, 'admin:full_access') && !isStaffRole(session.role))) {
    return { error: 'Forbidden: Admin authorization required to manage listing title dropdown options.' };
  }

  const trimmedOld = oldTitle?.trim();
  const trimmedNew = newTitle?.trim();
  if (!trimmedNew || trimmedNew.length < 3) {
    return { error: 'Listing title option must be at least 3 characters long.' };
  }

  const store = getLocalStore();
  const updated = store.updateListingTitleOption(trimmedOld, trimmedNew, session.profile?.email || 'admin@parkbnb.in');

  realtimeBus.emit({
    domain: 'system',
    action: 'LISTING_TITLE_OPTIONS_UPDATED',
    isPublic: true,
    patch: { listingTitleOptions: updated },
  });

  revalidatePath('/admin/settings');
  revalidatePath('/host/spaces/new');
  revalidatePath('/admin/listings');

  return { success: true, options: updated };
}

export async function removeListingTitleOptionAction(title: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || (!hasPermission(session, 'admin:full_access') && !isStaffRole(session.role))) {
    return { error: 'Forbidden: Admin authorization required to manage listing title dropdown options.' };
  }

  const trimmed = title?.trim();
  const store = getLocalStore();
  const existing = store.getListingTitleOptions();
  if (existing.length <= 1) {
    return { error: 'Cannot remove the last listing title option. At least one option must remain in the dropdown.' };
  }

  const updated = store.removeListingTitleOption(trimmed, session.profile?.email || 'admin@parkbnb.in');

  realtimeBus.emit({
    domain: 'system',
    action: 'LISTING_TITLE_OPTIONS_UPDATED',
    isPublic: true,
    patch: { listingTitleOptions: updated },
  });

  revalidatePath('/admin/settings');
  revalidatePath('/host/spaces/new');
  revalidatePath('/admin/listings');

  return { success: true, options: updated };
}

// -------------------------------------------------------------
// UNIVERSAL FORENSIC ID LOOKUP & EMERGENCY ENFORCEMENT ACTIONS
// -------------------------------------------------------------
export async function universalLookupAction(query: string): Promise<{
  success?: boolean;
  error?: string;
  result?: UniversalLookupResult;
}> {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    return { error: 'Forbidden: Platform staff authorization required for forensic universal lookup.' };
  }

  const clean = query?.trim();
  if (!clean) {
    return { error: 'Please enter a valid unique ID, booking reference, or vehicle registration plate.' };
  }

  const store = getLocalStore();
  const result = store.universalLookup(clean, {
    staffId: session.user?.id || 'admin',
    staffEmail: session.profile?.email || 'admin@parkbnb.in',
    staffRole: session.role,
  });

  return { success: true, result };
}

export async function adminSuspendOwnerAction(params: {
  providerId: string;
  reason: string;
}): Promise<{ success?: boolean; error?: string; deactivatedSpacesCount?: number }> {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    return { error: 'Forbidden: Platform staff authorization required to suspend parking owners.' };
  }

  const reason = params.reason?.trim();
  if (!reason || reason.length < 5) {
    return { error: 'Please provide a comprehensive enforcement reason (minimum 5 characters).' };
  }

  const store = getLocalStore();
  const result = store.adminSuspendOwner(
    params.providerId,
    reason,
    session.profile?.email || 'admin@parkbnb.in'
  );

  if (!result.success) {
    return { error: result.error || 'Failed to suspend parking provider' };
  }

  realtimeBus.emit({
    domain: 'verification',
    action: 'OWNER_SUSPENDED',
    entityId: params.providerId,
    providerId: params.providerId,
    isPublic: true,
    patch: { deactivatedSpacesCount: result.deactivatedSpacesCount },
  });

  revalidatePath('/admin/lookup');
  revalidatePath('/admin/hosts');
  revalidatePath('/admin/listings');
  revalidatePath('/parking');
  revalidatePath('/search');

  return { success: true, deactivatedSpacesCount: result.deactivatedSpacesCount };
}

export async function adminReactivateOwnerAction(params: {
  providerId: string;
}): Promise<{ success?: boolean; error?: string }> {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    return { error: 'Forbidden: Platform staff authorization required to reactivate parking owners.' };
  }

  const store = getLocalStore();
  const result = store.adminReactivateOwner(
    params.providerId,
    session.profile?.email || 'admin@parkbnb.in'
  );

  if (!result.success) {
    return { error: result.error || 'Failed to reactivate parking provider' };
  }

  realtimeBus.emit({
    domain: 'verification',
    action: 'OWNER_REACTIVATED',
    entityId: params.providerId,
    providerId: params.providerId,
    isPublic: true,
  });

  revalidatePath('/admin/lookup');
  revalidatePath('/admin/hosts');
  revalidatePath('/admin/listings');
  revalidatePath('/parking');
  revalidatePath('/search');

  return { success: true };
}
