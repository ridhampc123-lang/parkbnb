import { Booking, OwnerOverstayPolicy, ParkingSpace, ProviderProfile } from '@/types/database';
import { DEFAULT_PARKING_TIMEZONE } from '@/lib/availability/timezone';

export const DEFAULT_OVERSTAY_POLICY: OwnerOverstayPolicy = {
  overstay_grace_minutes: 10,
  overstay_hourly_multiplier: 1.5,
  allow_extensions: true,
  immediate_overstay_alerts: true,
  allow_new_booking_on_unconfirmed_departure: false,
  overstay_policy_acknowledged_at: null,
};

export const EXTENSION_PRESET_MINUTES = [15, 30, 60, 120] as const;
export const MIN_EXTENSION_MINUTES = 15;
export const MAX_EXTENSION_MINUTES = 720;

export function resolveOwnerOverstayPolicy(provider?: Partial<ProviderProfile> | null): OwnerOverstayPolicy {
  return {
    overstay_grace_minutes:
      typeof provider?.overstay_grace_minutes === 'number' && provider.overstay_grace_minutes >= 0
        ? provider.overstay_grace_minutes
        : DEFAULT_OVERSTAY_POLICY.overstay_grace_minutes,
    overstay_hourly_multiplier:
      typeof provider?.overstay_hourly_multiplier === 'number' && provider.overstay_hourly_multiplier >= 1
        ? provider.overstay_hourly_multiplier
        : DEFAULT_OVERSTAY_POLICY.overstay_hourly_multiplier,
    allow_extensions: provider?.allow_extensions ?? DEFAULT_OVERSTAY_POLICY.allow_extensions,
    immediate_overstay_alerts:
      provider?.immediate_overstay_alerts ?? DEFAULT_OVERSTAY_POLICY.immediate_overstay_alerts,
    allow_new_booking_on_unconfirmed_departure:
      Boolean(provider?.allow_new_booking_on_unconfirmed_departure) &&
      Boolean(provider?.overstay_policy_acknowledged_at),
    overstay_policy_acknowledged_at: provider?.overstay_policy_acknowledged_at || null,
  };
}

