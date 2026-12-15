import {
  ParkingSpace,
  WeeklyScheduleRule,
  AvailabilityBlock,
  Booking,
  BookingHold,
  VehicleType,
  OwnerOverstayPolicy,
  QuickBookingSettings,
} from '@/types/database';
import {
  DEFAULT_PARKING_TIMEZONE,
  parseTimeToMinutes,
  splitIntervalIntoLocalDays,
} from './timezone';
import {
  DEFAULT_OVERSTAY_POLICY,
  doesBookingProtectPostEndOccupancy,
} from '@/lib/overstay/overstay-engine';

export type AvailabilityRejectionReason =
  | 'INVALID_TIME_RANGE'
  | 'MAINTENANCE_MODE'
  | 'LISTING_UNPUBLISHED'
  | 'OWNER_UNVERIFIED'
  | 'CLOSED_BY_OWNER'
  | 'ADMIN_FORCE_CLOSED'
  | 'VEHICLE_INCOMPATIBLE'
  | 'DURATION_OUT_OF_RANGE'
  | 'LEAD_TIME_NOT_MET'
  | 'OUTSIDE_WEEKLY_SCHEDULE'
  | 'BLOCKED_BY_OWNER'
  | 'BOOKED_CONFLICT'
  | 'ACTIVE_HOLD_CONFLICT'
  | 'OVERSTAY_OCCUPIED'
  | 'UNCONFIRMED_DEPARTURE'
  | 'QUICK_BOOK_DISABLED'
  | 'OUTSIDE_OPERATING_HOURS'
  | 'INVALID_INCREMENT'
  | 'ADVANCE_WINDOW_EXCEEDED';

export interface AvailabilityEvaluationResult {
  available: boolean;
  reasonCode?: AvailabilityRejectionReason;
  /** Safe customer-facing message that NEVER exposes private owner notes or internal block reasons */
  customerMessage?: string;
  /** Detailed diagnostic info for owner/admin views */
  internalDetail?: string;
  timezone: string;
}

export interface AvailabilityEvaluationInput {
  space: ParkingSpace;
  startTime: string;
  endTime: string;
  excludingCustomerId?: string;
  excludingBookingId?: string;
  isExtensionWindow?: boolean;
  vehicleType?: VehicleType;
  rules?: WeeklyScheduleRule[];
  blocks?: AvailabilityBlock[];
  bookings?: Booking[];
  holds?: BookingHold[];
  emergencyMaintenanceMode?: boolean;
  ownerVerified?: boolean;
  ownerPolicy?: OwnerOverstayPolicy;
  enforceLeadTime?: boolean;
  isQuickBook?: boolean;
  quickBookSettings?: QuickBookingSettings | null;
  globalQuickBookEnabled?: boolean;
}

/**
 * Merges overlapping or contiguous [start, end] minute intervals.
 */
function mergeMinuteIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const [curStart, curEnd] = sorted[i];
    const last = merged[merged.length - 1];
    if (curStart <= last[1]) {
      last[1] = Math.max(last[1], curEnd);
    } else {
      merged.push([curStart, curEnd]);
    }
  }
  return merged;
}

/**
 * Checks whether a requested [reqStartMin, reqEndMin] interval is completely covered
 * by merged schedule intervals on a given day.
 */
export function isCoveredByWeeklyWindows(
  reqStartMin: number,
  reqEndMin: number,
  dayRules: WeeklyScheduleRule[]
): boolean {
  const enabledIntervals: Array<[number, number]> = dayRules
    .filter((r) => r.is_enabled !== false)
    .map((r): [number, number] => [parseTimeToMinutes(r.start_time), parseTimeToMinutes(r.end_time)])
    .filter(([s, e]) => e > s);

  if (enabledIntervals.length === 0) return false;

  const merged = mergeMinuteIntervals(enabledIntervals);
  return merged.some(([winStart, winEnd]) => reqStartMin >= winStart && reqEndMin <= winEnd);
}

