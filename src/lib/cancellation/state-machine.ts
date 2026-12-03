import {
  Booking,
  BookingState,
  CancellationRequestType,
  CancellationStatus,
  DistinctPaymentStatus,
  RefundStatus,
} from '@/types/database';

/**
 * Validated State Transition Maps
 * Rejects illegal jumps across Booking, Payment, Cancellation, and Refund lifecycles.
 */
const BOOKING_STATE_TRANSITIONS: Record<BookingState, BookingState[]> = {
  pending_payment: ['confirmed', 'cancelled'],
  confirmed: ['cancellation_requested', 'cancellation_under_review', 'completed', 'overdue', 'cancelled'],
  cancellation_requested: ['cancellation_under_review', 'confirmed', 'cancelled', 'overdue'],
  cancellation_under_review: ['confirmed', 'cancelled', 'overdue'],
  overdue: ['completed', 'cancellation_requested', 'cancellation_under_review', 'cancelled'],
  completed: ['cancellation_requested', 'cancellation_under_review'],
  cancelled: [],
};

const PAYMENT_STATUS_TRANSITIONS: Record<DistinctPaymentStatus, DistinctPaymentStatus[]> = {
  pending: ['authorized', 'captured', 'failed'],
  authorized: ['captured', 'failed', 'refunded'],
  captured: ['partially_refunded', 'refunded'],
  partially_refunded: ['partially_refunded', 'refunded'],
  failed: [],
  refunded: [],
};

const CANCELLATION_STATUS_TRANSITIONS: Record<CancellationStatus, CancellationStatus[]> = {
  submitted: ['under_review', 'approved', 'rejected', 'cancelled_by_customer'],
  under_review: ['approved', 'rejected', 'cancelled_by_customer'],
  approved: ['completed'],
  rejected: [],
  cancelled_by_customer: [],
  completed: [],
};

const REFUND_STATUS_TRANSITIONS: Record<RefundStatus, RefundStatus[]> = {
  not_applicable: ['pending'],
  pending: ['approved', 'failed', 'manual_review'],
  approved: ['processing', 'completed', 'failed', 'retry_pending', 'manual_review'],
  processing: ['completed', 'failed', 'retry_pending', 'manual_review'],
  failed: ['retry_pending', 'processing', 'manual_review'],
  retry_pending: ['processing', 'completed', 'failed', 'manual_review'],
  manual_review: ['processing', 'completed', 'failed'],
  completed: [],
};

export function isValidBookingStateTransition(from: BookingState, to: BookingState): boolean {
  if (from === to) return true;
  return (BOOKING_STATE_TRANSITIONS[from] || []).includes(to);
}

export function assertValidBookingStateTransition(from: BookingState, to: BookingState): void {
  if (!isValidBookingStateTransition(from, to)) {
    throw new Error(`INVALID_BOOKING_TRANSITION: Cannot transition booking from '${from}' to '${to}'.`);
  }
}

export function isValidPaymentStatusTransition(from: DistinctPaymentStatus, to: DistinctPaymentStatus): boolean {
  if (from === to) return true;
  return (PAYMENT_STATUS_TRANSITIONS[from] || []).includes(to);
}

export function assertValidPaymentStatusTransition(from: DistinctPaymentStatus, to: DistinctPaymentStatus): void {
  if (!isValidPaymentStatusTransition(from, to)) {
    throw new Error(`INVALID_PAYMENT_TRANSITION: Cannot transition payment from '${from}' to '${to}'.`);
  }
}

export function isValidCancellationStatusTransition(from: CancellationStatus, to: CancellationStatus): boolean {
  if (from === to) return true;
  return (CANCELLATION_STATUS_TRANSITIONS[from] || []).includes(to);
}

export function assertValidCancellationStatusTransition(from: CancellationStatus, to: CancellationStatus): void {
  if (!isValidCancellationStatusTransition(from, to)) {
    throw new Error(`INVALID_CANCELLATION_TRANSITION: Cannot transition cancellation from '${from}' to '${to}'.`);
  }
}

export function isValidRefundStatusTransition(from: RefundStatus, to: RefundStatus): boolean {
  if (from === to) return true;
  return (REFUND_STATUS_TRANSITIONS[from] || []).includes(to);
}

export function assertValidRefundStatusTransition(from: RefundStatus, to: RefundStatus): void {
  if (!isValidRefundStatusTransition(from, to)) {
    throw new Error(`INVALID_REFUND_TRANSITION: Cannot transition refund from '${from}' to '${to}'.`);
  }
}

/**
 * Derives canonical BookingState from legacy Booking.status + booking_state columns.
 */
