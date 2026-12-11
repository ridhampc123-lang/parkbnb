import { Booking } from '@/types/database';
import { DEFAULT_PARKING_TIMEZONE } from '@/lib/availability/timezone';

export const PRE_ARRIVAL_REMINDER_LEAD_MS = 15 * 60_000;

export type CheckInWindowStatus =
  | 'allowed'
  | 'not_yet_open'
  | 'expired'
  | 'already_checked_in'
  | 'invalid_status';

export interface CheckInWindowEvaluation {
  allowed: boolean;
  reason: CheckInWindowStatus;
  errorMessage?: string;
  startMs: number;
  endMs: number;
}

export function formatCheckInTimeLabel(
  isoString: string,
  timeZone: string = DEFAULT_PARKING_TIMEZONE
): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timeZone || DEFAULT_PARKING_TIMEZONE,
      dateStyle: 'medium',
      timeStyle: 'short',
      hour12: true,
    }).format(new Date(isoString));
  } catch {
    return isoString;
  }
}

/**
 * Determines whether an unchecked-in confirmed reservation has already passed
 * its booked end_time and should automatically expire.
 */
export function isUncheckedInExpiredBooking(
  booking: Pick<Booking, 'status' | 'check_in_at' | 'checkout_status' | 'end_time'>,
  referenceNowMs: number = Date.now()
): boolean {
  if (
    booking.status !== 'confirmed' ||
    Boolean(booking.check_in_at) ||
    booking.checkout_status === 'CHECKED_IN'
  ) {
    return false;
  }
  const endMs = new Date(booking.end_time).getTime();
  return !isNaN(endMs) && referenceNowMs >= endMs;
}

/**
 * Evaluates whether check-in (customer self check-in or host gate check-in)
 * is permitted at `referenceNowMs`. Check-in is allowed strictly within the
 * customer's booked [start_time, end_time) window.
 */
export function evaluateCheckInWindow(
  booking: Pick<
    Booking,
    'status' | 'start_time' | 'end_time' | 'check_in_at' | 'checkout_status' | 'space'
  >,
  referenceNowMs: number = Date.now()
): CheckInWindowEvaluation {
  const startMs = new Date(booking.start_time).getTime();
  const endMs = new Date(booking.end_time).getTime();
  const tz = booking.space?.availability_timezone || DEFAULT_PARKING_TIMEZONE;

  if (
    booking.status === 'active' ||
    booking.checkout_status === 'CHECKED_IN' ||
    Boolean(booking.check_in_at)
  ) {
    return {
      allowed: false,
      reason: 'already_checked_in',
      errorMessage: 'This reservation has already been checked in.',
      startMs,
      endMs,
    };
  }

  if (booking.status === 'expired' || (!isNaN(endMs) && referenceNowMs >= endMs)) {
    return {
      allowed: false,
      reason: 'expired',
      errorMessage:
        `Booking expired at ${formatCheckInTimeLabel(booking.end_time, tz)}. Check-in is no longer allowed after the booked parking window ends.`,
      startMs,
      endMs,
    };
  }

  if (booking.status !== 'confirmed') {
    return {
      allowed: false,
      reason: 'invalid_status',
      errorMessage: `Only confirmed reservations can be checked in (current status: ${booking.status}).`,
      startMs,
      endMs,
    };
  }

  if (!isNaN(startMs) && referenceNowMs < startMs) {
    return {
      allowed: false,
      reason: 'not_yet_open',
      errorMessage:
        `Check-in opens at ${formatCheckInTimeLabel(booking.start_time, tz)}. You can check in only within your booked time window.`,
      startMs,
      endMs,
    };
  }

  return {
    allowed: true,
    reason: 'allowed',
    startMs,
    endMs,
  };
}

/**
 * Returns true when an unchecked-in confirmed booking has entered the 15-minute
 * window before its booked start_time (and has not yet expired past end_time).
 */
export function isPreArrivalReminderDue(
  booking: Pick<
    Booking,
    'status' | 'start_time' | 'end_time' | 'check_in_at' | 'checkout_status' | 'source' | 'booking_type' | 'created_at'
  >,
  referenceNowMs: number = Date.now()
): boolean {
  if (
    booking.status !== 'confirmed' ||
    Boolean(booking.check_in_at) ||
    booking.checkout_status === 'CHECKED_IN'
  ) {
    return false;
  }

  const startMs = new Date(booking.start_time).getTime();
  const endMs = new Date(booking.end_time).getTime();
  if (isNaN(startMs) || isNaN(endMs)) return false;

  // Immediate instant Quick Books created right at arrival time already get the instant Gate Pass email
  if (booking.source === 'quick_book' || booking.booking_type === 'instant') {
    const createdMs = new Date(booking.created_at).getTime();
    if (!isNaN(createdMs) && Math.abs(startMs - createdMs) <= 2 * 60_000) {
      return false;
    }
  }

  const triggerMs = startMs - PRE_ARRIVAL_REMINDER_LEAD_MS;
  return referenceNowMs >= triggerMs && referenceNowMs < endMs;
}