/**
 * Evaluates all 10 eligibility rules for a parking space over a complete requested UTC interval.
 * Pure, deterministic, timezone-aware core used by API routes, booking creation, search, and tests.
 */
export function evaluateSpaceAvailability(
  input: AvailabilityEvaluationInput
): AvailabilityEvaluationResult {
  const {
    space,
    startTime,
    endTime,
    excludingCustomerId,
    excludingBookingId,
    isExtensionWindow = false,
    vehicleType,
    rules = [],
    blocks = [],
    bookings = [],
    holds = [],
    emergencyMaintenanceMode = false,
    ownerVerified = true,
    ownerPolicy = DEFAULT_OVERSTAY_POLICY,
    enforceLeadTime = false,
    isQuickBook = false,
    quickBookSettings = null,
    globalQuickBookEnabled = true,
  } = input;

  const timezone = space.availability_timezone || DEFAULT_PARKING_TIMEZONE;

  if (emergencyMaintenanceMode) {
    return {
      available: false,
      reasonCode: 'MAINTENANCE_MODE',
      customerMessage: 'Platform reservations are temporarily paused for maintenance.',
      timezone,
    };
  }

  // 1. Time range validity
  const reqStartMs = new Date(startTime).getTime();
  const reqEndMs = new Date(endTime).getTime();
  if (isNaN(reqStartMs) || isNaN(reqEndMs) || reqEndMs <= reqStartMs) {
    return {
      available: false,
      reasonCode: 'INVALID_TIME_RANGE',
      customerMessage: 'Departure time must be strictly after arrival time.',
      timezone,
    };
  }

  // 2. Listing published & active
  if (space.status !== 'approved' || !space.is_active) {
    return {
      available: false,
      reasonCode: 'LISTING_UNPUBLISHED',
      customerMessage: 'This parking space is currently unavailable.',
      timezone,
    };
  }

  // 3. Owner authorized
  if (!ownerVerified) {
    return {
      available: false,
      reasonCode: 'OWNER_UNVERIFIED',
      customerMessage: 'This parking space is temporarily unavailable.',
      timezone,
    };
  }

  // 4. Admin override or listing-level owner quick open/close
  if (space.admin_availability_override === 'force_closed') {
    return {
      available: false,
      reasonCode: 'ADMIN_FORCE_CLOSED',
      customerMessage: 'This listing is temporarily closed by platform operations.',
      timezone,
    };
  }

  if (space.availability_status === 'closed') {
    return {
      available: false,
      reasonCode: 'CLOSED_BY_OWNER',
      customerMessage: 'The host has temporarily closed this parking space for new bookings.',
      timezone,
    };
  }

  // 5. Vehicle compatibility
  if (vehicleType && space.vehicle_types && space.vehicle_types.length > 0) {
    if (!space.vehicle_types.includes(vehicleType)) {
      return {
        available: false,
        reasonCode: 'VEHICLE_INCOMPATIBLE',
        customerMessage: `This spot does not support ${vehicleType.replace(/_/g, ' ')} vehicles.`,
        timezone,
      };
    }
  }

  // 5b. Quick Book Enablement, Duration, Increment, Notice, Buffer & Operating Window Rules
  const durationMinutes = Math.round((reqEndMs - reqStartMs) / 60_000);
  if (isQuickBook) {
    if (!globalQuickBookEnabled) {
      return {
        available: false,
        reasonCode: 'QUICK_BOOK_DISABLED',
        customerMessage: 'Quick Book is temporarily paused across the platform.',
        timezone,
      };
    }

    if (quickBookSettings && (quickBookSettings.admin_disabled || !quickBookSettings.is_enabled)) {
      return {
        available: false,
        reasonCode: 'QUICK_BOOK_DISABLED',
        customerMessage: 'Instant Quick Book is disabled by the owner or operations for this space.',
        timezone,
      };
    }

    const qbMinMins = quickBookSettings?.minimum_duration_minutes ?? 30;
    const qbMaxMins =
      quickBookSettings?.maximum_duration_minutes ??
      (space.max_duration_hours ? space.max_duration_hours * 60 : 480);
    const qbIncMins = quickBookSettings?.duration_increment_minutes ?? 30;

    if (durationMinutes < qbMinMins || durationMinutes > qbMaxMins) {
      return {
        available: false,
        reasonCode: 'DURATION_OUT_OF_RANGE',
        customerMessage: `Quick Book duration must be between ${qbMinMins} and ${qbMaxMins} minutes.`,
        timezone,
      };
    }

    if (qbIncMins > 1 && durationMinutes % qbIncMins !== 0) {
      return {
        available: false,
        reasonCode: 'INVALID_INCREMENT',
        customerMessage: `Quick Book durations for this space must be in ${qbIncMins}-minute increments.`,
        timezone,
      };
    }

    const qbNoticeMins = quickBookSettings?.minimum_notice_minutes ?? 0;
    if (qbNoticeMins > 0 && reqStartMs < Date.now() + qbNoticeMins * 60_000 - 30_000) {
      return {
        available: false,
        reasonCode: 'LEAD_TIME_NOT_MET',
        customerMessage: `Quick Book requires at least ${qbNoticeMins} minutes notice for this spot.`,
        timezone,
      };
    }

    if (quickBookSettings?.max_advance_days) {
      const maxAdvanceMs = Date.now() + quickBookSettings.max_advance_days * 24 * 60 * 60_000;
      if (reqStartMs > maxAdvanceMs) {
        return {
          available: false,
          reasonCode: 'ADVANCE_WINDOW_EXCEEDED',
          customerMessage: `Quick Book reservations can be made up to ${quickBookSettings.max_advance_days} days in advance.`,
          timezone,
        };
      }
    }

    // Reject requests that start meaningfully in the past (> 5 min clock skew tolerance)
    if (reqStartMs < Date.now() - 5 * 60_000) {
      return {
        available: false,
        reasonCode: 'INVALID_TIME_RANGE',
        customerMessage: 'Cannot start a parking session in the past.',
        timezone,
      };
    }

    // Operating hours & day-of-week Quick Book window in listing timezone (Asia/Kolkata)
    if (
      (quickBookSettings?.available_days && quickBookSettings.available_days.length > 0) ||
      (quickBookSettings?.operating_hours_start && quickBookSettings?.operating_hours_end)
    ) {
      const segments = splitIntervalIntoLocalDays(reqStartMs, reqEndMs, timezone);
      if (segments.length === 0) {
        return {
          available: false,
          reasonCode: 'OUTSIDE_OPERATING_HOURS',
          customerMessage: 'Selected time falls outside Quick Book operating hours.',
          timezone,
        };
      }
      for (const seg of segments) {
        if (
          quickBookSettings?.available_days &&
          quickBookSettings.available_days.length > 0 &&
          !quickBookSettings.available_days.includes(seg.dayOfWeek)
        ) {
          return {
            available: false,
            reasonCode: 'OUTSIDE_OPERATING_HOURS',
            customerMessage: 'Quick Book is not available on the selected day.',
            timezone,
          };
        }
        if (quickBookSettings?.operating_hours_start && quickBookSettings?.operating_hours_end) {
          const openMin = parseTimeToMinutes(quickBookSettings.operating_hours_start.slice(0, 5));
          const closeMin = parseTimeToMinutes(quickBookSettings.operating_hours_end.slice(0, 5));
          if (closeMin > openMin && (seg.startMinute < openMin || seg.endMinute > closeMin)) {
            return {
              available: false,
              reasonCode: 'OUTSIDE_OPERATING_HOURS',
              customerMessage: `Quick Book hours for this spot are ${quickBookSettings.operating_hours_start.slice(0, 5)}–${quickBookSettings.operating_hours_end.slice(0, 5)}.`,
              timezone,
            };
          }
        }
      }
    }
  }

  // 6. Duration & lead-time rules (extensions & Quick Book use their respective validated min_duration)
  const durationHours = (reqEndMs - reqStartMs) / (1000 * 60 * 60);
  if (!isExtensionWindow && !isQuickBook && space.min_duration_hours && durationHours + 0.001 < space.min_duration_hours) {
    return {
      available: false,
      reasonCode: 'DURATION_OUT_OF_RANGE',
      customerMessage: `Minimum booking duration is ${space.min_duration_hours} hour(s).`,
      timezone,
    };
  }
  if (!isQuickBook && space.max_duration_hours && durationHours > space.max_duration_hours + 0.001) {
    return {
      available: false,
      reasonCode: 'DURATION_OUT_OF_RANGE',
      customerMessage: `Maximum booking duration is ${space.max_duration_hours} hours.`,
      timezone,
    };
  }
  if (!isExtensionWindow && enforceLeadTime && space.min_lead_time_minutes && space.min_lead_time_minutes > 0) {
    const earliestAllowed = Date.now() + space.min_lead_time_minutes * 60 * 1000;
    if (reqStartMs < earliestAllowed) {
      return {
        available: false,
        reasonCode: 'LEAD_TIME_NOT_MET',
        customerMessage: `Bookings require at least ${space.min_lead_time_minutes} minutes advance notice.`,
        timezone,
      };
    }
  }

  // 7. Weekly recurring schedule check in the listing's timezone
  const scheduleMode = space.availability_schedule_mode || 'every_day';
  if (scheduleMode === 'custom_weekly') {
    const segments = splitIntervalIntoLocalDays(reqStartMs, reqEndMs, timezone);
    if (segments.length === 0) {
      return {
        available: false,
        reasonCode: 'OUTSIDE_WEEKLY_SCHEDULE',
        customerMessage: 'Selected dates fall outside the host’s weekly schedule.',
        timezone,
      };
    }

    for (const seg of segments) {
      const rulesForDay = rules.filter((r) => r.day_of_week === seg.dayOfWeek);
      if (!isCoveredByWeeklyWindows(seg.startMinute, seg.endMinute, rulesForDay)) {
        return {
          available: false,
          reasonCode: 'OUTSIDE_WEEKLY_SCHEDULE',
          customerMessage: `This parking space is closed or unavailable during part of your selected hours (${seg.dateStr}).`,
          internalDetail: `Closed on weekday ${seg.dayOfWeek} (${seg.dateStr}) for minutes [${seg.startMinute}, ${seg.endMinute}]`,
          timezone,
        };
      }
    }
  }

  // 8. Owner date/time blocks (precedence over weekly schedule, NEVER expose private notes!)
  for (const block of blocks) {
    if (block.is_active === false) continue;
    const bStart = new Date(block.start_time).getTime();
    const bEnd = new Date(block.end_time).getTime();
    if (!isNaN(bStart) && !isNaN(bEnd) && reqStartMs < bEnd && reqEndMs > bStart) {
      return {
        available: false,
        reasonCode: 'BLOCKED_BY_OWNER',
        customerMessage: 'This parking space is unavailable for the selected dates or hours.',
        internalDetail: `Blocked (${block.block_type || 'time_range'}): ${block.start_time} to ${block.end_time}`,
        timezone,
      };
    }
  }

  // 9. Confirmed, Active, Overdue & Unconfirmed-Occupancy Bookings (Multi-Bay Capacity & Buffer Aware)
  const now = Date.now();
  const capacity = Math.max(1, Number(space.total_capacity || 1));
  const bufferMs = Math.max(0, Number(quickBookSettings?.buffer_minutes || 0)) * 60_000;

  let occupiedConfirmedCount = 0;
  let activeHoldPendingBookingCount = 0;
  const holdById = new Map<string, BookingHold>();
  for (const h of holds) {
    if (h.id) holdById.set(h.id, h);
  }

  for (const booking of bookings) {
    if (excludingBookingId && booking.id === excludingBookingId) {
      continue;
    }

    const bStart = new Date(booking.start_time).getTime();
    const bEnd = new Date(booking.end_time).getTime();

    // Check unconfirmed physical occupancy or confirmed overstay protecting post-end intervals
    const postEnd = doesBookingProtectPostEndOccupancy(booking, ownerPolicy, now);
    if (postEnd.protected && !isNaN(bStart) && reqEndMs > bStart) {
      occupiedConfirmedCount += 1;
      if (occupiedConfirmedCount >= capacity) {
        return {
          available: false,
          reasonCode: postEnd.reasonCode || 'UNCONFIRMED_DEPARTURE',
          customerMessage:
            postEnd.message || 'This parking space is currently awaiting departure verification.',
          timezone,
        };
      }
      continue;
    }

    const isConfirmedOrActive = booking.status === 'confirmed' || booking.status === 'active';
    let isHoldPendingActive = false;
    if (booking.status === 'hold_pending') {
      const linkedHold = booking.hold_id ? holdById.get(booking.hold_id) : undefined;
      if (linkedHold) {
        isHoldPendingActive =
          linkedHold.is_active &&
          (linkedHold.status || 'active') === 'active' &&
          new Date(linkedHold.expires_at).getTime() > now;
      } else {
        const holdTimeoutMs =
          (booking.source === 'quick_book' || booking.booking_type === 'instant' ? 5 : 10) *
          60 *
          1000;
        isHoldPendingActive = new Date(booking.created_at).getTime() + holdTimeoutMs > now;
      }
    }

    if (!isConfirmedOrActive && !isHoldPendingActive) continue;
    // Automatically treat past non-overstay bookings as checked-out once end_time has elapsed
    if (isConfirmedOrActive && !isNaN(bEnd) && bEnd <= now) continue;
    if (excludingCustomerId && booking.customer_id === excludingCustomerId && isHoldPendingActive) {
      continue;
    }

    const effectiveStart = isConfirmedOrActive ? bStart - bufferMs : bStart;
    const effectiveEnd = isConfirmedOrActive ? bEnd + bufferMs : bEnd;

    if (reqStartMs < effectiveEnd && reqEndMs > effectiveStart) {
      if (isConfirmedOrActive) {
        occupiedConfirmedCount += 1;
      } else {
        activeHoldPendingBookingCount += 1;
      }
    }
  }

  // 10. Active Unexpired Payment Holds
  let activeHoldCount = 0;
  for (const hold of holds) {
    if (!hold.is_active) continue;
    if (hold.status && hold.status !== 'active') continue;
    if (excludingCustomerId && hold.customer_id === excludingCustomerId) continue;
    const expiresMs = new Date(hold.expires_at).getTime();
    if (expiresMs <= now) continue;

    const hStart = new Date(hold.start_time).getTime();
    const hEnd = new Date(hold.end_time).getTime();
    if (reqStartMs < hEnd && reqEndMs > hStart) {
      activeHoldCount += 1;
    }
  }

  // Total concurrent hold count avoids double-counting a hold_pending booking with its linked hold
  const effectiveHoldCount = Math.max(activeHoldCount, activeHoldPendingBookingCount);

  if (occupiedConfirmedCount >= capacity) {
    return {
      available: false,
      reasonCode: 'BOOKED_CONFLICT',
      customerMessage: 'This parking space is already reserved for part of your selected time window.',
      timezone,
    };
  }

  if (occupiedConfirmedCount + effectiveHoldCount >= capacity) {
    return {
      available: false,
      reasonCode: 'ACTIVE_HOLD_CONFLICT',
      customerMessage: 'Another driver currently holds a temporary checkout reservation for this time.',
      timezone,
    };
  }

  return { available: true, timezone };
}