export function formatUtcForParkingTimezone(
  utcIso: string,
  timeZone: string = DEFAULT_PARKING_TIMEZONE
): string {
  const dt = new Date(utcIso);
  if (isNaN(dt.getTime())) return utcIso;
  try {
    return dt.toLocaleString('en-IN', {
      timeZone,
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return dt.toLocaleString('en-IN', {
      timeZone: DEFAULT_PARKING_TIMEZONE,
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }
}

export interface ExtensionPricingBreakdown {
  additionalMinutes: number;
  hourlyRate: number;
  multiplierApplied: number;
  baseAmount: number;
  platformFee: number;
  taxAmount: number;
  totalAmount: number;
  providerPayoutAmount: number;
}

/**
 * Computes transparent pricing for an extension duration (15m, 30m, 1h, 2h, or custom).
 */
export function calculateExtensionPricing(params: {
  space: Pick<ParkingSpace, 'hourly_rate' | 'daily_rate'>;
  additionalMinutes: number;
  multiplier?: number;
  commissionRate?: number;
  gstRate?: number;
}): ExtensionPricingBreakdown {
  const { space, additionalMinutes, multiplier = 1, commissionRate = 0.15, gstRate = 0.18 } = params;
  const hourlyRate = Number(space.hourly_rate || 50);
  const effectiveMultiplier = Math.max(1, multiplier);
  const proRatedHours = additionalMinutes / 60;
  const rawBase = Math.round(proRatedHours * hourlyRate * effectiveMultiplier * 100) / 100;
  const baseAmount = Math.max(10, rawBase);
  const platformFee = Math.round(baseAmount * commissionRate * 100) / 100;
  const taxAmount = Math.round(platformFee * gstRate * 100) / 100;
  const totalAmount = Math.round((baseAmount + platformFee + taxAmount) * 100) / 100;
  const providerPayoutAmount = baseAmount;

  return {
    additionalMinutes,
    hourlyRate,
    multiplierApplied: effectiveMultiplier,
    baseAmount,
    platformFee,
    taxAmount,
    totalAmount,
    providerPayoutAmount,
  };
}

/**
 * Calculates overdue / overstay minutes and estimated fee strictly after grace period expires.
 */
export function calculateOverstayFee(params: {
  space?: Pick<ParkingSpace, 'hourly_rate'> | null;
  scheduledEndIso: string;
  referenceTimeMs?: number;
  graceMinutes?: number;
  hourlyMultiplier?: number;
}): {
  overdueMinutes: number;
  billableMinutes: number;
  estimatedFee: number;
  inGracePeriod: boolean;
} {
  const endMs = new Date(params.scheduledEndIso).getTime();
  const nowMs = params.referenceTimeMs ?? Date.now();
  if (isNaN(endMs) || nowMs <= endMs) {
    return { overdueMinutes: 0, billableMinutes: 0, estimatedFee: 0, inGracePeriod: false };
  }

  const overdueMinutes = Math.ceil((nowMs - endMs) / 60_000);
  const graceMinutes = params.graceMinutes ?? DEFAULT_OVERSTAY_POLICY.overstay_grace_minutes;

  if (overdueMinutes <= graceMinutes) {
    return { overdueMinutes, billableMinutes: 0, estimatedFee: 0, inGracePeriod: true };
  }

  const billableMinutes = overdueMinutes - graceMinutes;
  const hourlyRate = Number(params.space?.hourly_rate || 50);
  const multiplier = Math.max(1, params.hourlyMultiplier ?? DEFAULT_OVERSTAY_POLICY.overstay_hourly_multiplier);
  const billableBlocks = Math.ceil(billableMinutes / 15) * 0.25; // billed per 15-minute increment
  const estimatedFee = Math.round(billableBlocks * hourlyRate * multiplier * 100) / 100;

  return {
    overdueMinutes,
    billableMinutes,
    estimatedFee,
    inGracePeriod: false,
  };
}

/**
 * Determines whether a booking's physical occupancy protects the parking space
 * beyond its scheduled [start_time, end_time] interval against new conflicting bookings.
 *
 * CRITICAL INVARIANT:
 * - Scheduled end != physical vacancy.
 * - Unresolved overdue bookings and confirmed overstays ALWAYS protect the space.
 * - Customer departure declarations follow the owner's configured vacancy policy (strict by default).
 */
export function doesBookingProtectPostEndOccupancy(
  booking: Booking,
  policy: OwnerOverstayPolicy = DEFAULT_OVERSTAY_POLICY,
  nowMs: number = Date.now()
): { protected: boolean; reasonCode?: 'OVERSTAY_OCCUPIED' | 'UNCONFIRMED_DEPARTURE'; message?: string } {
  if (
    booking.status === 'cancelled_by_customer' ||
    booking.status === 'cancelled_by_provider' ||
    booking.status === 'cancelled_by_admin' ||
    booking.status === 'expired' ||
    booking.status === 'payment_failed' ||
    booking.status === 'hold_pending'
  ) {
    return { protected: false };
  }

  if (
    booking.occupancy_status === 'vacant_confirmed' ||
    Boolean(booking.departure_confirmed_at) ||
    booking.checkout_status === 'CHECKOUT_COMPLETED'
  ) {
    return { protected: false };
  }

  // Confirmed overstay ALWAYS protects all future availability until owner confirms vehicle left
  if (
    booking.occupancy_status === 'overstay_confirmed' ||
    booking.checkout_status === 'OVERSTAY_CONFIRMED'
  ) {
    return {
      protected: true,
      reasonCode: 'OVERSTAY_OCCUPIED',
      message: 'This parking space currently has an unresolved vehicle overstay and is temporarily unavailable.',
    };
  }

  // Unconfirmed overdue state ALWAYS protects availability
  if (
    booking.occupancy_status === 'departure_unconfirmed' ||
    booking.checkout_status === 'OVERDUE_UNCONFIRMED'
  ) {
    return {
      protected: true,
      reasonCode: 'UNCONFIRMED_DEPARTURE',
      message: 'This parking space is awaiting departure confirmation for the current vehicle.',
    };
  }

  // Customer declared "I've Left" but owner has not yet confirmed physical vacancy
  if (
    booking.occupancy_status === 'departure_declared' ||
    booking.checkout_status === 'DEPARTURE_DECLARED'
  ) {
    if (policy.allow_new_booking_on_unconfirmed_departure && policy.overstay_policy_acknowledged_at) {
      return { protected: false };
    }
    return {
      protected: true,
      reasonCode: 'UNCONFIRMED_DEPARTURE',
      message: 'This parking space is awaiting owner departure verification before accepting new bookings.',
    };
  }

  // Active vehicle currently parked whose scheduled end_time has arrived or passed without departure confirmation
  const endMs = new Date(booking.end_time).getTime();
  if (booking.status === 'active' && !isNaN(endMs) && nowMs >= endMs) {
    return {
      protected: true,
      reasonCode: 'UNCONFIRMED_DEPARTURE',
      message: 'Current parking session has not confirmed vehicle departure yet.',
    };
  }

  // Disputed active booking protects occupancy
  if (booking.status === 'disputed' || booking.checkout_status === 'DISPUTED') {
    return {
      protected: true,
      reasonCode: 'UNCONFIRMED_DEPARTURE',
      message: 'This parking space has an open occupancy dispute under review.',
    };
  }

  return { protected: false };
}
