'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { quickBookService, GlobalQuickBookConfig } from '@/lib/quick-book/quick-book-service';
import { createRazorpayOrder, getRazorpayServerCredentials } from '@/lib/cancellation/razorpay-gateway';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { confirmBookingPaymentAction } from './booking-actions';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import { checkFinancialRateLimit } from '@/lib/payments/rate-limit';
import { VehicleType } from '@/types/database';

function isAuthorizedAdmin(session: Awaited<ReturnType<typeof getServerSession>>): boolean {
  if (!session.isAuthenticated || !session.user) return false;
  return (
    ['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role) ||
    hasPermission(session, 'admin:full_access') ||
    hasPermission(session, 'operations:arbitrate_disputes')
  );
}

export async function getQuickBookBootstrapAction() {
  const [globalConfig, cities, policy, session] = await Promise.all([
    quickBookService.getGlobalConfig(),
    locationRepo.getCities({ activeOnly: true }),
    cancellationRepo.getActivePolicy('standard_parking'),
    getServerSession(),
  ]);

  const isCustomer = session.isAuthenticated && session.user && session.role === 'customer';
  let vehicles: any[] = [];
  if (isCustomer && session.user) {
    vehicles = await repository.getVehiclesByCustomer(session.user.id);
  }

  return {
    success: true,
    globalConfig,
    cities,
    policy,
    vehicles,
    viewerRole: session.isAuthenticated ? session.role : null,
    user:
      isCustomer && session.user
        ? {
            id: session.user.id,
            fullName: session.profile?.full_name || '',
            phone: session.profile?.phone || '',
            email: session.profile?.email || '',
          }
        : null,
  };
}

export async function initiateQuickBookHoldAction(params: {
  spaceId: string;
  vehicleId?: string;
  vehiclePlate?: string;
  vehicleType?: VehicleType;
  startTime: string;
  endTime: string;
  idempotencyKey?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in with your mobile number or account to Quick Book.' };
  }
  if (session.role !== 'customer') {
    return {
      error:
        session.role === 'provider'
          ? 'Parking Owner (Host) accounts cannot reserve Quick Book parking. Please sign in with a Driver / Customer account.'
          : 'Staff / Admin accounts cannot reserve Quick Book parking. Please sign in with a Driver / Customer account.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await quickBookService.initiateQuickBookHold({
    spaceId: params.spaceId,
    customerId: session.user.id,
    customerEmail: session.profile?.email || null,
    customerName: session.profile?.full_name || null,
    vehicleId: params.vehicleId,
    vehiclePlate: params.vehiclePlate,
    vehicleType: params.vehicleType,
    startTime: params.startTime,
    endTime: params.endTime,
    idempotencyKey: params.idempotencyKey,
  });

  if (!res.success || !res.bookingId) {
    return {
      error: res.error || 'Unable to reserve Quick Book spot.',
      reasonCode: res.reasonCode,
    };
  }

  realtimeBus.emit({
    domain: 'booking',
    action: 'quick_book_hold_created',
    spaceId: params.spaceId,
    bookingId: res.bookingId,
    customerId: session.user.id,
    isPublic: true,
  });

  revalidatePath('/quick-book');
  revalidatePath('/account/bookings');

  return {
    success: true,
    bookingId: res.bookingId,
    bookingRef: res.bookingRef,
    hold: res.hold,
    pricing: res.pricing,
    quoteId: res.quoteId,
    vehicle: res.vehicle,
  };
}

export async function createQuickBookPaymentOrderAction(params: { bookingId: string }) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required to create payment order.' };
  }
  if (session.role !== 'customer' && !isAuthorizedAdmin(session)) {
    return { error: 'Only Driver / Customer accounts can initiate Quick Book payments.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const rl = checkFinancialRateLimit(`qb_order:${session.user.id}:${params.bookingId}`, 10, 60_000);
  if (!rl.allowed) {
    return { error: `Too many payment order attempts. Please retry in ${rl.retryAfterSeconds}s.` };
  }

  const booking = await repository.getBookingById(params.bookingId);
  if (!booking) {
    return { error: 'Quick Book reservation not found.' };
  }
  if (booking.customer_id !== session.user.id && !isAuthorizedAdmin(session)) {
    return { error: 'Access denied.' };
  }

  const holdCheck = await quickBookService.validateActiveHoldForBooking(booking);
  if (!holdCheck.valid) {
    return {
      error: holdCheck.reason || 'Your 5-minute Quick Book hold has expired. Please re-check availability.',
      code: 'HOLD_EXPIRED',
    };
  }

  const acceptance = await cancellationRepo.getPolicyAcceptanceForBooking(booking.id, booking.customer_id);
  if (!acceptance || !acceptance.accepted) {
    return {
      error: 'Please accept the cancellation policy before creating a payment order.',
      code: 'POLICY_ACCEPTANCE_REQUIRED',
    };
  }

  const creds = getRazorpayServerCredentials();
  if (!creds.isConfigured) {
    return {
      success: false,
      razorpayConfigured: false,
      amountInr: booking.total_amount,
      error:
        'Razorpay payment keys (NEXT_PUBLIC_RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on this server. Live checkout cannot complete without verified Razorpay keys.',
    };
  }

  const orderRes = await createRazorpayOrder({
    amountInr: booking.total_amount,
    receipt: booking.booking_reference,
    notes: {
      booking_id: booking.id,
      booking_reference: booking.booking_reference,
      customer_id: booking.customer_id,
      space_id: booking.space_id,
      source: 'quick_book',
      payment_purpose: 'initial_booking',
    },
  });

  if (!orderRes.ok || !orderRes.orderId) {
    return { error: orderRes.errorMessage || 'Failed to initiate Razorpay payment order.' };
  }

  await cancellationRepo.recordPaymentOrder({
    bookingId: booking.id,
    razorpayOrderId: orderRes.orderId,
    amount: booking.total_amount,
    receiptNumber: booking.booking_reference,
    status: 'created',
  });

  return {
    success: true,
    razorpayConfigured: true,
    order: {
      id: orderRes.orderId,
      amount: orderRes.amountPaise || Math.round(booking.total_amount * 100),
      currency: orderRes.currency || 'INR',
    },
    keyId: creds.keyId,
    amountInr: booking.total_amount,
    bookingReference: booking.booking_reference,
  };
}

export async function confirmQuickBookPaymentAction(params: {
  bookingId: string;
  paymentId: string;
  orderId?: string;
  signature?: string;
  method?: string;
}) {
  const res = await confirmBookingPaymentAction(params);
  if (res && (res as any).success && (res as any).booking) {
    const b = (res as any).booking;
    realtimeBus.emit({
      domain: 'booking',
      action: 'quick_book_confirmed',
      bookingId: b.id,
      spaceId: b.space_id,
      customerId: b.customer_id,
      providerId: b.provider_id,
      isPublic: true,
    });
    revalidatePath('/quick-book');
    revalidatePath('/account');
    revalidatePath('/account/bookings');
    revalidatePath('/host/bookings');
    revalidatePath('/admin/quick-book');
  }
  return res;
}

export interface SaveQuickBookSettingsUpdates {
  is_enabled?: boolean;
  admin_disabled?: boolean;
  minimum_duration_minutes?: number;
  maximum_duration_minutes?: number;
  duration_increment_minutes?: number;
  minimum_notice_minutes?: number;
  buffer_minutes?: number;
  max_advance_days?: number;
  operating_hours_start?: string | null;
  operating_hours_end?: string | null;
  available_days?: number[];
  total_capacity?: number;
  hourly_rate?: number;
}

export async function saveOwnerQuickBookSettingsAction(params: {
  listingId: string;
  updates: SaveQuickBookSettingsUpdates;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const space = await repository.getSpaceById(params.listingId);
  if (!space) {
    return { error: 'Parking listing not found.' };
  }

  const isAdmin = isAuthorizedAdmin(session);
  if (!isAdmin && space.provider_id !== session.user.id) {
    return { error: 'Only the property owner or an administrator can update Quick Book settings.' };
  }

  const res = await quickBookService.saveListingSettings({
    listingId: params.listingId,
    actorId: session.user.id,
    actorRole: isAdmin ? 'admin' : 'provider',
    actorEmail: session.profile?.email || (isAdmin ? 'admin@parkbnb.in' : 'owner@parkbnb.in'),
    updates: params.updates,
  });

  if (!res.success) {
    return { error: res.error || 'Failed to save Quick Book settings.' };
  }

  realtimeBus.emit({
    domain: 'space',
    action: 'quick_book_settings_updated',
    spaceId: params.listingId,
    providerId: space.provider_id,
    isPublic: true,
  });

  revalidatePath(`/host/spaces/${params.listingId}`);
  revalidatePath('/host/spaces');
  revalidatePath('/quick-book');
  revalidatePath('/admin/quick-book');

  return {
    success: true,
    settings: res.settings,
    space: res.space,
    conflicts: res.conflicts || [],
  };
}

export async function getOwnerQuickBookSummaryAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const isAdmin = isAuthorizedAdmin(session);
  const allSpaces = isAdmin
    ? await repository.getAllSpaces()
    : await repository.getSpacesByProvider(session.user.id);
  const settingsMap = await quickBookService.getBatchListingSettings(allSpaces);
  const bookings = await repository.getBookingsByProvider(session.user.id);
  const quickBookBookings = bookings.filter(
    (b) => b.source === 'quick_book' || b.booking_type === 'instant'
  );

  return {
    success: true,
    spaces: allSpaces.map((s) => ({
      ...s,
      quick_book_settings: settingsMap.get(s.id),
    })),
    quickBookBookingsCount: quickBookBookings.length,
    activeQuickBookBookings: quickBookBookings.filter((b) =>
      ['confirmed', 'active', 'hold_pending'].includes(b.status)
    ),
  };
}

export async function adminUpdateGlobalQuickBookConfigAction(config: Partial<GlobalQuickBookConfig>) {
  const session = await getServerSession();
  if (!isAuthorizedAdmin(session) || !session.user) {
    return { error: 'Admin privileges required.' };
  }

  const updated = await quickBookService.updateGlobalConfig({
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    config,
  });

  realtimeBus.emit({
    domain: 'space',
    action: 'global_quick_book_updated',
    isPublic: true,
  });
  revalidatePath('/admin/quick-book');
  revalidatePath('/quick-book');
  return { success: true, config: updated };
}

export async function adminUpdateListingQuickBookAction(params: {
  listingId: string;
  updates: SaveQuickBookSettingsUpdates;
}) {
  const session = await getServerSession();
  if (!isAuthorizedAdmin(session) || !session.user) {
    return { error: 'Admin privileges required.' };
  }

  const res = await quickBookService.saveListingSettings({
    listingId: params.listingId,
    actorId: session.user.id,
    actorRole: 'admin',
    actorEmail: session.profile?.email || 'admin@parkbnb.in',
    updates: params.updates,
  });

  if (!res.success) {
    return { error: res.error || 'Failed to update listing Quick Book settings.' };
  }

  realtimeBus.emit({
    domain: 'space',
    action: 'quick_book_admin_updated',
    spaceId: params.listingId,
    isPublic: true,
  });
  revalidatePath('/admin/quick-book');
  revalidatePath(`/host/spaces/${params.listingId}`);
  revalidatePath('/quick-book');
  return { success: true, settings: res.settings, conflicts: res.conflicts || [] };
}

export async function adminGetQuickBookWorkspaceAction() {
  const session = await getServerSession();
  if (!isAuthorizedAdmin(session) || !session.user) {
    return { error: 'Admin privileges required.' };
  }

  const [data, auditLogs] = await Promise.all([
    quickBookService.getAdminQuickBookWorkspace(),
    repository.getAuditLogs(100),
  ]);
  return {
    success: true,
    ...data,
    auditLogs: auditLogs.filter((l) => l.action?.includes('QUICK_BOOK') || l.action?.includes('HOLD')),
  };
}
