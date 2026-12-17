'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { InAppNotification, RefundRecord } from '@/types/database';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';

/**
 * Updates Customer Profile & Notification Preferences
 */
export async function updateCustomerProfileAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required. Please sign in.' };
  }
  if (session.role !== 'customer') {
    return { error: 'Only Driver / Customer accounts can update driver profile settings.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const full_name = (formData.get('full_name') as string)?.trim();
  const email = (formData.get('email') as string)?.trim().toLowerCase();
  const phone = (formData.get('phone') as string)?.trim();

  if (full_name && full_name.length < 2) {
    return { error: 'Full name must be at least 2 characters long.' };
  }

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { error: 'Please enter a valid email address.' };
  }

  if (phone && !/^[6-9]\d{9}$/.test(phone.replace(/\D/g, ''))) {
    return { error: 'Please enter a valid 10-digit Indian mobile number.' };
  }

  const push_enabled = formData.get('push_enabled') !== 'false';
  const in_app_enabled = formData.get('in_app_enabled') !== 'false';

  const store = getLocalStore();
  const updated = store.updateProfileDetails(session.user.id, {
    full_name: full_name || undefined,
    email: email || undefined,
    phone: phone || undefined,
    notification_preferences: {
      push_enabled,
      in_app_enabled,
    },
  });

  if (!updated) {
    return { error: 'Failed to update profile.' };
  }

  await repository.updateProfile(session.user.id, {
    full_name: full_name || undefined,
    email: email || undefined,
    phone: phone || undefined,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'customer',
    action: 'CUSTOMER_PROFILE_UPDATED',
    category: 'user',
    target_id: session.user.id,
    target_name: updated.full_name,
    details: `Customer updated profile information and notification preferences.`,
  });

  revalidatePath('/account');
  revalidatePath('/account/profile');

  return { success: true, profile: updated };
}

/**
 * Submits formal Account Deletion Request under Data Protection laws
 */
export async function requestAccountDeletionAction(reason: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (!reason || reason.trim().length < 5) {
    return { error: 'Please provide a brief reason for account deletion (min 5 characters).' };
  }

  const store = getLocalStore();
  const result = store.requestAccountDeletion(session.user.id, reason.trim());

  if (!result.success) {
    return { error: result.error || 'Failed to submit account deletion request.' };
  }

  revalidatePath('/account/profile');

  return { success: true };
}

/**
 * Retrieves complete payment and refund history for customer
 */
export async function getCustomerPaymentsAndRefundsAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (session.role !== 'customer') {
    return { error: 'Only Driver / Customer accounts can access driver payment history.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const [rawBookings, refunds, cancellationRequests] = await Promise.all([
    repository.getBookingsByCustomer(session.user.id),
    cancellationRepo.getRefunds({ customerId: session.user.id }),
    cancellationRepo.getCancellationRequests({ customerId: session.user.id }),
  ]);
  const bookings = filterConfirmedBookings(rawBookings);

  const payments = bookings.map(b => ({
    id: b.id,
    booking_reference: b.booking_reference,
    space_title: b.space?.title || 'Reserved Parking Bay',
    space_identifier: b.space?.identifier || 'Slot',
    area: b.space?.property?.area || 'Ahmedabad',
    start_time: b.start_time,
    end_time: b.end_time,
    total_hours: b.total_hours,
    base_amount: b.base_amount,
    platform_fee: b.platform_fee,
    tax_amount: b.tax_amount,
    total_amount: b.total_amount,
    status: b.status,
    payment_status: b.payment_status,
    refund_status: b.refund_status,
    refunded_amount: b.refunded_amount || 0,
    created_at: b.created_at,
    has_refund_requested: refunds.some(r => r.booking_id === b.id) || cancellationRequests.some(c => c.booking_id === b.id),
  }));

  const totalSpent = payments
    .filter(p => p.status === 'confirmed' || p.status === 'completed' || p.status === 'active')
    .reduce((sum, p) => sum + p.total_amount, 0);

  return {
    success: true,
    payments,
    refunds,
    cancellationRequests,
    totalSpent: Math.round(totalSpent * 100) / 100,
  };
}

/**
 * Customer submits exceptional cancellation / refund review request (never auto-cancels or auto-refunds)
 */
export async function requestBookingRefundAction(bookingId: string, reason: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (session.role !== 'customer') {
    return { error: 'Only Driver / Customer accounts can submit booking refund requests.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (!reason || reason.trim().length < 5) {
    return { error: 'Please provide a clear reason for the cancellation/refund request (min 5 characters).' };
  }

  const result = await cancellationRepo.submitCancellationRequest({
    bookingId,
    actorUserId: session.user.id,
    requesterRole: 'customer',
    requestType: 'customer_request',
    reason: reason.trim(),
  });

  if (!result.success) {
    return { error: result.error || 'Failed to submit cancellation request.' };
  }

  revalidatePath('/account/payments');
  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${bookingId}`);
  revalidatePath('/admin/cancellations');

  return { success: true, request: result.request };
}

/**
 * Retrieves in-app notifications for customer
 */
export async function getCustomerNotificationsAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  const notifications = store.getNotificationsByUser(session.user.id);
  const unreadCount = notifications.filter(n => !n.is_read).length;

  return {
    success: true,
    notifications,
    unreadCount,
  };
}

/**
 * Marks a single notification as read
 */
export async function markNotificationReadAction(notificationId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  store.markNotificationRead(notificationId, session.user.id);

  revalidatePath('/account/notifications');
  revalidatePath('/account');

  return { success: true };
}

/**
 * Marks all notifications as read for current user
 */
export async function markAllNotificationsReadAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  store.markAllNotificationsRead(session.user.id);

  revalidatePath('/account/notifications');
  revalidatePath('/account');

  return { success: true };
}
