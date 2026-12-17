import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import {
  Booking,
  BookingPolicyAcceptance,
  BookingState,
  CancellationAuditLog,
  CancellationDashboardMetrics,
  CancellationPolicy,
  CancellationRequest,
  CancellationRequestType,
  CancellationStatus,
  DistinctPaymentStatus,
  OwnerRestrictionStatus,
  PaymentOrderRecord,
  PaymentTransactionRecord,
  RefundAuditLog,
  RefundEntity,
  RefundStatus,
} from '@/types/database';
import {
  assertValidBookingStateTransition,
  assertValidCancellationStatusTransition,
  assertValidRefundStatusTransition,
  calculateRefundEligibility,
  resolveBookingState,
  resolvePaymentStatus,
} from './state-machine';
import {
  createRazorpayRefund,
  fetchRazorpayRefund,
  RazorpayFetchFn,
} from './razorpay-gateway';
import { cancellationNotifications } from './cancellation-notifications';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { inrToPaise } from '@/lib/payments/commission-engine';

export const DEFAULT_CANCELLATION_POLICY: CancellationPolicy = {
  id: '00000000-0000-4000-a000-000000000100',
  name: 'ParkBnB Restricted Booking Protection Policy',
  description:
    'Confirmed bookings cannot be freely self-cancelled. Voluntary customer cancellations are generally non-refundable unless approved through exceptional admin review, owner unavailability, or platform/access failure under applicable Indian consumer protection and payment laws.',
  policy_content: [
    '1. Restricted Voluntary Cancellation: Once payment is captured and a booking is confirmed, customers cannot freely cancel confirmed reservations. Voluntary customer cancellations are generally non-refundable under this policy.',
    '2. Exceptional Review Requests: Customers experiencing verified emergencies or exceptional situations may submit a Cancellation Request for administrative review. Submitting a request does not automatically cancel a booking or issue a refund.',
    '3. Owner Unavailability & Access Denial: If a parking owner cannot provide the confirmed space, or if gate access is denied upon arrival, the customer is eligible for a 100% full refund processed to the original payment method via Razorpay after verification.',
    '4. Platform Failures & Duplicate Payments: Platform-side errors, invalid listings, and verified duplicate captures are eligible for full refund reconciliation.',
    '5. Consumer Protection & Payment Compliance: Nothing in this policy overrides mandatory protections under the Consumer Protection Act, 2019 or RBI/Razorpay payment regulations.',
    '6. Refund Timeline: Approved Razorpay refunds are initiated only after authorized backend verification and typically settle to the original UPI, card, or bank source within 5-7 banking business days.',
  ].join('\n'),
  policy_version: 'v1.0.0',
  context: 'standard_parking',
  is_active: true,
  effective_from: '2026-11-21T00:00:00.000Z',
  created_by: null,
  created_at: '2026-11-21T00:00:00.000Z',
  updated_at: '2026-11-21T00:00:00.000Z',
};

/**
 * Process-scoped fallback store used strictly when running automated unit tests
 * or when Supabase is not configured in local dev.
 */
class InMemoryCancellationStore {
  policies = new Map<string, CancellationPolicy>([[DEFAULT_CANCELLATION_POLICY.id, DEFAULT_CANCELLATION_POLICY]]);
  acceptances = new Map<string, BookingPolicyAcceptance>();
  requests = new Map<string, CancellationRequest>();
  refunds = new Map<string, RefundEntity>();
  cancellationAudits: CancellationAuditLog[] = [];
  refundAudits: RefundAuditLog[] = [];
  paymentOrders = new Map<string, PaymentOrderRecord>();
  paymentTransactions = new Map<string, PaymentTransactionRecord>();
}

const globalForCancel = globalThis as unknown as {
  __parkbnbCancellationStore?: InMemoryCancellationStore;
};

function getMemStore(): InMemoryCancellationStore {
  if (!globalForCancel.__parkbnbCancellationStore) {
    globalForCancel.__parkbnbCancellationStore = new InMemoryCancellationStore();
  }
  return globalForCancel.__parkbnbCancellationStore;
}

class CancellationRepository {
  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private getAdminClient() {
    if (!this.isLivePostgres()) return null;
    return getSupabaseServiceRoleClient();
  }

  private isMissingTable(err: any): boolean {
    const code = err?.code || '';
    const msg = String(err?.message || '').toLowerCase();
    return code === 'PGRST205' || code === '42P01' || msg.includes('schema cache') || msg.includes('does not exist');
  }

  // -------------------------------------------------------------
  // 1. CANCELLATION POLICIES (VERSIONED)
  // -------------------------------------------------------------
  async getActivePolicy(context = 'standard_parking'): Promise<CancellationPolicy> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('cancellation_policies')
          .select('*')
          .eq('context', context)
          .eq('is_active', true)
          .order('effective_from', { ascending: false })
          .limit(1)
          .maybeSingle();

