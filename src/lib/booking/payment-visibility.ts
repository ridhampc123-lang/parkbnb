import { Booking } from '@/types/database';

/**
 * Determines whether a booking has completed payment confirmation and may be
 * surfaced in Customer, Owner/Host, and Admin panels (and gate pass / QR views).
 *
 * Temporary 10-minute / 5-minute checkout holds (`hold_pending`), failed payments
 * (`payment_failed`), and expired/cancelled unconfirmed holds (`payment_status`
 * pending/order_created/failed or `checkout_status === 'PENDING'` with zero
 * captured amount) MUST remain invisible in all panels while still protecting
 * slot inventory during the hold window.
 */
export function isBookingPaymentConfirmed(booking?: Partial<Booking> | null): boolean {
  if (!booking || !booking.status) {
    return false;
  }

  if (booking.status === 'hold_pending' || booking.status === 'payment_failed') {
    return false;
  }

  if (
    booking.payment_status === 'failed'
  ) {
    return false;
  }

  const isConfirmedLifecycleStatus =
    booking.status === 'confirmed' ||
    booking.status === 'active' ||
    booking.status === 'completed';

  if (
    booking.payment_status === 'pending' &&
    !isConfirmedLifecycleStatus &&
    Number(booking.captured_amount || 0) <= 0
  ) {
    return false;
  }

  if (
    booking.booking_state === 'pending_payment' &&
    booking.status !== 'confirmed' &&
    booking.status !== 'active' &&
    booking.status !== 'completed'
  ) {
    return false;
  }

  if (
    (booking.status === 'expired' || booking.status.includes('cancelled')) &&
    booking.checkout_status === 'PENDING' &&
    Number(booking.captured_amount || 0) <= 0
  ) {
    return false;
  }

  return true;
}

/**
 * Returns true only when the booking is payment-confirmed AND eligible to show
 * gate access pass, QR code, and entry instructions.
 */
export function isBookingPassVisible(booking?: Partial<Booking> | null): boolean {
  return isBookingPaymentConfirmed(booking);
}

export function filterConfirmedBookings<T extends Partial<Booking>>(bookings: T[]): T[] {
  return bookings.filter((b) => isBookingPaymentConfirmed(b));
}
