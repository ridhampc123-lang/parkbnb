import { notificationService } from '@/lib/notifications/notification-service';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getLocalStore } from '@/lib/store/marketplace-store';

/**
 * Resolves verified administrative staff user IDs from Supabase profiles (or local test store).
 * Never hardcodes admin IDs or sends email notifications.
 */
async function getAdminRecipientIds(): Promise<string[]> {
  const isLive = getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  const adminRoles = ['admin', 'super_admin', 'operations_manager', 'finance_manager'];

  if (isLive) {
    const supabase = getSupabaseServiceRoleClient();
    if (supabase) {
      try {
        const { data } = await supabase
          .from('profiles')
          .select('id, role, status')
          .in('role', adminRoles)
          .neq('status', 'suspended');
        if (data && data.length > 0) {
          return data.map((r: any) => String(r.id));
        }
      } catch (err: any) {
        console.warn('[CancellationNotifications] getAdminRecipientIds error:', err?.message);
      }
    }
  }

  return getLocalStore()
    .getAllProfiles()
    .filter((p) => adminRoles.includes(p.role) && p.status !== 'suspended')
    .map((p) => p.id);
}

export const cancellationNotifications = {
  async notifyAdmins(params: {
    eventType:
      | 'ADMIN_NEW_CANCELLATION_REQUEST'
      | 'ADMIN_OWNER_UNAVAILABLE_REPORT'
      | 'ADMIN_REFUND_FAILED'
      | 'ADMIN_REPEATED_OWNER_CANCELLATION';
    title: string;
    message: string;
    bookingId?: string;
    link?: string;
    idempotencyKeyPrefix: string;
    metadata?: Record<string, unknown>;
  }) {
    const adminIds = await getAdminRecipientIds();
    await Promise.all(
      adminIds.map((adminId) =>
        notificationService.sendNotification({
          userId: adminId,
          recipientRole: 'admin',
          eventType: params.eventType,
          title: params.title,
          message: params.message,
          bookingId: params.bookingId || null,
          link: params.link || '/admin/cancellations',
          metadata: params.metadata || null,
          idempotencyKey: `${params.idempotencyKeyPrefix}:${adminId}`,
        })
      )
    );
  },

  async onCustomerRequestSubmitted(params: {
    bookingId: string;
    bookingReference: string;
    customerId: string;
    requestId: string;
    reason: string;
  }) {
    await notificationService.sendNotification({
      userId: params.customerId,
      recipientRole: 'customer',
      eventType: 'CANCELLATION_REQUEST_SUBMITTED',
      title: `Cancellation Request Submitted (${params.bookingReference})`,
      message: `Your cancellation request for ${params.bookingReference} has been received for admin review. Your booking remains confirmed until reviewed.`,
      bookingId: params.bookingId,
      link: `/account/bookings/${params.bookingId}`,
      idempotencyKey: `cust_cancel_submitted:${params.requestId}`,
    });

    await this.notifyAdmins({
      eventType: 'ADMIN_NEW_CANCELLATION_REQUEST',
      title: `New Cancellation Request (${params.bookingReference})`,
      message: `Customer submitted an exceptional cancellation request for ${params.bookingReference}. Reason: ${params.reason}`,
      bookingId: params.bookingId,
      link: '/admin/cancellations',
      idempotencyKeyPrefix: `admin_cancel_req:${params.requestId}`,
      metadata: { request_id: params.requestId, booking_reference: params.bookingReference },
    });
  },

  async onOwnerUnavailableSubmitted(params: {
    bookingId: string;
    bookingReference: string;
    customerId: string;
    ownerId: string;
    requestId: string;
    reason: string;
    ownerCancellationCount: number;
  }) {
    await notificationService.sendNotification({
      userId: params.ownerId,
      recipientRole: 'provider',
      eventType: 'OWNER_CANCELLATION_SUBMITTED',
      title: `Unavailability Report Logged (${params.bookingReference})`,
      message: `Your space unavailability report for ${params.bookingReference} has been logged for admin verification and customer protection.`,
      bookingId: params.bookingId,
      link: '/host/bookings',
      idempotencyKey: `owner_unavail_sub:${params.requestId}`,
    });

    await notificationService.sendNotification({
      userId: params.customerId,
      recipientRole: 'customer',
      eventType: 'CANCELLATION_UNDER_REVIEW',
      title: `Important Booking Update (${params.bookingReference})`,
      message: `The parking owner reported a space availability issue for ${params.bookingReference}. ParkBnB Operations is reviewing it immediately to protect your booking & full refund eligibility.`,
      bookingId: params.bookingId,
      link: `/account/bookings/${params.bookingId}`,
      idempotencyKey: `cust_owner_unavail:${params.requestId}`,
    });

    await this.notifyAdmins({
      eventType: 'ADMIN_OWNER_UNAVAILABLE_REPORT',
      title: `URGENT: Owner Reported Space Unavailable (${params.bookingReference})`,
      message: `Host reported parking unavailable for ${params.bookingReference}. Reason: ${params.reason}. Review and process customer protection refund.`,
      bookingId: params.bookingId,
      link: '/admin/cancellations',
      idempotencyKeyPrefix: `admin_owner_unavail:${params.requestId}`,
      metadata: { request_id: params.requestId, owner_id: params.ownerId },
    });

    if (params.ownerCancellationCount >= 2) {
      await notificationService.sendNotification({
        userId: params.ownerId,
        recipientRole: 'provider',
        eventType: 'OWNER_CANCELLATION_WARNING',
        title: 'Repeated Unavailability Warning',
        message: `You have ${params.ownerCancellationCount} owner-reported unavailability events. Repeated booking violations may result in listing restriction or suspension.`,
        bookingId: params.bookingId,
        link: '/host/bookings',
        idempotencyKey: `owner_repeat_warn:${params.ownerId}:${params.ownerCancellationCount}`,
      });

      await this.notifyAdmins({
        eventType: 'ADMIN_REPEATED_OWNER_CANCELLATION',
        title: `Repeated Owner Cancellation Warning (${params.ownerCancellationCount}x)`,
        message: `Owner reported unavailability ${params.ownerCancellationCount} times (latest: ${params.bookingReference}). Consider restricting or suspending host listings.`,
        bookingId: params.bookingId,
        link: '/admin/cancellations',
        idempotencyKeyPrefix: `admin_repeat_owner:${params.requestId}`,
        metadata: { owner_id: params.ownerId, count: params.ownerCancellationCount },
      });
    }
  },

  async onRequestUnderReview(params: {
    bookingId: string;
    bookingReference: string;
    customerId: string;
    ownerId: string;
    requestId: string;
    requesterRole: string;
  }) {
    await notificationService.sendNotification({
      userId: params.customerId,
      recipientRole: 'customer',
      eventType: 'CANCELLATION_UNDER_REVIEW',
      title: `Cancellation Request Under Review (${params.bookingReference})`,
      message: `An administrator is reviewing the cancellation request for ${params.bookingReference}.`,
      bookingId: params.bookingId,
      link: `/account/bookings/${params.bookingId}`,
      idempotencyKey: `cust_under_review:${params.requestId}`,
    });

    if (params.requesterRole === 'provider') {
      await notificationService.sendNotification({
        userId: params.ownerId,
        recipientRole: 'provider',
        eventType: 'OWNER_CANCELLATION_DECISION',
        title: `Unavailability Report Under Review (${params.bookingReference})`,
        message: `ParkBnB Operations is actively reviewing your unavailability report for ${params.bookingReference}.`,
        bookingId: params.bookingId,
        link: '/host/bookings',
        idempotencyKey: `owner_under_review:${params.requestId}`,
      });
    }
  },

  async onRequestRejected(params: {
    bookingId: string;
    bookingReference: string;
    customerId: string;
    ownerId: string;
    requestId: string;
    requesterRole: string;
    decisionReason: string;
  }) {
    await notificationService.sendNotification({
      userId: params.customerId,
      recipientRole: 'customer',
      eventType: 'CANCELLATION_REJECTED',
      title: `Cancellation Request Declined (${params.bookingReference})`,
      message: `Your cancellation request for ${params.bookingReference} was declined under the accepted policy: ${params.decisionReason}`,
      bookingId: params.bookingId,
      link: `/account/bookings/${params.bookingId}`,
      idempotencyKey: `cust_cancel_rejected:${params.requestId}`,
    });

    if (params.requesterRole === 'provider') {
      await notificationService.sendNotification({
        userId: params.ownerId,
        recipientRole: 'provider',
        eventType: 'OWNER_CANCELLATION_DECISION',
        title: `Unavailability Request Declined (${params.bookingReference})`,
        message: `Admin decision for ${params.bookingReference}: ${params.decisionReason}`,
        bookingId: params.bookingId,
        link: '/host/bookings',
        idempotencyKey: `owner_cancel_rejected:${params.requestId}`,
      });
    }
  },

  async onCancellationApproved(params: {
    bookingId: string;
    bookingReference: string;
    customerId: string;
    ownerId: string;
    requestId: string;
    decisionReason: string;
  }) {
    await notificationService.sendNotification({
      userId: params.customerId,
      recipientRole: 'customer',
      eventType: 'CANCELLATION_APPROVED',
      title: `Cancellation Approved (${params.bookingReference})`,
      message: `Cancellation for ${params.bookingReference} has been approved. ${params.decisionReason}`,
      bookingId: params.bookingId,
      link: `/account/bookings/${params.bookingId}`,
      idempotencyKey: `cust_cancel_approved:${params.requestId}`,
    });

    await notificationService.sendNotification({
      userId: params.ownerId,
      recipientRole: 'provider',
      eventType: 'BOOKING_CANCELLATION_CONFIRMED',
      title: `Booking Cancellation Confirmed (${params.bookingReference})`,
      message: `Reservation ${params.bookingReference} has been officially cancelled by Operations. Calendar slot availability has been updated.`,
      bookingId: params.bookingId,
      link: '/host/bookings',
      idempotencyKey: `owner_cancel_confirmed:${params.requestId}`,
    });
  },

  async onRefundStatusChanged(params: {
    refundId: string;
    bookingId: string;
    bookingReference: string;
    customerId: string;
    status: 'processing' | 'completed' | 'failed';
    amount: number;
    failureReason?: string;
    providerRefundId?: string;
  }) {
    if (params.status === 'processing') {
      await notificationService.sendNotification({
        userId: params.customerId,
        recipientRole: 'customer',
        eventType: 'REFUND_PROCESSING',
        title: `Refund Processing (${params.bookingReference})`,
        message: `Your Razorpay refund of ₹${params.amount.toFixed(2)} for ${params.bookingReference} is being processed.`,
        bookingId: params.bookingId,
        link: '/account/payments',
        idempotencyKey: `cust_refund_proc:${params.refundId}`,
      });
    } else if (params.status === 'completed') {
      await notificationService.sendNotification({
        userId: params.customerId,
        recipientRole: 'customer',
        eventType: 'REFUND_COMPLETED',
        title: `Refund Confirmed (${params.bookingReference})`,
        message: `Your refund of ₹${params.amount.toFixed(2)} for ${params.bookingReference} was confirmed by Razorpay${params.providerRefundId ? ` (${params.providerRefundId})` : ''}. Funds settle in 5-7 banking days.`,
        bookingId: params.bookingId,
        link: '/account/payments',
        idempotencyKey: `cust_refund_done:${params.refundId}`,
      });
    } else if (params.status === 'failed') {
      await notificationService.sendNotification({
        userId: params.customerId,
        recipientRole: 'customer',
        eventType: 'REFUND_FAILED',
        title: `Refund Delayed / Action Pending (${params.bookingReference})`,
        message: `Your refund of ₹${params.amount.toFixed(2)} for ${params.bookingReference} encountered a payment gateway delay and has been flagged for priority retry by ParkBnB Support.`,
        bookingId: params.bookingId,
        link: '/account/payments',
        idempotencyKey: `cust_refund_fail:${params.refundId}`,
      });

      await this.notifyAdmins({
        eventType: 'ADMIN_REFUND_FAILED',
        title: `Refund Failed (${params.bookingReference})`,
        message: `Refund ${params.refundId} for ₹${params.amount.toFixed(2)} (${params.bookingReference}) failed: ${params.failureReason || 'Gateway error'}. Retained for retry/manual review.`,
        bookingId: params.bookingId,
        link: '/admin/cancellations',
        idempotencyKeyPrefix: `admin_refund_fail:${params.refundId}`,
        metadata: { refund_id: params.refundId, reason: params.failureReason },
      });
    }
  },
};