        if (!error && data) {
          return data as CancellationPolicy;
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] getActivePolicy notice:', e?.message);
      }
    }

    const mem = getMemStore();
    const active = Array.from(mem.policies.values()).find((p) => p.context === context && p.is_active);
    return active || DEFAULT_CANCELLATION_POLICY;
  }

  async getAllPolicies(): Promise<CancellationPolicy[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('cancellation_policies')
          .select('*')
          .order('created_at', { ascending: false });

        if (!error && data) {
          return data as CancellationPolicy[];
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] getAllPolicies notice:', e?.message);
      }
    }

    return Array.from(getMemStore().policies.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  async createPolicyVersion(params: {
    name: string;
    description: string;
    policyContent: string;
    policyVersion: string;
    context?: string;
    activateImmediately?: boolean;
    adminUserId: string;
    adminEmail?: string;
  }): Promise<{ success: boolean; policy?: CancellationPolicy; error?: string }> {
    const context = params.context || 'standard_parking';
    const activate = params.activateImmediately ?? true;
    const nowIso = new Date().toISOString();
    const policy: CancellationPolicy = {
      id: crypto.randomUUID(),
      name: params.name.trim(),
      description: params.description.trim(),
      policy_content: params.policyContent.trim(),
      policy_version: params.policyVersion.trim(),
      context,
      is_active: activate,
      effective_from: nowIso,
      created_by: ensureValidUuid(params.adminUserId),
      created_at: nowIso,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        if (activate) {
          await supabase
            .from('cancellation_policies')
            .update({ is_active: false, updated_at: nowIso })
            .eq('context', context)
            .eq('is_active', true);
        }

        const { data, error } = await supabase
          .from('cancellation_policies')
          .insert({
            id: policy.id,
            name: policy.name,
            description: policy.description,
            policy_content: policy.policy_content,
            policy_version: policy.policy_version,
            context: policy.context,
            is_active: policy.is_active,
            effective_from: policy.effective_from,
            created_by: policy.created_by,
          })
          .select()
          .single();

        if (error) {
          return { success: false, error: error.message };
        }

        await repository.recordAuditLog({
          operator_email: params.adminEmail || params.adminUserId,
          action: 'CANCELLATION_POLICY_VERSION_CREATED',
          category: 'settings',
          target_id: policy.id,
          target_name: policy.policy_version,
          details: `Created policy version ${policy.policy_version} (active=${activate})`,
        });

        return { success: true, policy: data as CancellationPolicy };
      } catch (e: any) {
        return { success: false, error: e?.message || 'Failed to save policy version.' };
      }
    }

    const mem = getMemStore();
    for (const existing of mem.policies.values()) {
      if (existing.policy_version === policy.policy_version) {
        return { success: false, error: `Policy version ${policy.policy_version} already exists.` };
      }
      if (activate && existing.context === context && existing.is_active) {
        mem.policies.set(existing.id, { ...existing, is_active: false, updated_at: nowIso });
      }
    }
    mem.policies.set(policy.id, policy);
    return { success: true, policy };
  }

  // -------------------------------------------------------------
  // 2. PRE-PAYMENT POLICY ACCEPTANCE EVIDENCE
  // -------------------------------------------------------------
  async recordPolicyAcceptance(params: {
    bookingId: string;
    userId: string;
    policyId?: string;
    policyVersion?: string;
    accepted: boolean;
    checkoutSessionRef?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
    bookingSnapshot?: Record<string, unknown>;
  }): Promise<{ success: boolean; acceptance?: BookingPolicyAcceptance; error?: string }> {
    if (!params.accepted) {
      return {
        success: false,
        error: 'You must explicitly accept the cancellation and booking protection policy before proceeding to payment.',
      };
    }

    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { success: false, error: 'Booking reservation not found.' };
    }
    if (booking.customer_id !== params.userId) {
      return { success: false, error: 'Unauthorized: You do not own this reservation.' };
    }

    const activePolicy = await this.getActivePolicy('standard_parking');
    const resolvedPolicyId = params.policyId || activePolicy.id;
    const resolvedVersion = params.policyVersion || activePolicy.policy_version;
    const nowIso = new Date().toISOString();

    const record: BookingPolicyAcceptance = {
      id: crypto.randomUUID(),
      booking_id: params.bookingId,
      checkout_session_ref: params.checkoutSessionRef || booking.booking_reference,
      user_id: params.userId,
      policy_id: resolvedPolicyId,
      policy_version: resolvedVersion,
      accepted: true,
      accepted_at: nowIso,
      ip_address: params.ipAddress || null,
      user_agent: params.userAgent ? params.userAgent.slice(0, 240) : null,
      booking_snapshot: params.bookingSnapshot || {
        booking_reference: booking.booking_reference,
        space_id: booking.space_id,
        start_time: booking.start_time,
        end_time: booking.end_time,
        total_hours: booking.total_hours,
        total_amount: booking.total_amount,
      },
      created_at: nowIso,
    };

    const mem = getMemStore();
    mem.acceptances.set(`${params.bookingId}:${params.userId}`, record);

    // Update booking snapshot fields in memory store
    getLocalStore().updateBookingFields(params.bookingId, {
      accepted_policy_id: resolvedPolicyId,
      accepted_policy_version: resolvedVersion,
      policy_accepted_at: nowIso,
    });

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const validBookingId = ensureValidUuid(params.bookingId);
        const validUserId = ensureValidUuid(params.userId);
        const validPolicyId = ensureValidUuid(resolvedPolicyId);

        // Verify policy exists if using custom ID
        const { data: policyRow } = await supabase
          .from('cancellation_policies')
          .select('id, policy_version')
          .eq('id', validPolicyId)
          .maybeSingle();

        const dbPolicyId = policyRow?.id || activePolicy.id;
        const dbPolicyVersion = policyRow?.policy_version || activePolicy.policy_version;

        const { data: savedRow, error: accErr } = await supabase
          .from('booking_policy_acceptances')
          .upsert(
            {
              id: record.id,
              booking_id: validBookingId,
              checkout_session_ref: record.checkout_session_ref,
              user_id: validUserId,
              policy_id: dbPolicyId,
              policy_version: dbPolicyVersion,
              accepted: true,
              accepted_at: nowIso,
              ip_address: record.ip_address,
              user_agent: record.user_agent,
              booking_snapshot: record.booking_snapshot,
            },
            { onConflict: 'booking_id,user_id,policy_id' }
          )
          .select()
          .single();

        if (accErr && !this.isMissingTable(accErr)) {
          return { success: false, error: `Failed to record policy acceptance: ${accErr.message}` };
        }

        await supabase
          .from('bookings')
          .update({
            accepted_policy_id: dbPolicyId,
            accepted_policy_version: dbPolicyVersion,
            policy_accepted_at: nowIso,
            updated_at: nowIso,
          })
          .eq('id', validBookingId);

        if (savedRow) {
          return { success: true, acceptance: savedRow as BookingPolicyAcceptance };
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] recordPolicyAcceptance error:', e?.message);
      }
    }

    return { success: true, acceptance: record };
  }

  async getPolicyAcceptanceForBooking(
    bookingId: string,
    userId?: string
  ): Promise<BookingPolicyAcceptance | null> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('booking_policy_acceptances')
          .select('*')
          .eq('booking_id', ensureValidUuid(bookingId))
          .eq('accepted', true)
          .order('accepted_at', { ascending: false })
          .limit(1);

        if (userId) {
          query = query.eq('user_id', ensureValidUuid(userId));
        }

        const { data, error } = await query.maybeSingle();
        if (!error && data) {
          return data as BookingPolicyAcceptance;
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] getPolicyAcceptanceForBooking error:', e?.message);
      }
    }

    const mem = getMemStore();
    for (const acc of mem.acceptances.values()) {
      if (acc.booking_id === bookingId && acc.accepted && (!userId || acc.user_id === userId)) {
        return acc;
      }
    }

    const booking = getLocalStore().getBookingById(bookingId);
    if (booking?.policy_accepted_at && booking?.accepted_policy_version) {
      return {
        id: 'mem-' + bookingId,
        booking_id: bookingId,
        user_id: booking.customer_id,
        policy_id: booking.accepted_policy_id || DEFAULT_CANCELLATION_POLICY.id,
        policy_version: booking.accepted_policy_version,
        accepted: true,
        accepted_at: booking.policy_accepted_at,
        created_at: booking.policy_accepted_at,
      };
    }

    return null;
  }

  // -------------------------------------------------------------
  // 3. PAYMENT ORDERS, TRANSACTIONS & DUPLICATE DETECTION
  // -------------------------------------------------------------
  async recordPaymentOrder(order: {
    bookingId: string;
    razorpayOrderId: string;
    amount: number;
    receiptNumber: string;
    status?: 'created' | 'authorized' | 'captured' | 'failed';
  }): Promise<PaymentOrderRecord> {
    const nowIso = new Date().toISOString();
    const record: PaymentOrderRecord = {
      id: crypto.randomUUID(),
      booking_id: order.bookingId,
      razorpay_order_id: order.razorpayOrderId,
      amount: order.amount,
      currency: 'INR',
      status: order.status || 'created',
      receipt_number: order.receiptNumber,
      created_at: nowIso,
    };

    getMemStore().paymentOrders.set(order.razorpayOrderId, record);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('payment_orders')
          .upsert(
            {
              id: record.id,
              booking_id: ensureValidUuid(order.bookingId),
              razorpay_order_id: order.razorpayOrderId,
              amount: order.amount,
              currency: 'INR',
              status: record.status,
              receipt_number: order.receiptNumber,
            },
            { onConflict: 'razorpay_order_id' }
          )
          .select()
          .single();
        if (!error && data) {
          return data as PaymentOrderRecord;
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] recordPaymentOrder error:', e?.message);
      }
    }
    return record;
  }

  async getPaymentOrderByRazorpayOrderId(razorpayOrderId: string): Promise<PaymentOrderRecord | null> {
    const mem = getMemStore().paymentOrders.get(razorpayOrderId);
    if (mem) return mem;
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('payment_orders')
          .select('*')
          .eq('razorpay_order_id', razorpayOrderId)
          .maybeSingle();
        if (!error && data) return data as PaymentOrderRecord;
      } catch {}
    }
    return null;
  }

  async recordCapturedPaymentTransaction(params: {
    bookingId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
    amount: number;
    method?: string;
  }): Promise<{
    transaction: PaymentTransactionRecord;
    isDuplicatePaymentForBooking: boolean;
    alreadyRecordedPaymentId: boolean;
  }> {
    const mem = getMemStore();
    const existingByPaymentId = mem.paymentTransactions.get(params.razorpayPaymentId);

    // Check live DB first for duplicate payment_id or second capture for same booking
    const supabase = this.getAdminClient();
    let orderUuid: string | null = null;
    let hasDifferentPriorCapture = false;

    if (supabase) {
      try {
        const { data: existingTx } = await supabase
          .from('payment_transactions')
          .select('*')
          .eq('razorpay_payment_id', params.razorpayPaymentId)
          .maybeSingle();

        if (existingTx) {
          return {
            transaction: existingTx as PaymentTransactionRecord,
            isDuplicatePaymentForBooking: Boolean((existingTx as any).is_duplicate),
            alreadyRecordedPaymentId: true,
          };
        }

        const { data: priorCapturedForBooking } = await supabase
          .from('payment_transactions')
          .select('*')
          .eq('booking_id', ensureValidUuid(params.bookingId))
          .eq('status', 'captured')
          .neq('razorpay_payment_id', params.razorpayPaymentId);

        hasDifferentPriorCapture = Boolean(priorCapturedForBooking && priorCapturedForBooking.length > 0);

        const { data: ord } = await supabase
          .from('payment_orders')
          .select('id')
          .eq('razorpay_order_id', params.razorpayOrderId)
          .maybeSingle();

        if (ord?.id) {
          orderUuid = ord.id;
          await supabase.from('payment_orders').update({ status: 'captured' }).eq('id', ord.id);
        } else {
          const createdOrder = await this.recordPaymentOrder({
            bookingId: params.bookingId,
            razorpayOrderId: params.razorpayOrderId,
            amount: params.amount,
            receiptNumber: `rcpt_${params.bookingId.slice(0, 8)}`,
            status: 'captured',
          });
          orderUuid = createdOrder.id;
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] recordCapturedPaymentTransaction lookup error:', e?.message);
      }
    } else {
      if (existingByPaymentId) {
        return {
          transaction: existingByPaymentId,
          isDuplicatePaymentForBooking: Boolean(existingByPaymentId.is_duplicate),
          alreadyRecordedPaymentId: true,
        };
      }
      hasDifferentPriorCapture = Array.from(mem.paymentTransactions.values()).some(
        (tx) =>
          tx.booking_id === params.bookingId &&
          tx.status === 'captured' &&
          tx.razorpay_payment_id !== params.razorpayPaymentId
      );
      const ord = mem.paymentOrders.get(params.razorpayOrderId);
      if (ord) {
        ord.status = 'captured';
        orderUuid = ord.id;
      } else {
        const createdOrder = await this.recordPaymentOrder({
          bookingId: params.bookingId,
          razorpayOrderId: params.razorpayOrderId,
          amount: params.amount,
          receiptNumber: `rcpt_${params.bookingId.slice(0, 8)}`,
          status: 'captured',
        });
        orderUuid = createdOrder.id;
      }
    }

    const nowIso = new Date().toISOString();
    const tx: PaymentTransactionRecord = {
      id: crypto.randomUUID(),
      order_id: orderUuid || crypto.randomUUID(),
      booking_id: params.bookingId,
      razorpay_payment_id: params.razorpayPaymentId,
      razorpay_order_id: params.razorpayOrderId,
      razorpay_signature: params.razorpaySignature,
      amount: params.amount,
      currency: 'INR',
      refunded_amount: 0,
      is_duplicate: hasDifferentPriorCapture,
      method: params.method || 'razorpay',
      status: 'captured',
      captured_at: nowIso,
    };

    mem.paymentTransactions.set(params.razorpayPaymentId, tx);

    if (supabase) {
      try {
        const { data: inserted, error: insErr } = await supabase
          .from('payment_transactions')
          .insert({
            id: tx.id,
            order_id: tx.order_id,
            booking_id: ensureValidUuid(params.bookingId),
            razorpay_payment_id: params.razorpayPaymentId,
            razorpay_order_id: params.razorpayOrderId,
            razorpay_signature: params.razorpaySignature,
            amount: params.amount,
            currency: 'INR',
            refunded_amount: 0,
            is_duplicate: hasDifferentPriorCapture,
            method: tx.method,
            status: 'captured',
            captured_at: nowIso,
          })
          .select()
          .single();

        if (!insErr && inserted) {
          return {
            transaction: inserted as PaymentTransactionRecord,
            isDuplicatePaymentForBooking: hasDifferentPriorCapture,
            alreadyRecordedPaymentId: false,
          };
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] insert payment_transaction error:', e?.message);
      }
    }

    return {
      transaction: tx,
      isDuplicatePaymentForBooking: hasDifferentPriorCapture,
      alreadyRecordedPaymentId: false,
    };
  }

  async getPrimaryCapturedPaymentForBooking(bookingId: string): Promise<PaymentTransactionRecord | null> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data } = await supabase
          .from('payment_transactions')
          .select('*')
          .eq('booking_id', ensureValidUuid(bookingId))
          .in('status', ['captured', 'partially_refunded', 'authorized'])
          .eq('is_duplicate', false)
          .order('captured_at', { ascending: true })
          .limit(1)
          .maybeSingle();

        if (data) return data as PaymentTransactionRecord;
      } catch {}
    }

    return (
      Array.from(getMemStore().paymentTransactions.values()).find(
        (tx) =>
          tx.booking_id === bookingId &&
          ['captured', 'partially_refunded', 'authorized'].includes(tx.status) &&
          !tx.is_duplicate
      ) || null
    );
  }

  // -------------------------------------------------------------
  // 4. AUDIT HELPERS (APPEND-ONLY)
  // -------------------------------------------------------------
  async recordCancellationAudit(entry: Omit<CancellationAuditLog, 'id' | 'created_at'>): Promise<void> {
    const record: CancellationAuditLog = {
      id: crypto.randomUUID(),
      ...entry,
      created_at: new Date().toISOString(),
    };
    getMemStore().cancellationAudits.unshift(record);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('cancellation_audit_logs').insert({
          id: record.id,
          booking_id: ensureValidUuid(record.booking_id),
          cancellation_request_id: record.cancellation_request_id ? ensureValidUuid(record.cancellation_request_id) : null,
          actor_user_id: record.actor_user_id ? ensureValidUuid(record.actor_user_id) : null,
          actor_role: record.actor_role,
          action: record.action,
          previous_status: record.previous_status || null,
          new_status: record.new_status || null,
          reason: record.reason || null,
          metadata: record.metadata || {},
        });
      } catch (e: any) {
        console.warn('[CancellationRepo] recordCancellationAudit error:', e?.message);
      }
    }
  }

  async recordRefundAudit(entry: Omit<RefundAuditLog, 'id' | 'created_at'>): Promise<void> {
    const record: RefundAuditLog = {
      id: crypto.randomUUID(),
      ...entry,
      created_at: new Date().toISOString(),
    };
    getMemStore().refundAudits.unshift(record);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('refund_audit_logs').insert({
          id: record.id,
          refund_id: ensureValidUuid(record.refund_id),
          actor_user_id: record.actor_user_id ? ensureValidUuid(record.actor_user_id) : null,
          actor_role: record.actor_role,
          action: record.action,
          previous_status: record.previous_status || null,
          new_status: record.new_status || null,
          provider_reference: record.provider_reference || null,
          metadata: record.metadata || {},
        });
      } catch (e: any) {
        console.warn('[CancellationRepo] recordRefundAudit error:', e?.message);
      }
    }
  }

  // -------------------------------------------------------------
  // 5. CANCELLATION REQUEST SUBMISSION (CUSTOMER & OWNER)
  // -------------------------------------------------------------
  async submitCancellationRequest(params: {
    bookingId: string;
    actorUserId: string;
    requesterRole: 'customer' | 'provider' | 'admin';
    requestType: CancellationRequestType;
    reason: string;
    description?: string;
  }): Promise<{ success: boolean; request?: CancellationRequest; error?: string }> {
    const cleanReason = (params.reason || '').trim();
    if (cleanReason.length < 3) {
      return { success: false, error: 'Please select or provide a clear cancellation reason.' };
    }

    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { success: false, error: 'Booking reservation not found.' };
    }

    if (params.requesterRole === 'customer' && booking.customer_id !== params.actorUserId) {
      return { success: false, error: 'Forbidden: You can only submit cancellation requests for your own bookings.' };
    }
    if (params.requesterRole === 'provider' && booking.provider_id !== params.actorUserId) {
      return { success: false, error: 'Forbidden: You can only report unavailability for your own parking listings.' };
    }

    const currentBookingState = resolveBookingState(booking);
    if (currentBookingState === 'cancelled') {
      return { success: false, error: 'This booking is already cancelled.' };
    }
    if (currentBookingState === 'pending_payment') {
      return { success: false, error: 'Unpaid hold bookings cannot enter cancellation review. Cancel the hold directly.' };
    }

    // Check for existing active cancellation request
    const existingList = await this.getCancellationRequests({ bookingId: params.bookingId });
    const existingActive = existingList.find((r) => r.status === 'submitted' || r.status === 'under_review');
    if (existingActive) {
      return {
        success: false,
        error: `A cancellation request (${existingActive.status.replace(/_/g, ' ')}) is already active for this booking.`,
      };
    }

    try {
      assertValidBookingStateTransition(currentBookingState, 'cancellation_requested');
    } catch (e: any) {
      return { success: false, error: e.message };
    }

    const nowIso = new Date().toISOString();
    const request: CancellationRequest = {
      id: crypto.randomUUID(),
      booking_id: booking.id,
      requested_by: params.actorUserId,
      requester_role: params.requesterRole,
      request_type: params.requestType,
      reason: cleanReason,
      description: params.description?.trim() || null,
      status: 'submitted',
      escalated: params.requestType === 'owner_unavailable' || params.requestType === 'safety_issue',
      escalated_at:
        params.requestType === 'owner_unavailable' || params.requestType === 'safety_issue' ? nowIso : null,
      created_at: nowIso,
      updated_at: nowIso,
      booking,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data: inserted, error: insErr } = await supabase
          .from('cancellation_requests')
          .insert({
            id: request.id,
            booking_id: ensureValidUuid(booking.id),
            requested_by: ensureValidUuid(params.actorUserId),
            requester_role: params.requesterRole,
            request_type: params.requestType,
            reason: request.reason,
            description: request.description,
            status: 'submitted',
            escalated: request.escalated,
            escalated_at: request.escalated_at,
          })
          .select()
          .single();

        if (insErr) {
          return { success: false, error: `Failed to submit cancellation request: ${insErr.message}` };
        }
        Object.assign(request, inserted);

        await supabase
          .from('bookings')
          .update({
            booking_state: 'cancellation_requested',
            cancellation_status: 'submitted',
            updated_at: nowIso,
          })
          .eq('id', ensureValidUuid(booking.id));
      } catch (e: any) {
        return { success: false, error: e?.message || 'Database error submitting cancellation request.' };
      }
    }

    getMemStore().requests.set(request.id, request);
    getLocalStore().updateBookingFields(booking.id, {
      booking_state: 'cancellation_requested',
      cancellation_status: 'submitted',
    });

    await this.recordCancellationAudit({
      booking_id: booking.id,
      cancellation_request_id: request.id,
      actor_user_id: params.actorUserId,
      actor_role: params.requesterRole,
      action:
        params.requestType === 'owner_unavailable'
          ? 'OWNER_UNAVAILABLE_REPORTED'
          : 'CANCELLATION_REQUEST_SUBMITTED',
      previous_status: currentBookingState,
      new_status: 'cancellation_requested',
      reason: cleanReason,
      metadata: {
        request_type: params.requestType,
        description: request.description,
      },
    });

    await repository.recordAuditLog({
      operator_email: `${params.requesterRole}:${params.actorUserId}`,
      action:
        params.requestType === 'owner_unavailable'
          ? 'OWNER_PARKING_UNAVAILABLE_REPORTED'
          : 'CUSTOMER_CANCELLATION_REQUESTED',
      category: 'booking',
      target_id: booking.id,
      target_name: booking.booking_reference,
      details: `${params.requesterRole} submitted ${params.requestType}: ${cleanReason}`,
    });

    // Notify via Supabase-only notification pipeline
    if (params.requestType === 'owner_unavailable') {
      const stats = await this.getOwnerCancellationStats(booking.provider_id);
      await cancellationNotifications.onOwnerUnavailableSubmitted({
        bookingId: booking.id,
        bookingReference: booking.booking_reference,
        customerId: booking.customer_id,
        ownerId: booking.provider_id,
        requestId: request.id,
        reason: cleanReason,
        ownerCancellationCount: stats.totalOwnerReports,
      });
    } else {
      await cancellationNotifications.onCustomerRequestSubmitted({
        bookingId: booking.id,
        bookingReference: booking.booking_reference,
        customerId: booking.customer_id,
        requestId: request.id,
        reason: cleanReason,
      });
    }

    return { success: true, request };
  }

  async withdrawCustomerCancellationRequest(params: {
    requestId: string;
    customerId: string;
  }): Promise<{ success: boolean; request?: CancellationRequest; error?: string }> {
    const req = await this.getCancellationRequestById(params.requestId);
    if (!req) {
      return { success: false, error: 'Cancellation request not found.' };
    }
    if (req.requested_by !== params.customerId || req.requester_role !== 'customer') {
      return { success: false, error: 'Forbidden: You can only withdraw your own cancellation request.' };
    }

    try {
      assertValidCancellationStatusTransition(req.status, 'cancelled_by_customer');
    } catch (e: any) {
      return { success: false, error: e.message };
    }

    const nowIso = new Date().toISOString();
    const updated: CancellationRequest = {
      ...req,
      status: 'cancelled_by_customer',
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('cancellation_requests')
        .update({ status: 'cancelled_by_customer', updated_at: nowIso })
        .eq('id', ensureValidUuid(req.id));
      await supabase
        .from('bookings')
        .update({
          booking_state: 'confirmed',
          cancellation_status: 'cancelled_by_customer',
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(req.booking_id));
    }

    getMemStore().requests.set(req.id, updated);
    getLocalStore().updateBookingFields(req.booking_id, {
      booking_state: 'confirmed',
      cancellation_status: 'cancelled_by_customer',
    });

    await this.recordCancellationAudit({
      booking_id: req.booking_id,
      cancellation_request_id: req.id,
      actor_user_id: params.customerId,
      actor_role: 'customer',
      action: 'CANCELLATION_REQUEST_WITHDRAWN',
      previous_status: req.status,
      new_status: 'cancelled_by_customer',
      reason: 'Customer withdrew cancellation request; booking remains confirmed.',
    });

    return { success: true, request: updated };
  }

  // -------------------------------------------------------------
  // 6. QUERY METHODS (CUSTOMER, OWNER, ADMIN)
  // -------------------------------------------------------------
  async getCancellationRequests(filters?: {
    bookingId?: string;
    customerId?: string;
    ownerId?: string;
    requestType?: CancellationRequestType | 'all';
    status?: CancellationStatus | 'all';
    search?: string;
    dateFrom?: string;
    dateTo?: string;
  }): Promise<CancellationRequest[]> {
    let list: CancellationRequest[] = [];
    const supabase = this.getAdminClient();

    if (supabase) {
      try {
        let query = supabase
          .from('cancellation_requests')
          .select('*')
          .order('created_at', { ascending: false });

        if (filters?.bookingId) {
          query = query.eq('booking_id', ensureValidUuid(filters.bookingId));
        }
        if (filters?.requestType && filters.requestType !== 'all') {
          query = query.eq('request_type', filters.requestType);
        }
        if (filters?.status && filters.status !== 'all') {
          query = query.eq('status', filters.status);
        }
        if (filters?.dateFrom) {
          query = query.gte('created_at', filters.dateFrom);
        }
        if (filters?.dateTo) {
          query = query.lte('created_at', filters.dateTo);
        }

        const { data, error } = await query;
        if (!error && data) {
          const allBookings = await repository.getAllBookings(500);
          const bookingMap = new Map(allBookings.map((b) => [b.id, b]));
          list = (data as CancellationRequest[]).map((r) => ({
            ...r,
            booking: bookingMap.get(r.booking_id),
          }));
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] getCancellationRequests error:', e?.message);
      }
    } else {
      list = Array.from(getMemStore().requests.values()).map((r) => ({
        ...r,
        booking: getLocalStore().getBookingById(r.booking_id) || r.booking,
      }));
    }

    return list
      .filter((r) => {
        if (filters?.bookingId && r.booking_id !== filters.bookingId) return false;
        if (filters?.customerId && r.booking?.customer_id !== filters.customerId) return false;
        if (filters?.ownerId && r.booking?.provider_id !== filters.ownerId) return false;
        if (filters?.requestType && filters.requestType !== 'all' && r.request_type !== filters.requestType)
          return false;
        if (filters?.status && filters.status !== 'all' && r.status !== filters.status) return false;
        if (filters?.dateFrom && new Date(r.created_at) < new Date(filters.dateFrom)) return false;
        if (filters?.dateTo && new Date(r.created_at) > new Date(filters.dateTo)) return false;
        if (filters?.search && filters.search.trim()) {
          const q = filters.search.trim().toLowerCase();
          const refMatch = r.booking?.booking_reference?.toLowerCase().includes(q);
          const idMatch = r.booking_id.toLowerCase().includes(q) || r.id.toLowerCase().includes(q);
          const custMatch =
            r.booking?.customer_public_id?.toLowerCase().includes(q) ||
            r.booking?.customer_display_name?.toLowerCase().includes(q);
          const ownerMatch = r.booking?.owner_public_id?.toLowerCase().includes(q);
          const reasonMatch = r.reason.toLowerCase().includes(q);
          if (!refMatch && !idMatch && !custMatch && !ownerMatch && !reasonMatch) return false;
        }
        return true;
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async getCancellationRequestById(requestId: string): Promise<CancellationRequest | null> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('cancellation_requests')
          .select('*')
          .eq('id', ensureValidUuid(requestId))
          .maybeSingle();
        if (!error && data) {
          const booking = await repository.getBookingById((data as CancellationRequest).booking_id);
          return { ...(data as CancellationRequest), booking: booking || undefined };
        }
      } catch {}
    }

    const memReq = getMemStore().requests.get(requestId);
    if (!memReq) return null;
    const booking = (await repository.getBookingById(memReq.booking_id)) || memReq.booking;
    return { ...memReq, booking };
  }

  async getRefunds(filters?: {
    bookingId?: string;
    customerId?: string;
    status?: RefundStatus | 'all';
  }): Promise<RefundEntity[]> {
    let list: RefundEntity[] = [];
    const supabase = this.getAdminClient();

    if (supabase) {
      try {
        let query = supabase.from('refunds').select('*').order('created_at', { ascending: false });
        if (filters?.bookingId) {
          query = query.eq('booking_id', ensureValidUuid(filters.bookingId));
        }
        if (filters?.status && filters.status !== 'all') {
          query = query.eq('status', filters.status);
        }
        const { data, error } = await query;
        if (!error && data) {
          const allBookings = await repository.getAllBookings(500);
          const bookingMap = new Map(allBookings.map((b) => [b.id, b]));
          list = (data as RefundEntity[]).map((ref) => ({
            ...ref,
            booking: bookingMap.get(ref.booking_id),
          }));
        }
      } catch (e: any) {
        console.warn('[CancellationRepo] getRefunds error:', e?.message);
      }
    } else {
      list = Array.from(getMemStore().refunds.values()).map((ref) => ({
        ...ref,
        booking: getLocalStore().getBookingById(ref.booking_id) || ref.booking,
      }));
    }

    return list
      .filter((r) => {
        if (filters?.bookingId && r.booking_id !== filters.bookingId) return false;
        if (filters?.customerId && r.booking?.customer_id !== filters.customerId) return false;
        if (filters?.status && filters.status !== 'all' && r.status !== filters.status) return false;
        return true;
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  async getRefundById(refundId: string): Promise<RefundEntity | null> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('refunds')
          .select('*')
          .eq('id', ensureValidUuid(refundId))
          .maybeSingle();
        if (!error && data) {
          const booking = await repository.getBookingById((data as RefundEntity).booking_id);
          return { ...(data as RefundEntity), booking: booking || undefined };
        }
      } catch {}
    }

    const memRef = getMemStore().refunds.get(refundId);
    if (!memRef) return null;
    const booking = (await repository.getBookingById(memRef.booking_id)) || memRef.booking;
    return { ...memRef, booking };
  }

  async getCancellationAuditLogs(bookingId?: string): Promise<CancellationAuditLog[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('cancellation_audit_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(200);
        if (bookingId) {
          query = query.eq('booking_id', ensureValidUuid(bookingId));
        }
        const { data, error } = await query;
        if (!error && data) return data as CancellationAuditLog[];
      } catch {}
    }

    return getMemStore().cancellationAudits.filter((a) => !bookingId || a.booking_id === bookingId);
  }

  async getRefundAuditLogs(refundId?: string): Promise<RefundAuditLog[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('refund_audit_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(200);
        if (refundId) {
          query = query.eq('refund_id', ensureValidUuid(refundId));
        }
        const { data, error } = await query;
        if (!error && data) return data as RefundAuditLog[];
      } catch {}
    }

    return getMemStore().refundAudits.filter((a) => !refundId || a.refund_id === refundId);
  }

  async getOwnerCancellationStats(ownerId: string): Promise<{
    totalBookings: number;
    totalOwnerReports: number;
    approvedOwnerCancellations: number;
    ownerCancellationRate: number;
    restrictionStatus: OwnerRestrictionStatus;
    restrictionReason?: string | null;
  }> {
    const [ownerBookings, ownerRequests, provider] = await Promise.all([
      repository.getBookingsByProvider(ownerId),
      this.getCancellationRequests({ ownerId }),
      repository.getProviderProfile(ownerId),
    ]);

    const confirmedOrDone = ownerBookings.filter((b) =>
      ['confirmed', 'active', 'completed', 'cancelled_by_provider', 'cancelled_by_admin'].includes(b.status)
    );
    const ownerReports = ownerRequests.filter((r) => r.request_type === 'owner_unavailable');
    const approvedOwnerCancels = ownerReports.filter(
      (r) => r.status === 'approved' || r.status === 'completed'
    ).length;
    const totalCount = Math.max(confirmedOrDone.length, ownerReports.length);
    const rate = totalCount > 0 ? Math.round((ownerReports.length / totalCount) * 1000) / 10 : 0;

    return {
      totalBookings: confirmedOrDone.length,
      totalOwnerReports: ownerReports.length,
      approvedOwnerCancellations: approvedOwnerCancels,
      ownerCancellationRate: rate,
      restrictionStatus: provider?.booking_restriction_status || 'none',
      restrictionReason: provider?.restriction_reason || null,
    };
  }

  async getCancellationDashboardMetrics(): Promise<CancellationDashboardMetrics> {
    const [requests, refunds, allBookings] = await Promise.all([
      this.getCancellationRequests(),
      this.getRefunds(),
      repository.getAllBookings(500),
    ]);

    const ownerReports = requests.filter((r) => r.request_type === 'owner_unavailable');
    const confirmedScope = allBookings.filter((b) =>
      ['confirmed', 'active', 'completed', 'cancelled_by_customer', 'cancelled_by_provider', 'cancelled_by_admin'].includes(
        b.status
      )
    );

    const ownerCancellationRate =
      confirmedScope.length > 0
        ? Math.round((ownerReports.length / confirmedScope.length) * 1000) / 10
        : 0;

    return {
      totalRequests: requests.length,
      pendingCustomerRequests: requests.filter(
        (r) => r.request_type === 'customer_request' && (r.status === 'submitted' || r.status === 'under_review')
      ).length,
      pendingOwnerRequests: requests.filter(
        (r) => r.request_type === 'owner_unavailable' && (r.status === 'submitted' || r.status === 'under_review')
      ).length,
      approvedCancellations: requests.filter((r) => r.status === 'approved' || r.status === 'completed').length,
      rejectedRequests: requests.filter((r) => r.status === 'rejected').length,
      refundsPending: refunds.filter((f) => f.status === 'pending' || f.status === 'approved').length,
      refundsProcessing: refunds.filter((f) => f.status === 'processing' || f.status === 'retry_pending').length,
      refundsCompleted: refunds.filter((f) => f.status === 'completed').length,
      failedRefunds: refunds.filter((f) => f.status === 'failed' || f.status === 'manual_review').length,
      ownerCancellationRate,
    };
  }

  // -------------------------------------------------------------
  // 7. ADMIN REVIEW, APPROVAL, REJECTION & REFUND EXECUTION
  // -------------------------------------------------------------
  async markRequestUnderReview(params: {
    requestId: string;
    adminId: string;
    adminEmail: string;
    note?: string;
  }): Promise<{ success: boolean; request?: CancellationRequest; error?: string }> {
    const req = await this.getCancellationRequestById(params.requestId);
    if (!req) return { success: false, error: 'Cancellation request not found.' };

    try {
      assertValidCancellationStatusTransition(req.status, 'under_review');
    } catch (e: any) {
      return { success: false, error: e.message };
    }

    const nowIso = new Date().toISOString();
    const updated: CancellationRequest = {
      ...req,
      status: 'under_review',
      admin_reviewed_by: params.adminId,
      internal_notes: params.note ? `${req.internal_notes ? req.internal_notes + '\n' : ''}[Review] ${params.note}` : req.internal_notes,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('cancellation_requests')
        .update({
          status: 'under_review',
          admin_reviewed_by: ensureValidUuid(params.adminId),
          internal_notes: updated.internal_notes,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(req.id));
      await supabase
        .from('bookings')
        .update({
          booking_state: 'cancellation_under_review',
          cancellation_status: 'under_review',
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(req.booking_id));
    }

    getMemStore().requests.set(req.id, updated);
    getLocalStore().updateBookingFields(req.booking_id, {
      booking_state: 'cancellation_under_review',
      cancellation_status: 'under_review',
    });

    await this.recordCancellationAudit({
      booking_id: req.booking_id,
      cancellation_request_id: req.id,
      actor_user_id: params.adminId,
      actor_role: 'admin',
      action: 'CANCELLATION_MARKED_UNDER_REVIEW',
      previous_status: req.status,
      new_status: 'under_review',
      reason: params.note || 'Moved to active admin review',
    });

    if (req.booking) {
      await cancellationNotifications.onRequestUnderReview({
        bookingId: req.booking.id,
        bookingReference: req.booking.booking_reference,
        customerId: req.booking.customer_id,
        ownerId: req.booking.provider_id,
        requestId: req.id,
        requesterRole: req.requester_role,
      });
    }

    return { success: true, request: updated };
  }

  async addAdminNoteOrEscalate(params: {
    requestId: string;
    adminId: string;
    adminEmail: string;
    action: 'add_note' | 'request_info' | 'escalate';
    note: string;
  }): Promise<{ success: boolean; request?: CancellationRequest; error?: string }> {
    const cleanNote = (params.note || '').trim();
    if (cleanNote.length < 3) {
      return { success: false, error: 'Please enter a note or message (minimum 3 characters).' };
    }

    const req = await this.getCancellationRequestById(params.requestId);
    if (!req) return { success: false, error: 'Cancellation request not found.' };

    const nowIso = new Date().toISOString();
    const prefix =
      params.action === 'escalate' ? '[ESCALATED]' : params.action === 'request_info' ? '[INFO REQUESTED]' : '[NOTE]';
    const nextNotes = `${req.internal_notes ? req.internal_notes + '\n' : ''}${prefix} (${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}): ${cleanNote}`;

    const updated: CancellationRequest = {
      ...req,
      internal_notes: nextNotes,
      escalated: params.action === 'escalate' ? true : req.escalated,
      escalated_at: params.action === 'escalate' ? nowIso : req.escalated_at,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('cancellation_requests')
        .update({
          internal_notes: nextNotes,
          escalated: updated.escalated,
          escalated_at: updated.escalated_at,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(req.id));
    }

    getMemStore().requests.set(req.id, updated);

    await this.recordCancellationAudit({
      booking_id: req.booking_id,
      cancellation_request_id: req.id,
      actor_user_id: params.adminId,
      actor_role: 'admin',
      action:
        params.action === 'escalate'
          ? 'CANCELLATION_ESCALATED'
          : params.action === 'request_info'
            ? 'ADMIN_REQUESTED_INFO'
            : 'ADMIN_INTERNAL_NOTE_ADDED',
      previous_status: req.status,
      new_status: req.status,
      reason: cleanNote,
    });

    if (params.action === 'request_info' && req.booking) {
      await notificationService.sendNotification({
        userId: req.requested_by,
        recipientRole: req.requester_role === 'provider' ? 'provider' : 'customer',
        eventType: 'CANCELLATION_UNDER_REVIEW',
        title: `Information Requested (${req.booking.booking_reference})`,
        message: `ParkBnB Support requested additional information for your cancellation request: ${cleanNote}`,
        bookingId: req.booking.id,
        link: req.requester_role === 'provider' ? '/host/bookings' : `/account/bookings/${req.booking.id}`,
        idempotencyKey: `req_info:${req.id}:${Date.now()}`,
        skipPush: req.booking.source === 'quick_book' || req.booking.booking_type === 'instant',
      });
    }

    return { success: true, request: updated };
  }

  async rejectCancellationRequest(params: {
    requestId: string;
    adminId: string;
    adminEmail: string;
    decisionReason: string;
  }): Promise<{ success: boolean; request?: CancellationRequest; error?: string }> {
    const cleanReason = (params.decisionReason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, error: 'A clear decision reason (min 5 characters) is mandatory when rejecting a request.' };
    }

    const req = await this.getCancellationRequestById(params.requestId);
    if (!req) return { success: false, error: 'Cancellation request not found.' };

    try {
      assertValidCancellationStatusTransition(req.status, 'rejected');
    } catch (e: any) {
      return { success: false, error: e.message };
    }

    const booking = req.booking || (await repository.getBookingById(req.booking_id));
    if (!booking) return { success: false, error: 'Associated booking not found.' };

    const nowIso = new Date().toISOString();
    const updated: CancellationRequest = {
      ...req,
      status: 'rejected',
      admin_reviewed_by: params.adminId,
      admin_reviewed_at: nowIso,
      admin_decision_reason: cleanReason,
      updated_at: nowIso,
    };

    const restoredBookingState: BookingState =
      booking.checkout_status === 'OVERDUE_UNCONFIRMED' || booking.checkout_status === 'OVERSTAY_CONFIRMED'
        ? 'overdue'
        : 'confirmed';

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('cancellation_requests')
        .update({
          status: 'rejected',
          admin_reviewed_by: ensureValidUuid(params.adminId),
          admin_reviewed_at: nowIso,
          admin_decision_reason: cleanReason,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(req.id));

      await supabase
        .from('bookings')
        .update({
          booking_state: restoredBookingState,
          cancellation_status: 'rejected',
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(booking.id));
    }

    getMemStore().requests.set(req.id, updated);
    getLocalStore().updateBookingFields(booking.id, {
      booking_state: restoredBookingState,
      cancellation_status: 'rejected',
    });

    await this.recordCancellationAudit({
      booking_id: booking.id,
      cancellation_request_id: req.id,
      actor_user_id: params.adminId,
      actor_role: 'admin',
      action: 'CANCELLATION_REQUEST_REJECTED',
      previous_status: req.status,
      new_status: 'rejected',
      reason: cleanReason,
    });

    await repository.recordAuditLog({
      operator_email: params.adminEmail,
      action: 'CANCELLATION_REJECTED',
      category: 'booking',
      target_id: booking.id,
      target_name: booking.booking_reference,
      details: `Admin rejected ${req.request_type} request (${req.id}): ${cleanReason}`,
    });

    await cancellationNotifications.onRequestRejected({
      bookingId: booking.id,
      bookingReference: booking.booking_reference,
      customerId: booking.customer_id,
      ownerId: booking.provider_id,
      requestId: req.id,
      requesterRole: req.requester_role,
      decisionReason: cleanReason,
    });

    return { success: true, request: updated };
  }

  /**
   * Authoritative Admin Cancellation Approval + Optional Provider-Verified Refund Initiation.
   */
  async approveCancellationAndRefund(params: {
    requestId?: string;
    bookingId?: string;
    adminId: string;
    adminEmail: string;
    decisionReason: string;
    refundMode: 'none' | 'full' | 'partial';
    partialAmount?: number;
    requestTypeOverride?: CancellationRequestType;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{
    success: boolean;
    request?: CancellationRequest;
    refund?: RefundEntity | null;
    error?: string;
  }> {
    const cleanReason = (params.decisionReason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, error: 'A detailed explanation (min 5 characters) is mandatory for approving cancellations.' };
    }

    let req: CancellationRequest | null = params.requestId
      ? await this.getCancellationRequestById(params.requestId)
      : null;

    const targetBookingId = req?.booking_id || params.bookingId;
    if (!targetBookingId) {
      return { success: false, error: 'Either requestId or bookingId is required.' };
    }

    const booking = req?.booking || (await repository.getBookingById(targetBookingId));
    if (!booking) {
      return { success: false, error: 'Booking record not found.' };
    }

    const nowIso = new Date().toISOString();

    // If admin initiated directly from booking manifest without an existing request, create an admin_initiated request
    if (!req) {
      const reqType: CancellationRequestType = params.requestTypeOverride || 'admin_initiated';
      req = {
        id: crypto.randomUUID(),
        booking_id: booking.id,
        requested_by: params.adminId,
        requester_role: 'admin',
        request_type: reqType,
        reason: cleanReason,
        description: 'Authorized admin emergency/operational cancellation workflow',
        status: 'submitted',
        escalated: reqType === 'safety_issue' || reqType === 'platform_failure',
        escalated_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
        booking,
      };
      const supabase = this.getAdminClient();
      if (supabase) {
        await supabase.from('cancellation_requests').insert({
          id: req.id,
          booking_id: ensureValidUuid(booking.id),
          requested_by: ensureValidUuid(params.adminId),
          requester_role: 'admin',
          request_type: req.request_type,
          reason: req.reason,
          description: req.description,
          status: 'submitted',
          escalated: req.escalated,
          escalated_at: req.escalated_at,
        });
      }
      getMemStore().requests.set(req.id, req);
    }

    try {
      assertValidCancellationStatusTransition(req.status, 'approved');
      assertValidBookingStateTransition(resolveBookingState(booking), 'cancelled');
    } catch (e: any) {
      return { success: false, error: e.message };
    }

    // Validate refund eligibility before mutating booking
    const priorRefunds = (await this.getRefunds({ bookingId: booking.id })).filter((r) =>
      ['pending', 'approved', 'processing', 'completed', 'retry_pending'].includes(r.status)
    );
    const priorRefundsSum = priorRefunds.reduce(
      (sum, r) => sum + Number(r.approved_amount ?? r.requested_amount ?? 0),
      0
    );

    const eligibility = calculateRefundEligibility({
      booking,
      requestType: req.request_type,
      pendingOrCompletedRefundsSum: priorRefundsSum,
    });

    let refundAmountToIssue = 0;
    if (params.refundMode === 'full') {
      refundAmountToIssue = eligibility.maxRefundableAmount;
    } else if (params.refundMode === 'partial') {
      refundAmountToIssue = Number(params.partialAmount || 0);
    }

    if (params.refundMode !== 'none') {
      if (!eligibility.eligible || eligibility.maxRefundableAmount <= 0) {
        return { success: false, error: 'Booking has no eligible captured payment remaining to refund.' };
      }
      if (!Number.isFinite(refundAmountToIssue) || refundAmountToIssue <= 0) {
        return { success: false, error: 'Refund amount must be greater than ₹0.' };
      }
      if (refundAmountToIssue > eligibility.maxRefundableAmount) {
        return {
          success: false,
          error: `Requested refund ₹${refundAmountToIssue.toFixed(2)} exceeds remaining eligible captured amount ₹${eligibility.maxRefundableAmount.toFixed(2)}.`,
        };
      }
    }

    const legacyCancelledStatus =
      req.request_type === 'owner_unavailable'
        ? 'cancelled_by_provider'
        : req.request_type === 'customer_request'
          ? 'cancelled_by_customer'
          : 'cancelled_by_admin';

    const finalCancellationStatus: CancellationStatus = params.refundMode === 'none' ? 'completed' : 'approved';

    // Update cancellation request and booking atomically
    const updatedReq: CancellationRequest = {
      ...req,
      status: finalCancellationStatus,
      admin_reviewed_by: params.adminId,
      admin_reviewed_at: nowIso,
      admin_decision_reason: cleanReason,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('cancellation_requests')
        .update({
          status: finalCancellationStatus,
          admin_reviewed_by: ensureValidUuid(params.adminId),
          admin_reviewed_at: nowIso,
          admin_decision_reason: cleanReason,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(req.id));
    }

    getMemStore().requests.set(req.id, updatedReq);

    await overstayRepo.updateBookingOverstayState(
      booking.id,
      {
        status: legacyCancelledStatus,
        booking_state: 'cancelled',
        cancellation_status: finalCancellationStatus,
        refund_status: params.refundMode === 'none' ? 'not_applicable' : 'pending',
        checkout_status: 'CANCELLED',
        occupancy_status: 'vacant_confirmed',
        cancellation_reason: cleanReason,
        cancelled_at: nowIso,
      },
      {
        previousBooking: booking,
        actorId: params.adminId,
        actorRole: 'admin',
        reason: `Cancellation approved (${req.request_type}): ${cleanReason}`,
      }
    );

    if (supabase) {
      await supabase
        .from('bookings')
        .update({
          status: legacyCancelledStatus,
          booking_state: 'cancelled',
          cancellation_status: finalCancellationStatus,
          refund_status: params.refundMode === 'none' ? 'not_applicable' : 'pending',
          cancellation_reason: cleanReason,
          cancelled_at: nowIso,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(booking.id));
    }

    await repository.releaseHold(booking.space_id, booking.customer_id);
    await notificationService.cancelPendingJobsForBooking(
      booking.id,
      `Booking cancelled via authorized workflow (${req.request_type})`
    );

    if (req.request_type === 'owner_unavailable') {
      const ownerStats = await this.getOwnerCancellationStats(booking.provider_id);
      if (supabase) {
        await supabase
          .from('provider_profiles')
          .update({
            owner_cancellation_count: ownerStats.totalOwnerReports,
            booking_restriction_status: ownerStats.totalOwnerReports >= 3 ? 'warned' : undefined,
            updated_at: nowIso,
          })
          .eq('id', ensureValidUuid(booking.provider_id));
      }
    }

    await this.recordCancellationAudit({
      booking_id: booking.id,
      cancellation_request_id: req.id,
      actor_user_id: params.adminId,
      actor_role: 'admin',
      action: 'CANCELLATION_APPROVED',
      previous_status: req.status,
      new_status: finalCancellationStatus,
      reason: cleanReason,
      metadata: {
        refund_mode: params.refundMode,
        refund_amount: refundAmountToIssue,
        legacy_booking_status: legacyCancelledStatus,
      },
    });

    await repository.recordAuditLog({
      operator_email: params.adminEmail,
      action: 'BOOKING_CANCELLATION_APPROVED',
      category: 'booking',
      target_id: booking.id,
      target_name: booking.booking_reference,
      details: `Approved ${req.request_type} cancellation. Refund mode=${params.refundMode} (₹${refundAmountToIssue.toFixed(2)}). Reason: ${cleanReason}`,
    });

    await cancellationNotifications.onCancellationApproved({
      bookingId: booking.id,
      bookingReference: booking.booking_reference,
      customerId: booking.customer_id,
      ownerId: booking.provider_id,
      requestId: req.id,
      decisionReason: cleanReason,
    });

    // Execute Refund Workflow via Razorpay API if refund requested
    let refundRecord: RefundEntity | null = null;
    if (params.refundMode !== 'none' && refundAmountToIssue > 0) {
      const refundRes = await this.initiateProviderRefund({
        booking,
        cancellationRequestId: req.id,
        amountInr: refundAmountToIssue,
        refundType: params.refundMode === 'full' ? 'full' : 'partial',
        reason: cleanReason,
        adminId: params.adminId,
        adminEmail: params.adminEmail,
        idempotencyKey: `ref:${booking.id}:${req.id}`,
        fetchFn: params.fetchFn,
      });
      refundRecord = refundRes.refund || null;
    }

    return { success: true, request: updatedReq, refund: refundRecord };
  }

  // -------------------------------------------------------------
  // 8. AUTHORITATIVE RAZORPAY REFUND LIFECYCLE & RECONCILIATION
  // -------------------------------------------------------------
  async initiateProviderRefund(params: {
    booking: Booking;
    cancellationRequestId?: string | null;
    amountInr: number;
    refundType: 'full' | 'partial' | 'duplicate_payment' | 'payment_failure';
    reason: string;
    adminId: string;
    adminEmail: string;
    idempotencyKey: string;
    paymentTransaction?: PaymentTransactionRecord | null;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{ success: boolean; refund?: RefundEntity; error?: string }> {
    const mem = getMemStore();
    const existingByIdem =
      (await this.getRefunds({ bookingId: params.booking.id })).find(
        (r) => r.idempotency_key === params.idempotencyKey
      ) || null;

    if (existingByIdem) {
      return { success: existingByIdem.status === 'completed', refund: existingByIdem };
    }

    const paymentTx =
      params.paymentTransaction || (await this.getPrimaryCapturedPaymentForBooking(params.booking.id));
    const razorpayPaymentId = paymentTx?.razorpay_payment_id || '';
    const nowIso = new Date().toISOString();

    const refund: RefundEntity = {
      id: crypto.randomUUID(),
      booking_id: params.booking.id,
      cancellation_request_id: params.cancellationRequestId || null,
      payment_id: paymentTx?.id || null,
      razorpay_payment_id: razorpayPaymentId || null,
      requested_amount: params.amountInr,
      approved_amount: params.amountInr,
      currency: 'INR',
      reason: params.reason,
      refund_type: params.refundType,
      status: 'approved',
      payment_provider: 'razorpay',
      provider_refund_id: null,
      idempotency_key: params.idempotencyKey,
      failure_reason: null,
      retry_count: 0,
      approved_by: params.adminId,
      initiated_at: nowIso,
      completed_at: null,
      created_at: nowIso,
      updated_at: nowIso,
      booking: params.booking,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data: rpcRefund, error: rpcErr } = await supabase.rpc('record_refund_db_safely', {
          p_booking_id: ensureValidUuid(params.booking.id),
          p_cancellation_request_id: params.cancellationRequestId ? ensureValidUuid(params.cancellationRequestId) : null,
          p_payment_id: paymentTx?.id ? ensureValidUuid(paymentTx.id) : null,
          p_razorpay_payment_id: razorpayPaymentId || null,
          p_requested_amount: params.amountInr,
          p_approved_amount: params.amountInr,
          p_reason: params.reason,
          p_refund_type: params.refundType,
          p_idempotency_key: params.idempotencyKey,
          p_actor_user_id: ensureValidUuid(params.adminId),
        });
        if (!rpcErr && rpcRefund) {
          Object.assign(refund, rpcRefund);
        } else if (rpcErr) {
          if (String(rpcErr.message).includes('REFUND_EXCEEDS_ELIGIBLE_AMOUNT')) {
            return { success: false, error: rpcErr.message };
          }
          // Fallback insert if RPC pre-migration
          await supabase.from('refunds').insert({
            id: refund.id,
            booking_id: ensureValidUuid(refund.booking_id),
            cancellation_request_id: refund.cancellation_request_id
              ? ensureValidUuid(refund.cancellation_request_id)
              : null,
            payment_id: refund.payment_id ? ensureValidUuid(refund.payment_id) : null,
            razorpay_payment_id: refund.razorpay_payment_id,
            requested_amount: refund.requested_amount,
            approved_amount: refund.approved_amount,
            currency: 'INR',
            reason: refund.reason,
            refund_type: refund.refund_type,
            status: 'approved',
            payment_provider: 'razorpay',
            idempotency_key: refund.idempotency_key,
            approved_by: ensureValidUuid(params.adminId),
            initiated_at: nowIso,
          });
        }
      } catch (e: any) {
        return { success: false, error: e?.message || 'Failed to persist refund record.' };
      }
    }

    mem.refunds.set(refund.id, refund);
    await this.recordRefundAudit({
      refund_id: refund.id,
      actor_user_id: params.adminId,
      actor_role: 'admin',
      action: 'REFUND_APPROVED_AND_QUEUED',
      previous_status: null,
      new_status: 'approved',
      metadata: { amount: params.amountInr, booking_reference: params.booking.booking_reference },
    });

    return this.executeRazorpayRefundCall({
      refund,
      actorId: params.adminId,
      actorRole: 'admin',
      fetchFn: params.fetchFn,
    });
  }

  private async executeRazorpayRefundCall(params: {
    refund: RefundEntity;
    actorId: string;
    actorRole: string;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{ success: boolean; refund: RefundEntity; error?: string }> {
    const refund = params.refund;
    const booking = refund.booking || (await repository.getBookingById(refund.booking_id));
    const amount = Number(refund.approved_amount ?? refund.requested_amount);
    const prevStatus = refund.status;

    try {
      assertValidRefundStatusTransition(prevStatus, 'processing');
    } catch {}

    // Reverse Route owner transfers proportionally before/alongside Razorpay refund (skip on duplicate_payment)
    if (refund.refund_type !== 'duplicate_payment' && booking) {
      const revRes = await marketplacePaymentService.reverseOwnerTransfersForRefund({
        booking,
        refundId: refund.id,
        refundAmountPaise: inrToPaise(amount),
        idempotencyKey: refund.idempotency_key,
        actorId: params.actorId,
        actorRole: params.actorRole,
        fetchFn: params.fetchFn,
      });
      if (!revRes.success) {
        const nowFailIso = new Date().toISOString();
        const blockedRefund: RefundEntity = {
          ...refund,
          status: 'failed',
          failure_reason: revRes.error || 'Owner Route transfer reversal failed prior to refund.',
          updated_at: nowFailIso,
        };
        getMemStore().refunds.set(refund.id, blockedRefund);
        const supabase = this.getAdminClient();
        if (supabase) {
          await supabase
            .from('refunds')
            .update({
              status: 'failed',
              failure_reason: blockedRefund.failure_reason,
              updated_at: nowFailIso,
            })
            .eq('id', ensureValidUuid(refund.id));
        }
        return {
          success: false,
          refund: blockedRefund,
          error: blockedRefund.failure_reason || undefined,
        };
      }
    }

    // Call actual Razorpay Refund API (never fakes success)
    const apiRes = await createRazorpayRefund({
      razorpayPaymentId: refund.razorpay_payment_id || '',
      amountInr: amount,
      idempotencyKey: refund.idempotency_key,
      notes: {
        booking_id: refund.booking_id,
        booking_reference: booking?.booking_reference || refund.booking_id,
        refund_id: refund.id,
      },
      fetchFn: params.fetchFn,
    });

    const nowIso = new Date().toISOString();
    let nextStatus: RefundStatus = 'failed';
    let failureReason: string | null = null;

    if (apiRes.ok && apiRes.providerStatus === 'processed') {
      nextStatus = 'completed';
    } else if (apiRes.ok && apiRes.providerStatus === 'pending') {
      nextStatus = 'processing';
    } else if (!apiRes.configured || apiRes.errorCode === 'RAZORPAY_NETWORK_ERROR') {
      nextStatus = 'retry_pending';
      failureReason = apiRes.errorMessage || 'Payment provider unavailable for immediate settlement.';
    } else {
      nextStatus = 'failed';
      failureReason = apiRes.errorMessage || 'Razorpay refund API rejected the request.';
    }

    const updatedRefund: RefundEntity = {
      ...refund,
      status: nextStatus,
      provider_refund_id: apiRes.providerRefundId || refund.provider_refund_id || null,
      failure_reason: failureReason,
      completed_at: nextStatus === 'completed' ? nowIso : null,
      updated_at: nowIso,
      booking: booking || refund.booking,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('refunds')
        .update({
          status: nextStatus,
          provider_refund_id: updatedRefund.provider_refund_id,
          failure_reason: failureReason,
          completed_at: updatedRefund.completed_at,
          retry_count: updatedRefund.retry_count,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(refund.id));
    }

    getMemStore().refunds.set(refund.id, updatedRefund);

    await this.recordRefundAudit({
      refund_id: refund.id,
      actor_user_id: params.actorId,
      actor_role: params.actorRole,
      action:
        nextStatus === 'completed'
          ? 'PROVIDER_REFUND_CONFIRMED'
          : nextStatus === 'processing'
            ? 'PROVIDER_REFUND_PROCESSING'
            : 'PROVIDER_REFUND_FAILED',
      previous_status: prevStatus,
      new_status: nextStatus,
      provider_reference: updatedRefund.provider_refund_id || null,
      metadata: {
        error_code: apiRes.errorCode || null,
        error_message: failureReason,
      },
    });

    if (booking) {
      if (nextStatus === 'completed') {
        await this.applyVerifiedRefundCompletionToBooking({
          booking,
          refund: updatedRefund,
          actorId: params.actorId,
        });
      } else {
        const bookingRefundStatus: RefundStatus =
          nextStatus === 'processing' ? 'processing' : nextStatus === 'retry_pending' ? 'manual_review' : 'failed';

        if (supabase) {
          await supabase
            .from('bookings')
            .update({ refund_status: bookingRefundStatus, updated_at: nowIso })
            .eq('id', ensureValidUuid(booking.id));
        }
        getLocalStore().updateBookingFields(booking.id, { refund_status: bookingRefundStatus });

        await cancellationNotifications.onRefundStatusChanged({
          refundId: updatedRefund.id,
          bookingId: booking.id,
          bookingReference: booking.booking_reference,
          customerId: booking.customer_id,
          status: nextStatus === 'processing' ? 'processing' : 'failed',
          amount,
          failureReason: failureReason || undefined,
          providerRefundId: updatedRefund.provider_refund_id || undefined,
        });
      }
    }

    return {
      success: nextStatus === 'completed' || nextStatus === 'processing',
      refund: updatedRefund,
      error: failureReason || undefined,
    };
  }

  /**
   * Finalizes booking payment_status, refunded_amount, cancellation_status, and financial ledger
   * ONLY after provider confirmation of refund completion.
   */
  async applyVerifiedRefundCompletionToBooking(params: {
    booking: Booking;
    refund: RefundEntity;
    actorId?: string | null;
  }): Promise<void> {
    const nowIso = new Date().toISOString();
    const amount = Number(params.refund.approved_amount ?? params.refund.requested_amount);
    const captured = Number(params.booking.captured_amount || params.booking.total_amount || 0);
    const newRefundedTotal = Math.min(captured, Math.round((Number(params.booking.refunded_amount || 0) + amount) * 100) / 100);
    const nextPaymentStatus: DistinctPaymentStatus =
      params.refund.refund_type === 'duplicate_payment'
        ? resolvePaymentStatus(params.booking)
        : newRefundedTotal >= captured
          ? 'refunded'
          : 'partially_refunded';

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('bookings')
        .update({
          payment_status: nextPaymentStatus,
          refund_status: 'completed',
          refunded_amount: newRefundedTotal,
          cancellation_status: params.booking.cancellation_status === 'approved' ? 'completed' : params.booking.cancellation_status,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(params.booking.id));

      if (params.refund.cancellation_request_id) {
        await supabase
          .from('cancellation_requests')
          .update({ status: 'completed', updated_at: nowIso })
          .eq('id', ensureValidUuid(params.refund.cancellation_request_id));
      }
    }

    getLocalStore().updateBookingFields(params.booking.id, {
      payment_status: nextPaymentStatus,
      refund_status: 'completed',
      refunded_amount: newRefundedTotal,
      cancellation_status: params.booking.cancellation_status === 'approved' ? 'completed' : params.booking.cancellation_status,
    });

    if (params.refund.cancellation_request_id) {
      const existingReq = getMemStore().requests.get(params.refund.cancellation_request_id);
      if (existingReq) {
        getMemStore().requests.set(existingReq.id, { ...existingReq, status: 'completed', updated_at: nowIso });
      }
    }

    await repository.recordLedgerEntry({
      booking_id: params.booking.id,
      entry_type: 'REFUND_CUSTOMER',
      debit_account: 'PLATFORM_UNEARNED',
      credit_account: 'GATEWAY_ESCROW:RAZORPAY',
      amount,
      currency: 'INR',
      description: `Verified Razorpay refund (${params.refund.provider_refund_id || params.refund.id}) for ${params.booking.booking_reference}`,
      reference_id: params.refund.provider_refund_id || params.refund.id,
    });

    if (params.refund.refund_type !== 'duplicate_payment' && params.refund.razorpay_payment_id) {
      const { getPaymentMemStore } = await import('@/lib/payments/marketplace-payment-service');
      const ledgerRow = getPaymentMemStore().paymentLedger.get(params.refund.razorpay_payment_id);
      if (ledgerRow) {
        getPaymentMemStore().paymentLedger.set(params.refund.razorpay_payment_id, {
          ...ledgerRow,
          payment_status: nextPaymentStatus === 'partially_refunded' ? 'partially_refunded' : 'refunded',
          updated_at: nowIso,
        });
      }
      if (supabase) {
        await supabase
          .from('payment_ledger')
          .update({
            payment_status: nextPaymentStatus === 'partially_refunded' ? 'partially_refunded' : 'refunded',
            updated_at: nowIso,
          })
          .eq('razorpay_payment_id', params.refund.razorpay_payment_id);
      }
    }

    await cancellationNotifications.onRefundStatusChanged({
      refundId: params.refund.id,
      bookingId: params.booking.id,
      bookingReference: params.booking.booking_reference,
      customerId: params.booking.customer_id,
      status: 'completed',
      amount,
      providerRefundId: params.refund.provider_refund_id || undefined,
    });
  }

  async retryFailedRefund(params: {
    refundId: string;
    adminId: string;
    adminEmail: string;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{ success: boolean; refund?: RefundEntity; error?: string }> {
    const refund = await this.getRefundById(params.refundId);
    if (!refund) return { success: false, error: 'Refund record not found.' };
    if (refund.status === 'completed') {
      return { success: true, refund };
    }

    try {
      assertValidRefundStatusTransition(refund.status, 'retry_pending');
    } catch (e: any) {
      return { success: false, error: e.message };
    }

    const updatedRetry: RefundEntity = {
      ...refund,
      retry_count: Number(refund.retry_count || 0) + 1,
      status: 'retry_pending',
      updated_at: new Date().toISOString(),
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('refunds')
        .update({ retry_count: updatedRetry.retry_count, status: 'retry_pending', updated_at: updatedRetry.updated_at })
        .eq('id', ensureValidUuid(refund.id));
    }
    getMemStore().refunds.set(refund.id, updatedRetry);

    await this.recordRefundAudit({
      refund_id: refund.id,
      actor_user_id: params.adminId,
      actor_role: 'admin',
      action: 'REFUND_RETRY_INITIATED',
      previous_status: refund.status,
      new_status: 'retry_pending',
      metadata: { retry_count: updatedRetry.retry_count },
    });

    return this.executeRazorpayRefundCall({
      refund: updatedRetry,
      actorId: params.adminId,
      actorRole: 'admin',
      fetchFn: params.fetchFn,
    });
  }

  async reconcileRefundWithProvider(params: {
    refundId: string;
    adminId: string;
    fetchFn?: RazorpayFetchFn;
  }): Promise<{ success: boolean; refund?: RefundEntity; error?: string }> {
    const refund = await this.getRefundById(params.refundId);
    if (!refund) return { success: false, error: 'Refund record not found.' };
    if (!refund.provider_refund_id) {
      return {
        success: false,
        refund,
        error: 'Refund has no provider_refund_id yet. Use Retry Refund to submit it to Razorpay.',
      };
    }

    const live = await fetchRazorpayRefund({
      providerRefundId: refund.provider_refund_id,
      fetchFn: params.fetchFn,
    });

    if (!live.configured || !live.ok) {
      return { success: false, refund, error: live.errorMessage || 'Unable to fetch refund from Razorpay.' };
    }

    const nextStatus: RefundStatus =
      live.providerStatus === 'processed'
        ? 'completed'
        : live.providerStatus === 'failed'
          ? 'failed'
          : 'processing';

    if (nextStatus === refund.status) {
      return { success: true, refund };
    }

    const nowIso = new Date().toISOString();
    const updated: RefundEntity = {
      ...refund,
      status: nextStatus,
      completed_at: nextStatus === 'completed' ? nowIso : refund.completed_at,
      failure_reason: nextStatus === 'failed' ? 'Provider reported refund failure during reconciliation' : null,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('refunds')
        .update({
          status: nextStatus,
          completed_at: updated.completed_at,
          failure_reason: updated.failure_reason,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(refund.id));
    }
    getMemStore().refunds.set(refund.id, updated);

    await this.recordRefundAudit({
      refund_id: refund.id,
      actor_user_id: params.adminId,
      actor_role: 'admin',
      action: 'REFUND_RECONCILED_FROM_PROVIDER',
      previous_status: refund.status,
      new_status: nextStatus,
      provider_reference: refund.provider_refund_id,
    });

    if (nextStatus === 'completed' && refund.booking) {
      await this.applyVerifiedRefundCompletionToBooking({
        booking: refund.booking,
        refund: updated,
        actorId: params.adminId,
      });
    }

    return { success: true, refund: updated };
  }

  /**
   * Handles Razorpay refund webhooks idempotently (`refund.created`, `refund.processed`, `refund.failed`).
   */
  async handleRazorpayRefundWebhook(params: {
    event: string;
    refundEntity: any;
  }): Promise<{ status: string; refundId?: string }> {
    const providerRefundId = String(params.refundEntity?.id || '');
    const idempotencyNote = String(params.refundEntity?.notes?.idempotency_key || '');
    if (!providerRefundId && !idempotencyNote) {
      return { status: 'ignored_missing_refund_id' };
    }

    const allRefunds = await this.getRefunds();
    const matched = allRefunds.find(
      (r) =>
        (providerRefundId && r.provider_refund_id === providerRefundId) ||
        (idempotencyNote && r.idempotency_key === idempotencyNote)
    );

    if (!matched) {
      return { status: 'ignored_unknown_refund' };
    }

    const nextStatus: RefundStatus =
      params.event === 'refund.processed'
        ? 'completed'
        : params.event === 'refund.failed'
          ? 'failed'
          : 'processing';

    if (matched.status === 'completed') {
      return { status: 'already_completed', refundId: matched.id };
    }

    const nowIso = new Date().toISOString();
    const updated: RefundEntity = {
      ...matched,
      status: nextStatus,
      provider_refund_id: providerRefundId || matched.provider_refund_id,
      completed_at: nextStatus === 'completed' ? nowIso : matched.completed_at,
      failure_reason:
        nextStatus === 'failed'
          ? String(params.refundEntity?.error_description || 'Razorpay refund.failed webhook')
          : null,
      updated_at: nowIso,
    };

    const supabase = this.getAdminClient();
    if (supabase) {
      await supabase
        .from('refunds')
        .update({
          status: nextStatus,
          provider_refund_id: updated.provider_refund_id,
          completed_at: updated.completed_at,
          failure_reason: updated.failure_reason,
          updated_at: nowIso,
        })
        .eq('id', ensureValidUuid(matched.id));
    }
    getMemStore().refunds.set(matched.id, updated);

    await this.recordRefundAudit({
      refund_id: matched.id,
      actor_user_id: null,
      actor_role: 'webhook',
      action: `WEBHOOK_${params.event.toUpperCase()}`,
      previous_status: matched.status,
      new_status: nextStatus,
      provider_reference: updated.provider_refund_id || null,
    });

    const booking = matched.booking || (await repository.getBookingById(matched.booking_id));
    if (booking) {
      if (nextStatus === 'completed') {
        await this.applyVerifiedRefundCompletionToBooking({ booking, refund: updated, actorId: null });
      } else if (nextStatus === 'failed') {
        if (supabase) {
          await supabase
            .from('bookings')
            .update({ refund_status: 'failed', updated_at: nowIso })
            .eq('id', ensureValidUuid(booking.id));
        }
        getLocalStore().updateBookingFields(booking.id, { refund_status: 'failed' });
        await cancellationNotifications.onRefundStatusChanged({
          refundId: updated.id,
          bookingId: booking.id,
          bookingReference: booking.booking_reference,
          customerId: booking.customer_id,
          status: 'failed',
          amount: Number(updated.approved_amount ?? updated.requested_amount),
          failureReason: updated.failure_reason || undefined,
        });
      }
    }

    return { status: `refund_${nextStatus}`, refundId: matched.id };
  }

  // -------------------------------------------------------------
  // 9. OWNER RESTRICTION & SUSPENSION FOR REPEATED VIOLATIONS
  // -------------------------------------------------------------
  async restrictOrSuspendOwner(params: {
    ownerId: string;
    adminId: string;
    adminEmail: string;
    restrictionStatus: OwnerRestrictionStatus;
    reason: string;
  }): Promise<{ success: boolean; error?: string }> {
    const cleanReason = (params.reason || '').trim();
    if (cleanReason.length < 5) {
      return { success: false, error: 'A detailed reason (min 5 characters) is required.' };
    }

    const nowIso = new Date().toISOString();
    const supabase = this.getAdminClient();
    if (supabase) {
      const updatePayload: Record<string, unknown> = {
        booking_restriction_status: params.restrictionStatus,
        restriction_reason: cleanReason,
        restricted_at: params.restrictionStatus === 'none' ? null : nowIso,
        updated_at: nowIso,
      };
      if (params.restrictionStatus === 'suspended') {
        updatePayload.verification_status = 'suspended';
      }
      await supabase
        .from('provider_profiles')
        .update(updatePayload)
        .eq('id', ensureValidUuid(params.ownerId));

      if (params.restrictionStatus === 'suspended' || params.restrictionStatus === 'restricted') {
        await supabase
          .from('parking_spaces')
          .update({ is_active: false, availability_status: 'closed', updated_at: nowIso })
          .eq('provider_id', ensureValidUuid(params.ownerId));
      }
    }

    const store = getLocalStore();
    const prov = store.getProviderProfile(params.ownerId);
    if (prov) {
      store.saveProviderProfile({
        ...prov,
        booking_restriction_status: params.restrictionStatus,
        restriction_reason: cleanReason,
        restricted_at: params.restrictionStatus === 'none' ? null : nowIso,
        verification_status: params.restrictionStatus === 'suspended' ? 'suspended' : prov.verification_status,
        updated_at: nowIso,
      });
    }

    await repository.recordAuditLog({
      operator_email: params.adminEmail,
      action: `OWNER_RESTRICTION_${params.restrictionStatus.toUpperCase()}`,
      category: 'host',
      target_id: params.ownerId,
      details: `Owner restriction updated to '${params.restrictionStatus}': ${cleanReason}`,
    });

    await notificationService.sendNotification({
      userId: params.ownerId,
      recipientRole: 'provider',
      eventType: 'OWNER_CANCELLATION_WARNING',
      title: `Host Account Status: ${params.restrictionStatus.toUpperCase()}`,
      message: `ParkBnB Operations updated your host booking standing to ${params.restrictionStatus}: ${cleanReason}`,
      link: '/host/bookings',
      idempotencyKey: `owner_restrict:${params.ownerId}:${params.restrictionStatus}:${Date.now()}`,
    });

    return { success: true };
  }
}

export const cancellationRepo = new CancellationRepository();
