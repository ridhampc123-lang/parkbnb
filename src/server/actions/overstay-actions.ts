'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { getRazorpayServerCredentials } from '@/lib/cancellation/razorpay-gateway';
import { BookingStatus, CheckoutLifecycleStatus, OccupancyStatus, OwnerOverstayPolicy } from '@/types/database';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import { realtimeBus } from '@/lib/realtime/event-bus';

// Simple in-process rate limiter for sensitive checkout & extension mutations
const actionRateMap = new Map<string, number[]>();
function checkRateLimit(key: string, maxRequests = 15, windowMs = 60_000): boolean {
  const now = Date.now();
  const timestamps = (actionRateMap.get(key) || []).filter((t) => now - t < windowMs);
  if (timestamps.length >= maxRequests) return false;
  timestamps.push(now);
  actionRateMap.set(key, timestamps);
  return true;
}

function revalidateAllOverstayRoutes(bookingId?: string) {
  revalidatePath('/account/bookings');
  revalidatePath('/account/notifications');
  revalidatePath('/host/bookings');
  revalidatePath('/host');
  revalidatePath('/host/calendar');
  revalidatePath('/host/settings');
  revalidatePath('/admin/bookings');
  revalidatePath('/admin/disputes');
  revalidatePath('/search');
  if (bookingId) {
    revalidatePath(`/account/bookings/${bookingId}`);
  }
}