export function resolveBookingState(booking: Pick<Booking, 'status' | 'booking_state' | 'checkout_status' | 'occupancy_status'>): BookingState {
  if (booking.booking_state) return booking.booking_state;
  if (
    booking.status === 'cancelled_by_customer' ||
    booking.status === 'cancelled_by_provider' ||
    booking.status === 'cancelled_by_admin' ||
    booking.status === 'expired'
  ) {
    return 'cancelled';
  }
  if (booking.status === 'completed') return 'completed';
  if (
    booking.checkout_status === 'OVERDUE_UNCONFIRMED' ||
    booking.checkout_status === 'OVERSTAY_CONFIRMED' ||
    booking.occupancy_status === 'overstay_confirmed'
  ) {
    return 'overdue';
  }
  if (booking.status === 'confirmed' || booking.status === 'active') return 'confirmed';
  return 'pending_payment';
}

/**
 * Derives canonical DistinctPaymentStatus from booking columns.
 */
export function resolvePaymentStatus(
  booking: Pick<Booking, 'status' | 'payment_status' | 'captured_amount' | 'refunded_amount' | 'total_amount'>
): DistinctPaymentStatus {
  if (booking.payment_status) return booking.payment_status;
  if (booking.status === 'payment_failed') return 'failed';
  if (booking.status === 'confirmed' || booking.status === 'active' || booking.status === 'completed') {
    const captured = Number(booking.captured_amount || booking.total_amount || 0);
    const refunded = Number(booking.refunded_amount || 0);
    if (refunded > 0 && refunded >= captured) return 'refunded';
    if (refunded > 0) return 'partially_refunded';
    return 'captured';
  }
  return 'pending';
}

export interface RefundEligibilityResult {
  eligible: boolean;
  capturedAmount: number;
  alreadyRefundedAmount: number;
  maxRefundableAmount: number;
  recommendedAmount: number;
  recommendedMode: 'none' | 'full' | 'partial';
  policyBasis: string;
}

/**
 * Calculates refund eligibility & ceiling based on request type, captured amount, and prior refunds.
 */
export function calculateRefundEligibility(params: {
  booking: Pick<Booking, 'status' | 'payment_status' | 'total_amount' | 'base_amount' | 'captured_amount' | 'refunded_amount'>;
  requestType: CancellationRequestType;
  pendingOrCompletedRefundsSum?: number;
}): RefundEligibilityResult {
  const payStatus = resolvePaymentStatus(params.booking);
  const capturedAmount =
    Number(params.booking.captured_amount || 0) > 0
      ? Number(params.booking.captured_amount)
      : payStatus === 'captured' || payStatus === 'partially_refunded' || payStatus === 'refunded'
        ? Number(params.booking.total_amount || 0)
        : 0;

  const priorRefunds = Math.max(
    Number(params.booking.refunded_amount || 0),
    Number(params.pendingOrCompletedRefundsSum || 0)
  );
  const maxRefundableAmount = Math.max(0, Math.round((capturedAmount - priorRefunds) * 100) / 100);

  if (maxRefundableAmount <= 0 || payStatus === 'pending' || payStatus === 'failed') {
    return {
      eligible: false,
      capturedAmount,
      alreadyRefundedAmount: priorRefunds,
      maxRefundableAmount: 0,
      recommendedAmount: 0,
      recommendedMode: 'none',
      policyBasis: 'No captured refundable balance remains on this booking.',
    };
  }

  if (
    params.requestType === 'owner_unavailable' ||
    params.requestType === 'platform_failure' ||
    params.requestType === 'safety_issue'
  ) {
    return {
      eligible: true,
      capturedAmount,
      alreadyRefundedAmount: priorRefunds,
      maxRefundableAmount,
      recommendedAmount: maxRefundableAmount,
      recommendedMode: 'full',
      policyBasis:
        params.requestType === 'owner_unavailable'
          ? 'Full 100% refund mandated because owner reported parking space unavailable.'
          : params.requestType === 'platform_failure'
            ? 'Full 100% refund mandated due to verified platform-side failure.'
            : 'Full 100% refund recommended due to verified urgent safety/access issue.',
    };
  }

  if (params.requestType === 'admin_initiated') {
    return {
      eligible: true,
      capturedAmount,
      alreadyRefundedAmount: priorRefunds,
      maxRefundableAmount,
      recommendedAmount: maxRefundableAmount,
      recommendedMode: 'full',
      policyBasis: 'Administrative intervention — full or partial refund subject to admin decision.',
    };
  }

  // Voluntary customer cancellation: non-refundable by default, discretionary exception up to captured ceiling
  return {
    eligible: true,
    capturedAmount,
    alreadyRefundedAmount: priorRefunds,
    maxRefundableAmount,
    recommendedAmount: 0,
    recommendedMode: 'none',
    policyBasis:
      'Restricted voluntary cancellation policy: non-refundable by default; admin may approve a full or partial discretionary exception where warranted under applicable law.',
  };
}
