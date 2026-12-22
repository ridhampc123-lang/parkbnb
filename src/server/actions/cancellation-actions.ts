'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { legalRepository } from '@/lib/legal/legal-repository';
import { createRazorpayOrder, getRazorpayServerCredentials } from '@/lib/cancellation/razorpay-gateway';
import { calculateRefundEligibility } from '@/lib/cancellation/state-machine';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import { checkFinancialRateLimit } from '@/lib/payments/rate-limit';
import {
  CancellationRequestType,
  CancellationStatus,
  OwnerRestrictionStatus,
  RefundStatus,
} from '@/types/database';

function isAuthorizedCancellationAdmin(session: Awaited<ReturnType<typeof getServerSession>>): boolean {
  if (!session.isAuthenticated || !session.user) return false;
  return (
    ['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role) ||
    hasPermission(session, 'operations:arbitrate_disputes') ||
    hasPermission(session, 'admin:full_access')
  );
}

export async function getActiveCancellationPolicyAction() {
  const policy = await cancellationRepo.getActivePolicy('standard_parking');
  return { success: true, policy };
}

export async function acceptCancellationPolicyAction(params: {
  bookingId: string;
  policyId: string;
  policyVersion: string;
  accepted: boolean;
  checkoutSessionRef?: string;
  bookingSnapshot?: Record<string, unknown>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required to accept booking policy.' };
  }
  if (session.role !== 'customer') {
    return {
      error: 'Only Driver / Customer accounts can accept booking policies and reserve parking.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (!params.accepted) {
    return {
      error: 'You must explicitly confirm the booking details and accept the cancellation policy before payment.',
    };
  }

  let ipAddress: string | null = null;
  let userAgent: string | null = null;
  try {
    const hdrs = await headers();
    ipAddress = hdrs.get('x-forwarded-for') || hdrs.get('x-real-ip') || null;
    userAgent = hdrs.get('user-agent') || null;
  } catch {
    // Non-request test context
  }

  const res = await cancellationRepo.recordPolicyAcceptance({
    bookingId: params.bookingId,
    userId: session.user.id,
    policyId: params.policyId,
    policyVersion: params.policyVersion,
    accepted: params.accepted,
    checkoutSessionRef: params.checkoutSessionRef,
    ipAddress,
    userAgent,
    bookingSnapshot: params.bookingSnapshot,
  });

  if (!res.success) {
    return { error: res.error || 'Could not record policy acceptance.' };
  }

  // Record unified checkout consent in legal_acceptances (Terms & Cancellation/Refund)
  try {
    const publishedDocs = await legalRepository.getAllPublishedDocuments();
    await legalRepository.recordBulkLegalAcceptances([
      {
        userId: session.user.id,
        userPublicRef: session.profile?.customer_public_id || null,
        documentId: publishedDocs.cancellation_refund.id,
        documentType: 'cancellation_refund',
        documentVersion: params.policyVersion || publishedDocs.cancellation_refund.version,
        accepted: true,
        acceptanceContext: 'checkout',
        relatedBookingId: params.bookingId,
        ipAddress,
        userAgent,
        metadata: {
          checkoutSessionRef: params.checkoutSessionRef || null,
          cancellationPolicyId: params.policyId,
        },
      },
      {
        userId: session.user.id,
        userPublicRef: session.profile?.customer_public_id || null,
        documentId: publishedDocs.terms_and_conditions.id,
        documentType: 'terms_and_conditions',
        documentVersion: publishedDocs.terms_and_conditions.version,
        accepted: true,
        acceptanceContext: 'checkout',
        relatedBookingId: params.bookingId,
        ipAddress,
        userAgent,
        metadata: {
          checkoutSessionRef: params.checkoutSessionRef || null,
        },
      },
    ]);
  } catch (legalErr) {
    console.warn('[Cancellation] Unified legal acceptance logging notice:', legalErr);
  }

  return { success: true, acceptance: res.acceptance };
}

export async function initiateBookingPaymentOrderAction(params: {
  bookingId: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (session.role !== 'customer' && !isAuthorizedCancellationAdmin(session)) {
    return {
      error: 'Only Driver / Customer accounts can initiate booking payments.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const rl = checkFinancialRateLimit(`init_order:${session.user.id}:${params.bookingId}`, 10, 60_000);
  if (!rl.allowed) {
    return { error: `Too many payment order requests. Please retry in ${rl.retryAfterSeconds}s.` };
  }

  const booking = await repository.getBookingById(params.bookingId);
  if (!booking) {
    return { error: 'Booking reservation not found.' };
  }
  if (booking.customer_id !== session.user.id && !isAuthorizedCancellationAdmin(session)) {
    return { error: 'Forbidden: You cannot initiate payment for another user’s booking.' };
  }

  // Server-side policy acceptance verification (mandatory gate before payment initiation)
  const acceptance = await cancellationRepo.getPolicyAcceptanceForBooking(
    booking.id,
    booking.customer_id
  );
  if (!acceptance || !acceptance.accepted) {
    return {
      error: 'Policy acceptance is required before payment initiation. Please review and accept the cancellation policy.',
      code: 'POLICY_ACCEPTANCE_REQUIRED',
    };
  }

  const creds = getRazorpayServerCredentials();
  if (creds.isConfigured) {
    const orderRes = await createRazorpayOrder({
      amountInr: booking.total_amount,
      currency: 'INR',
      receipt: booking.booking_reference,
      notes: {
        booking_id: booking.id,
        booking_reference: booking.booking_reference,
        policy_version: acceptance.policy_version,
      },
    });

    if (!orderRes.ok || !orderRes.orderId) {
      return { error: orderRes.errorMessage || 'Failed to create Razorpay payment order.' };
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
      keyId: creds.keyId,
      orderId: orderRes.orderId,
      amountPaise: orderRes.amountPaise,
      currency: 'INR',
      policyVersion: acceptance.policy_version,
    };
  }

  // When Razorpay API keys are not configured in local/test env, return explicit non-configured state
  return {
    success: false,
    razorpayConfigured: false,
    error:
      'Razorpay payment gateway credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on this environment.',
  };
}

export async function submitCustomerCancellationRequestAction(params: {
  bookingId: string;
  reason: string;
  description?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (session.role !== 'customer' && !isAuthorizedCancellationAdmin(session)) {
    return {
      error: 'Only Driver / Customer accounts can initiate booking payments.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await cancellationRepo.submitCancellationRequest({
    bookingId: params.bookingId,
    actorUserId: session.user.id,
    requesterRole: 'customer',
    requestType: 'customer_request',
    reason: params.reason,
    description: params.description,
  });

  if (!res.success) {
    return { error: res.error || 'Could not submit cancellation request.' };
  }

  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${params.bookingId}`);
  revalidatePath('/account/payments');
  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/bookings');

  const bk = await repository.getBookingById(params.bookingId);
  realtimeBus.emit({
    domain: 'cancellation',
    action: 'submitted',
    entityId: res.request?.id,
    bookingId: params.bookingId,
    customerId: session.user.id,
    providerId: bk?.provider_id || null,
  });

  return { success: true, request: res.request };
}

export async function withdrawCustomerCancellationRequestAction(requestId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (session.role !== 'customer' && !isAuthorizedCancellationAdmin(session)) {
    return {
      error: 'Only Driver / Customer accounts can initiate booking payments.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await cancellationRepo.withdrawCustomerCancellationRequest({
    requestId,
    customerId: session.user.id,
  });

  if (!res.success) {
    return { error: res.error || 'Could not withdraw cancellation request.' };
  }

  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${res.request?.booking_id}`);
  revalidatePath('/admin/cancellations');

  return { success: true, request: res.request };
}

export async function submitOwnerUnavailableRequestAction(params: {
  bookingId: string;
  reason: string;
  description?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (session.role !== 'provider' && !isAuthorizedCancellationAdmin(session)) {
    return {
      error: 'Only Parking Owner (Host) accounts can report space unavailability.',
      code: 'PROVIDER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await cancellationRepo.submitCancellationRequest({
    bookingId: params.bookingId,
    actorUserId: session.user.id,
    requesterRole: 'provider',
    requestType: 'owner_unavailable',
    reason: params.reason,
    description: params.description,
  });

  if (!res.success) {
    return { error: res.error || 'Could not submit unavailability report.' };
  }

  revalidatePath('/host/bookings');
  revalidatePath('/host');
  revalidatePath(`/account/bookings/${params.bookingId}`);
  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/bookings');

  const bk = await repository.getBookingById(params.bookingId);
  realtimeBus.emit({
    domain: 'cancellation',
    action: 'owner_unavailable_submitted',
    entityId: res.request?.id,
    bookingId: params.bookingId,
    customerId: bk?.customer_id || null,
    providerId: session.user.id,
  });

  return { success: true, request: res.request };
}

export async function getBookingCancellationProtectionAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const booking = await repository.getBookingById(bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  const isOwner = booking.provider_id === session.user.id;
  const isCustomer = booking.customer_id === session.user.id;
  const isAdmin = isAuthorizedCancellationAdmin(session);

  if (!isOwner && !isCustomer && !isAdmin) {
    return { error: 'Forbidden.' };
  }

  const [acceptance, requests, refunds, activePolicy] = await Promise.all([
    cancellationRepo.getPolicyAcceptanceForBooking(booking.id),
    cancellationRepo.getCancellationRequests({ bookingId: booking.id }),
    cancellationRepo.getRefunds({ bookingId: booking.id }),
    cancellationRepo.getActivePolicy('standard_parking'),
  ]);

  return {
    success: true,
    acceptance,
    requests,
    refunds,
    activePolicy,
  };
}

// =============================================================
// ADMIN CANCELLATION & REFUND MANAGEMENT ACTIONS
// =============================================================

export async function adminGetCancellationWorkspaceAction(filters?: {
  requestType?: CancellationRequestType | 'all';
  status?: CancellationStatus | 'all';
  refundStatus?: RefundStatus | 'all';
  search?: string;
  dateFrom?: string;
  dateTo?: string;
}) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session)) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const [metrics, requests, refunds, policies, hosts] = await Promise.all([
    cancellationRepo.getCancellationDashboardMetrics(),
    cancellationRepo.getCancellationRequests({
      requestType: filters?.requestType,
      status: filters?.status,
      search: filters?.search,
      dateFrom: filters?.dateFrom,
      dateTo: filters?.dateTo,
    }),
    cancellationRepo.getRefunds({
      status: filters?.refundStatus,
    }),
    cancellationRepo.getAllPolicies(),
    repository.getAllHosts(),
  ]);

  // Attach refund eligibility + audit logs to requests
  const allAudits = await cancellationRepo.getCancellationAuditLogs();
  const enrichedRequests = await Promise.all(
    requests.map(async (r) => {
      const bookingRefunds = refunds.filter((ref) => ref.booking_id === r.booking_id);
      const pendingOrCompletedSum = bookingRefunds
        .filter((f) => ['pending', 'approved', 'processing', 'completed', 'retry_pending'].includes(f.status))
        .reduce((s, f) => s + Number(f.approved_amount ?? f.requested_amount ?? 0), 0);

      const eligibility = r.booking
        ? calculateRefundEligibility({
            booking: r.booking,
            requestType: r.request_type,
            pendingOrCompletedRefundsSum: pendingOrCompletedSum,
          })
        : null;

      const acceptance = r.booking
        ? await cancellationRepo.getPolicyAcceptanceForBooking(r.booking.id)
        : null;

      const auditLogs = allAudits.filter(
        (a) => a.cancellation_request_id === r.id || a.booking_id === r.booking_id
      );

      return {
        ...r,
        eligibility,
        acceptance,
        refunds: bookingRefunds,
        auditLogs,
      };
    })
  );

  return {
    success: true,
    metrics,
    requests: enrichedRequests,
    refunds,
    policies,
    hosts,
  };
}

export async function adminMarkRequestUnderReviewAction(params: {
  requestId: string;
  note?: string;
}) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.markRequestUnderReview({
    requestId: params.requestId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    note: params.note,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/admin/cancellations');
  revalidatePath('/account/bookings');
  revalidatePath('/host/bookings');
  const bkId = res.request?.booking_id;
  const bk = bkId ? await repository.getBookingById(bkId) : null;
  realtimeBus.emit({
    domain: 'cancellation',
    action: 'under_review',
    entityId: params.requestId,
    bookingId: bkId,
    customerId: bk?.customer_id || null,
    providerId: bk?.provider_id || null,
  });
  return { success: true, request: res.request };
}

export async function adminAddNoteOrEscalateAction(params: {
  requestId: string;
  action: 'add_note' | 'request_info' | 'escalate';
  note: string;
}) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.addAdminNoteOrEscalate({
    requestId: params.requestId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    action: params.action,
    note: params.note,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/admin/cancellations');
  const bkId = res.request?.booking_id;
  const bk = bkId ? await repository.getBookingById(bkId) : null;
  realtimeBus.emit({
    domain: 'cancellation',
    action: params.action,
    entityId: params.requestId,
    bookingId: bkId,
    customerId: bk?.customer_id || null,
    providerId: bk?.provider_id || null,
  });
  return { success: true, request: res.request };
}

export async function adminRejectCancellationAction(params: {
  requestId: string;
  decisionReason: string;
}) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.rejectCancellationRequest({
    requestId: params.requestId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    decisionReason: params.decisionReason,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/bookings');
  revalidatePath('/account/bookings');
  revalidatePath('/host/bookings');
  const bkId = res.request?.booking_id;
  const bk = bkId ? await repository.getBookingById(bkId) : null;
  realtimeBus.emit({
    domain: 'cancellation',
    action: 'rejected',
    entityId: params.requestId,
    bookingId: bkId,
    customerId: bk?.customer_id || null,
    providerId: bk?.provider_id || null,
  });
  return { success: true, request: res.request };
}

export async function adminApproveCancellationAndRefundAction(params: {
  requestId?: string;
  bookingId?: string;
  decisionReason: string;
  refundMode: 'none' | 'full' | 'partial';
  partialAmount?: number;
  requestTypeOverride?: CancellationRequestType;
}) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.approveCancellationAndRefund({
    requestId: params.requestId,
    bookingId: params.bookingId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    decisionReason: params.decisionReason,
    refundMode: params.refundMode,
    partialAmount: params.partialAmount,
    requestTypeOverride: params.requestTypeOverride,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/bookings');
  revalidatePath('/admin/payments');
  revalidatePath('/account/bookings');
  revalidatePath('/account/payments');
  revalidatePath('/host/bookings');
  repository.invalidateAdminMetricsCache();
  const bkId = res.request?.booking_id || params.bookingId;
  const bk = bkId ? await repository.getBookingById(bkId) : null;
  realtimeBus.emit({
    domain: 'cancellation',
    action: 'approved_and_refunded',
    entityId: res.request?.id || params.requestId || params.bookingId,
    bookingId: bkId,
    spaceId: bk?.space_id,
    customerId: bk?.customer_id || null,
    providerId: bk?.provider_id || null,
    isPublic: true,
  });
  return { success: true, request: res.request, refund: res.refund };
}

export async function adminRetryRefundAction(refundId: string) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.retryFailedRefund({
    refundId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
  });

  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/payments');
  revalidatePath('/account/payments');
  if (res.success) {
    const bkId = res.refund?.booking_id;
    const bk = bkId ? await repository.getBookingById(bkId) : null;
    realtimeBus.emit({
      domain: 'cancellation',
      action: 'refund_retried',
      entityId: refundId,
      bookingId: bkId,
      customerId: bk?.customer_id || null,
      providerId: bk?.provider_id || null,
    });
  }
  return {
    success: res.success,
    refund: res.refund,
    error: res.error,
  };
}

export async function adminReconcileRefundAction(refundId: string) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.reconcileRefundWithProvider({
    refundId,
    adminId: session.user.id,
  });

  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/payments');
  revalidatePath('/account/payments');
  const bkId = res.refund?.booking_id;
  const bk = bkId ? await repository.getBookingById(bkId) : null;
  realtimeBus.emit({
    domain: 'cancellation',
    action: 'refund_reconciled',
    entityId: refundId,
    bookingId: bkId,
    customerId: bk?.customer_id || null,
    providerId: bk?.provider_id || null,
  });
  return res;
}

export async function adminRestrictOrSuspendOwnerAction(params: {
  ownerId: string;
  restrictionStatus: OwnerRestrictionStatus;
  reason: string;
}) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.restrictOrSuspendOwner({
    ownerId: params.ownerId,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    restrictionStatus: params.restrictionStatus,
    reason: params.reason,
  });

  revalidatePath('/admin/cancellations');
  revalidatePath('/admin/hosts');
  revalidatePath('/host');
  realtimeBus.emit({
    domain: 'verification',
    action: 'owner_restriction_updated',
    entityId: params.ownerId,
    providerId: params.ownerId,
    isPublic: true,
    patch: { restrictionStatus: params.restrictionStatus },
  });
  return res;
}

export async function adminCreatePolicyVersionAction(params: {
  name: string;
  description: string;
  policyContent: string;
  policyVersion: string;
  activateImmediately?: boolean;
}) {
  const session = await getServerSession();
  if (!isAuthorizedCancellationAdmin(session) || !session.user) {
    return { error: 'Forbidden: Admin authorization required.' };
  }

  const res = await cancellationRepo.createPolicyVersion({
    ...params,
    adminUserId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
  });

  revalidatePath('/admin/cancellations');
  revalidatePath('/cancellation-refund');
  revalidatePath('/cancellation-policy');
  realtimeBus.emit({
    domain: 'cancellation',
    action: 'policy_version_created',
    isPublic: true,
    patch: { policyVersion: params.policyVersion, activateImmediately: params.activateImmediately },
  });
  return res;
}