export async function customerRespondCheckoutAction(params: {
  bookingId: string;
  response: 'leaving' | 'left';
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in to submit your checkout response.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (!checkRateLimit(`resp:${session.user.id}:${params.bookingId}`, 10, 60_000)) {
    return { error: 'Too many requests. Please wait a moment before trying again.' };
  }

  const res = await overstayRepo.submitCustomerCheckoutResponse({
    bookingId: params.bookingId,
    customerId: session.user.id,
    response: params.response,
  });

  if (!res.success) {
    return { error: res.error || 'Could not update checkout status.' };
  }

  revalidateAllOverstayRoutes(params.bookingId);
  realtimeBus.emit({
    domain: 'booking',
    action: 'CUSTOMER_CHECKOUT_RESPONSE',
    entityId: params.bookingId,
    bookingId: params.bookingId,
    spaceId: res.booking?.space_id,
    customerId: res.booking?.customer_id || null,
    providerId: res.booking?.provider_id || null,
    patch: {
      response: params.response,
      checkout_status: res.booking?.checkout_status,
    },
  });
  return { success: true, booking: res.booking };
}

export async function customerQuoteExtensionAction(params: {
  bookingId: string;
  additionalMinutes: number;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { eligible: false, error: 'Please sign in to check extension availability.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { eligible: false, error: maintBlock.error };

  const quote = await overstayRepo.evaluateExtensionEligibility({
    bookingId: params.bookingId,
    customerId: session.user.id,
    additionalMinutes: params.additionalMinutes,
  });

  if (!quote.eligible) {
    return { eligible: false, error: quote.reason };
  }

  return {
    eligible: true,
    requestedEndTime: quote.requestedEndTime,
    pricing: quote.pricing,
  };
}

export async function customerInitiateExtensionPaymentAction(params: {
  bookingId: string;
  additionalMinutes: number;
  idempotencyKey?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in to extend parking.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (!checkRateLimit(`ext_init:${session.user.id}:${params.bookingId}`, 10, 60_000)) {
    return { error: 'Too many extension attempts. Please wait a moment.' };
  }

  const creds = getRazorpayServerCredentials();
  if (!creds.isConfigured) {
    return {
      razorpayConfigured: false,
      error:
        'Razorpay payment gateway credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on this server. Extension payment cannot be completed.',
    };
  }

  const res = await overstayRepo.initiateExtensionPayment({
    bookingId: params.bookingId,
    customerId: session.user.id,
    additionalMinutes: params.additionalMinutes,
    idempotencyKey: params.idempotencyKey,
    requireGatewayOrder: true,
  });

  if (!res.success) {
    return {
      error: res.error || 'Extension cannot be initiated.',
      razorpayConfigured: res.razorpayConfigured ?? creds.isConfigured,
    };
  }

  revalidateAllOverstayRoutes(params.bookingId);
  return {
    success: true,
    extension: res.extension,
    pricing: res.pricing,
    razorpayOrderId: res.razorpayOrderId,
    razorpayConfigured: Boolean(res.razorpayConfigured),
    keyId: res.keyId,
    amountPaise: res.amountPaise,
    currency: res.currency || 'INR',
  };
}

export async function customerConfirmExtensionPaymentAction(params: {
  extensionId: string;
  paymentId: string;
  orderId?: string;
  signature?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const ext = await overstayRepo.getExtensionById(params.extensionId);
  if (!ext) {
    return { error: 'Extension request record not found.' };
  }
  if (ext.customer_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Unauthorized to confirm this extension.' };
  }

  const creds = getRazorpayServerCredentials();
  if (!creds.isConfigured) {
    return {
      error:
        'Razorpay payment gateway is not configured on this server. Cannot verify extension payment.',
    };
  }

  if (!params.paymentId || !params.orderId || !params.signature) {
    return {
      error:
        'Missing Razorpay payment ID, order ID, or cryptographic signature. Complete payment via Razorpay Checkout.',
    };
  }

  const res = await overstayRepo.confirmExtensionPayment({
    extensionId: params.extensionId,
    paymentId: params.paymentId,
    orderId: params.orderId,
    signature: params.signature,
    requireRazorpayVerification: true,
  });

  if (!res.success) {
    return { error: res.error || 'Extension payment verification failed.' };
  }

  const bookingId = res.booking?.id || ext.booking_id;
  const [extensions, statusHistory] = await Promise.all([
    overstayRepo.getExtensionsForBooking(bookingId),
    overstayRepo.getBookingStatusHistory(bookingId),
  ]);

  revalidateAllOverstayRoutes(bookingId);
  return {
    success: true,
    booking: res.booking,
    extension: res.extension,
    extensions,
    statusHistory,
  };
}

export async function customerFailExtensionPaymentAction(params: {
  extensionId: string;
  reason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const ext = await overstayRepo.getExtensionById(params.extensionId);
  if (ext && ext.customer_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Unauthorized.' };
  }

  await overstayRepo.failExtensionPayment({
    extensionId: params.extensionId,
    reason: params.reason || 'Payment cancelled or failed on gateway',
  });

  const bookingId = ext?.booking_id;
  const [extensions, statusHistory] = bookingId
    ? await Promise.all([
        overstayRepo.getExtensionsForBooking(bookingId),
        overstayRepo.getBookingStatusHistory(bookingId),
      ])
    : [[], []];

  revalidateAllOverstayRoutes(bookingId);
  return { success: true, extensions, statusHistory };
}

export async function ownerConfirmOccupancyAction(params: {
  bookingId: string;
  action: 'vehicle_left' | 'still_parked';
  notes?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await overstayRepo.confirmOccupancyRemotely({
    bookingId: params.bookingId,
    actorId: session.user.id,
    actorRole: session.role,
    action: params.action,
    notes: params.notes,
    signalSource: 'owner_remote',
  });

  if (!res.success) {
    return { error: res.error || 'Failed to record occupancy confirmation.' };
  }

  revalidateAllOverstayRoutes(params.bookingId);
  return { success: true, booking: res.booking, overstayAmount: res.overstayAmount };
}

export async function ownerUpdateOverstayPolicyAction(policy: Partial<OwnerOverstayPolicy>) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await overstayRepo.updateOwnerOverstayPolicy({
    providerId: session.user.id,
    actorId: session.user.id,
    actorRole: session.role,
    policy,
  });

  if (!res.success) {
    return { error: res.error || 'Failed to save overstay policy.' };
  }

  revalidateAllOverstayRoutes();
  return { success: true, policy: res.policy };
}

export async function escalateOverstayDisputeAction(params: {
  bookingId: string;
  reason: string;
  details?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const booking = await repository.getBookingById(params.bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  const isParticipant = booking.customer_id === session.user.id || booking.provider_id === session.user.id;
  if (!isParticipant && !['admin', 'super_admin', 'operations_manager', 'support_agent'].includes(session.role)) {
    return { error: 'Unauthorized.' };
  }

  const store = getLocalStore();
  const ticket = {
    id: crypto.randomUUID(),
    ticket_number: 'OVR-' + Date.now().toString().slice(-6),
    user_id: session.user.id,
    booking_id: booking.id,
    subject: `Overstay / Checkout Issue (${booking.booking_reference}): ${params.reason}`,
    category: 'overstay_dispute',
    priority: 'urgent' as const,
    status: 'open' as const,
    internal_notes: `Driver ID: ${booking.customer_public_id || 'N/A'} | Owner ID: ${booking.owner_public_id || 'N/A'}`,
    messages: [
      {
        id: crypto.randomUUID(),
        sender_id: session.user.id,
        sender_role: session.role,
        message: params.details || params.reason,
        created_at: new Date().toISOString(),
      },
    ],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  await repository.createSupportTicket(ticket);

  await overstayRepo.updateBookingOverstayState(
    booking.id,
    {
      status: 'disputed',
      checkout_status: 'DISPUTED',
    },
    {
      previousBooking: booking,
      actorId: session.user.id,
      actorRole: session.role,
      reason: `Escalated to ParkBnB support: ${params.reason}`,
    }
  );

  await overstayRepo.dispatchNotification({
    bookingId: booking.id,
    recipientId: booking.customer_id === session.user.id ? booking.provider_id : booking.customer_id,
    recipientRole: booking.customer_id === session.user.id ? 'provider' : 'customer',
    eventType: 'SUPPORT_ESCALATION',
    title: `Support Escalation Opened (${booking.booking_reference})`,
    message: `A checkout/overstay support ticket (${ticket.ticket_number}) has been opened and escalated to ParkBnB Operations.`,
    link: booking.customer_id === session.user.id ? '/host/bookings' : `/account/bookings/${booking.id}`,
    idempotencyKey: `escalation:${ticket.id}`,
  });

  await notificationService.notifyAdmins({
    eventType: 'ADMIN_BOOKING_DISPUTE',
    title: `Urgent Booking Dispute #${ticket.ticket_number}`,
    message: `Dispute escalated on booking ${booking.booking_reference}: ${params.reason}`,
    bookingId: booking.id,
    link: '/admin/disputes',
    idempotencyKey: `admin_dispute:${ticket.id}`,
  });

  store.recordAuditLog({
    operator_email: session.profile?.email || session.user.email || session.role,
    action: 'OVERSTAY_SUPPORT_ESCALATED',
    category: 'dispute',
    target_id: booking.id,
    target_name: ticket.ticket_number,
    details: `${params.reason} — ${params.details || ''}`,
  });

  revalidateAllOverstayRoutes(booking.id);
  return { success: true, ticketNumber: ticket.ticket_number };
}

export async function adminResolveOverstayAction(params: {
  bookingId: string;
  newStatus?: BookingStatus;
  newCheckoutStatus: CheckoutLifecycleStatus;
  newOccupancyStatus: OccupancyStatus;
  reason: string;
  evidenceNote?: string;
}) {
  const session = await getServerSession();
  if (
    !session.isAuthenticated ||
    !session.user ||
    !['admin', 'super_admin', 'operations_manager', 'support_agent'].includes(session.role)
  ) {
    return { error: 'Forbidden: Admin operational access required.' };
  }

  const res = await overstayRepo.adminResolveBookingLifecycle({
    bookingId: params.bookingId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || session.user.email || 'admin@parkbnb.in',
    newStatus: params.newStatus,
    newCheckoutStatus: params.newCheckoutStatus,
    newOccupancyStatus: params.newOccupancyStatus,
    reason: params.reason,
    evidenceNote: params.evidenceNote,
  });

  if (!res.success) {
    return { error: res.error || 'Resolution failed.' };
  }

  revalidateAllOverstayRoutes(params.bookingId);
  realtimeBus.emit({
    domain: 'booking',
    action: 'OVERSTAY_RESOLVED',
    entityId: params.bookingId,
    bookingId: params.bookingId,
    spaceId: res.booking?.space_id,
    customerId: res.booking?.customer_id || null,
    providerId: res.booking?.provider_id || null,
    patch: {
      status: params.newStatus,
      checkout_status: params.newCheckoutStatus,
      occupancy_status: params.newOccupancyStatus,
    },
  });
  return { success: true, booking: res.booking };
}

export async function getBookingLifecycleTimelineAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }

  const booking = await repository.getBookingById(bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  const isAdmin = ['admin', 'super_admin', 'operations_manager', 'support_agent'].includes(session.role);
  if (!isAdmin && booking.customer_id !== session.user.id && booking.provider_id !== session.user.id) {
    return { error: 'Forbidden.' };
  }

  const store = getLocalStore();
  const [extensions, statusHistory] = await Promise.all([
    overstayRepo.getExtensionsForBooking(bookingId, { reconcilePending: true }),
    overstayRepo.getBookingStatusHistory(bookingId),
  ]);
  const freshBooking = (await repository.getBookingById(bookingId)) || booking;
  return {
    success: true,
    booking: freshBooking,
    extensions,
    checkoutEvents: store.getCheckoutEventsByBooking(bookingId),
    statusHistory,
    notifications: store.getNotificationEventsForBooking(bookingId),
    occupancyConfirmations: store.getOccupancyConfirmations(bookingId),
  };
}

export async function markNotificationReadAction(notificationId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  store.markNotificationRead(notificationId, session.user.id);
  store.updateNotificationEvent(notificationId, { is_read: true, read_at: new Date().toISOString() });
  revalidatePath('/account/notifications');
  revalidatePath('/host');
  return { success: true };
}
