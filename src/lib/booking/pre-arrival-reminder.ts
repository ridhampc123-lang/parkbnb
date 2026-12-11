import { Booking } from '@/types/database';
import { repository } from '@/lib/db/supabase-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import {
  CustomEmailTransportFn,
  EmailSendResult,
  sendBookingPreArrivalReminderEmail,
} from '@/lib/email/booking-email';
import {
  isPreArrivalReminderDue,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';

const SWEEP_THROTTLE_MS = 30_000;

declare global {
  var parkbnbLastLifecycleSweepMs: number | undefined;
  var parkbnbLifecycleSweepPromise: Promise<void> | undefined;
  var parkbnbLifecycleTimerStarted: boolean | undefined;
}

/**
 * Idempotently dispatches the 15-minute pre-arrival email + in-app/push reminder
 * for a single unchecked-in confirmed booking when within [start_time - 15m, end_time).
 */
export async function dispatchPreArrivalEmailForBooking(
  booking: Booking,
  referenceNowMs: number = Date.now(),
  transport?: CustomEmailTransportFn
): Promise<{ attempted: boolean; emailResult?: EmailSendResult }> {
  if (!isPreArrivalReminderDue(booking, referenceNowMs)) {
    return { attempted: false };
  }

  const emailEventKey = `pre_arrival_email_15m:${booking.id}:${booking.start_time}`;
  const recorded = await overstayRepo.recordCheckoutEvent({
    bookingId: booking.id,
    eventType: 'pre_arrival_email_15m',
    eventKey: emailEventKey,
    actorRole: 'system',
    payload: { startTime: booking.start_time, endTime: booking.end_time },
  });

  // Always ensure push/in-app notification is dispatched idempotently alongside the email
  await overstayRepo.dispatchPreArrivalNotificationIfDue(booking, referenceNowMs);

  if (!recorded) {
    return { attempted: false };
  }

  try {
    const customer =
      booking.customer || (await repository.getProfileById(booking.customer_id));
    const space =
      booking.space || (await repository.getSpaceById(booking.space_id));

    const emailResult = await sendBookingPreArrivalReminderEmail({
      booking,
      customer,
      space,
      transport,
    });

    return { attempted: true, emailResult };
  } catch (err) {
    console.warn('[PreArrivalEmail] Non-blocking dispatch failure:', err);
    return { attempted: true };
  }
}

/**
 * Lazily reconciles bookings in-place (on page loads or cron sweeps):
 * 1) Automatically expires any unchecked-in confirmed booking past its end_time.
 * 2) Dispatches 15-minute pre-arrival reminder emails for upcoming confirmed bookings.
 * Returns the reconciled list with any expired bookings reflecting status = 'expired'.
 */
export async function reconcileBookingsLifecycle(
  bookings: Booking[],
  referenceNowMs: number = Date.now(),
  transport?: CustomEmailTransportFn
): Promise<{
  bookings: Booking[];
  expiredCount: number;
  preArrivalEmailsDispatched: number;
}> {
  let expiredCount = 0;
  let preArrivalEmailsDispatched = 0;
  const updatedList: Booking[] = [];

  for (const b of bookings) {
    if (isUncheckedInExpiredBooking(b, referenceNowMs)) {
      await overstayRepo.expireUncheckedInBooking(b, referenceNowMs);
      const fresh = (await repository.getBookingById(b.id)) || {
        ...b,
        status: 'expired' as const,
        booking_state: 'cancelled' as const,
        checkout_status: 'CANCELLED' as const,
        occupancy_status: 'vacant_confirmed' as const,
        gate_status: 'checked_out' as const,
      };
      expiredCount++;
      updatedList.push(fresh);
      continue;
    }

    if (isPreArrivalReminderDue(b, referenceNowMs)) {
      const emailRes = await dispatchPreArrivalEmailForBooking(
        b,
        referenceNowMs,
        transport
      );
      if (emailRes.attempted) {
        preArrivalEmailsDispatched++;
      }
    }

    updatedList.push(b);
  }

  return {
    bookings: updatedList,
    expiredCount,
    preArrivalEmailsDispatched,
  };
}

/**
 * Runs a full reconciliation pass: overstay monitor + 15-minute pre-arrival email sweep.
 */
export async function runFullBookingLifecycleSweep(
  referenceNowMs: number = Date.now(),
  transport?: CustomEmailTransportFn
) {
  const monitor = await overstayRepo.runCheckoutAndOverstayReconciliation(referenceNowMs);
  const allBookings = await repository.getAllBookings(300);
  const preArrival = await reconcileBookingsLifecycle(
    allBookings,
    referenceNowMs,
    transport
  );

  return {
    monitor,
    preArrivalEmailsDispatched: preArrival.preArrivalEmailsDispatched,
    lazyExpiredCount: preArrival.expiredCount,
  };
}

/**
 * Starts a lightweight unref'd background timer (Node runtime outside test env)
 * and performs a throttled non-blocking sweep so 15-min arrival emails & auto-expiry
 * still run promptly in self-hosted/local Next.js instances without an external cron caller.
 */
export function ensureBookingLifecycleScheduler(): void {
  if (
    typeof process === 'undefined' ||
    process.env.NODE_ENV === 'test' ||
    process.env.NEXT_RUNTIME === 'edge'
  ) {
    return;
  }

  if (!globalThis.parkbnbLifecycleTimerStarted) {
    globalThis.parkbnbLifecycleTimerStarted = true;
    const timer = setInterval(() => {
      void runThrottledLifecycleSweep();
    }, 60_000);
    if (typeof timer === 'object' && typeof timer.unref === 'function') {
      timer.unref();
    }
  }

  void runThrottledLifecycleSweep();
}

async function runThrottledLifecycleSweep(): Promise<void> {
  const nowMs = Date.now();
  if (
    globalThis.parkbnbLastLifecycleSweepMs &&
    nowMs - globalThis.parkbnbLastLifecycleSweepMs < SWEEP_THROTTLE_MS
  ) {
    return;
  }
  if (globalThis.parkbnbLifecycleSweepPromise) {
    return globalThis.parkbnbLifecycleSweepPromise;
  }

  globalThis.parkbnbLastLifecycleSweepMs = nowMs;
  globalThis.parkbnbLifecycleSweepPromise = runFullBookingLifecycleSweep(nowMs)
    .then(() => undefined)
    .catch((err) => {
      console.warn('[BookingLifecycleScheduler] Sweep notice:', err);
    })
    .finally(() => {
      globalThis.parkbnbLifecycleSweepPromise = undefined;
    });

  return globalThis.parkbnbLifecycleSweepPromise;
}
