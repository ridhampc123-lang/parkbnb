import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { calculateDistanceKm, formatDistanceInfo } from '@/lib/geo/distance';
import { notificationService } from '@/lib/notifications/notification-service';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { isBookingPaymentConfirmed } from '@/lib/booking/payment-visibility';
import { inrToPaise } from '@/lib/payments/commission-engine';
import {
  Booking,
  BookingHold,
  BookingPriceQuote,
  CustomerVehicle,
  ParkingSpace,
  QuickBookingSettings,
  VehicleType,
} from '@/types/database';

export interface GlobalQuickBookConfig {
  quickBookEnabled: boolean;
  defaultHoldMinutes: number;
  minDurationMinutes: number;
  maxDurationMinutes: number;
  allowedDurations: number[];
  radiusStepsKm: number[];
}

export type QuickBookAvailabilityBadge =
  | 'available_now'
  | 'temporarily_held'
  | 'unavailable'
  | 'check_availability';

export interface QuickBookCandidateResult {
  space: ParkingSpace;
  distanceKm: number | null;
  distanceText: string | null;
  walkingTimeMinutes: number | null;
  drivingTimeMinutes: number | null;
  availabilityBadge: QuickBookAvailabilityBadge;
  reasonCode?: string;
  availabilityMessage?: string;
  quickBookSettings: QuickBookingSettings;
  totalCapacity: number;
  availableSpots: number;
  quotedPricing: {
    durationMinutes: number;
    totalHours: number;
    baseAmount: number;
    platformFee: number;
    taxAmount: number;
    totalAmount: number;
    providerPayoutAmount: number;
    currency: string;
  } | null;
}

const DEFAULT_GLOBAL_QB_CONFIG: GlobalQuickBookConfig = {
  quickBookEnabled: true,
  defaultHoldMinutes: 5,
  minDurationMinutes: 30,
  maxDurationMinutes: 480,
  allowedDurations: [30, 60, 120, 180, 240],
  radiusStepsKm: [1, 2, 3, 5],
};

function defaultListingQuickBookSettings(space: ParkingSpace): QuickBookingSettings {
  const nowIso = new Date().toISOString();
  return {
    id: `qb-${space.id}`,
    listing_id: space.id,
    is_enabled: space.is_active && space.status === 'approved',
    admin_disabled: false,
    minimum_duration_minutes: 30,
    maximum_duration_minutes: Math.min(720, Math.max(60, (space.max_duration_hours || 12) * 60)),
    duration_increment_minutes: 30,
    minimum_notice_minutes: Number(space.min_lead_time_minutes || 0),
    buffer_minutes: 10,
    max_advance_days: 7,
    operating_hours_start: null,
    operating_hours_end: null,
    available_days: [0, 1, 2, 3, 4, 5, 6],
    created_at: nowIso,
    updated_at: nowIso,
  };
}

class QuickBookService {
  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private async getClient() {
    return getSupabaseServiceRoleClient() || (await getSupabaseServerClient());
  }

  // ------------------------------------------------------------------
  // 1. GLOBAL ADMIN QUICK BOOK SETTINGS
  // ------------------------------------------------------------------
  async getGlobalConfig(): Promise<GlobalQuickBookConfig> {
    const store = getLocalStore();
    const s = store.getPlatformSettings();

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          const { data, error } = await supabase
            .from('platform_settings')
            .select('*')
            .eq('id', 'default')
            .maybeSingle();

          if (!error && data) {
            return {
              quickBookEnabled: data.quick_book_enabled !== false,
              defaultHoldMinutes: Number(data.quick_book_hold_minutes || 5),
              minDurationMinutes: Number(data.quick_book_min_duration_minutes || 30),
              maxDurationMinutes: Number(data.quick_book_max_duration_minutes || 480),
              allowedDurations: Array.isArray(data.quick_book_allowed_durations)
                ? data.quick_book_allowed_durations.map(Number)
                : [30, 60, 120, 180, 240],
              radiusStepsKm: Array.isArray(data.quick_book_radius_steps_km)
                ? data.quick_book_radius_steps_km.map(Number)
                : [1, 2, 3, 5],
            };
          }
        } catch {
          // Graceful fallback if platform_settings isn't migrated yet
        }
      }
    }

    return {
      quickBookEnabled: s.quickBookEnabled ?? DEFAULT_GLOBAL_QB_CONFIG.quickBookEnabled,
      defaultHoldMinutes: s.quickBookHoldMinutes ?? DEFAULT_GLOBAL_QB_CONFIG.defaultHoldMinutes,
      minDurationMinutes: s.quickBookMinDurationMinutes ?? DEFAULT_GLOBAL_QB_CONFIG.minDurationMinutes,
      maxDurationMinutes: s.quickBookMaxDurationMinutes ?? DEFAULT_GLOBAL_QB_CONFIG.maxDurationMinutes,
      allowedDurations: s.quickBookAllowedDurations ?? DEFAULT_GLOBAL_QB_CONFIG.allowedDurations,
      radiusStepsKm: s.quickBookRadiusStepsKm ?? DEFAULT_GLOBAL_QB_CONFIG.radiusStepsKm,
    };
  }

  async updateGlobalConfig(params: {
    adminId: string;
    adminEmail: string;
    config: Partial<GlobalQuickBookConfig>;
  }): Promise<{ success: boolean; config?: GlobalQuickBookConfig; error?: string }> {
    const current = await this.getGlobalConfig();
    const next: GlobalQuickBookConfig = {
      quickBookEnabled: params.config.quickBookEnabled ?? current.quickBookEnabled,
      defaultHoldMinutes: Math.max(2, Math.min(30, Number(params.config.defaultHoldMinutes ?? current.defaultHoldMinutes))),
      minDurationMinutes: Math.max(15, Math.min(240, Number(params.config.minDurationMinutes ?? current.minDurationMinutes))),
      maxDurationMinutes: Math.max(60, Math.min(1440, Number(params.config.maxDurationMinutes ?? current.maxDurationMinutes))),
      allowedDurations:
        params.config.allowedDurations && params.config.allowedDurations.length > 0
          ? Array.from(new Set(params.config.allowedDurations.map(Number).filter((n) => n >= 15 && n <= 1440))).sort((a, b) => a - b)
          : current.allowedDurations,
      radiusStepsKm:
        params.config.radiusStepsKm && params.config.radiusStepsKm.length > 0
          ? Array.from(new Set(params.config.radiusStepsKm.map(Number).filter((n) => n >= 1 && n <= 25))).sort((a, b) => a - b)
          : current.radiusStepsKm,
    };

    if (next.maxDurationMinutes < next.minDurationMinutes) {
      return { success: false, error: 'Maximum duration cannot be less than minimum duration.' };
    }

    const store = getLocalStore();
    store.updatePlatformSettings({
      quickBookEnabled: next.quickBookEnabled,
      quickBookHoldMinutes: next.defaultHoldMinutes,
      quickBookMinDurationMinutes: next.minDurationMinutes,
      quickBookMaxDurationMinutes: next.maxDurationMinutes,
      quickBookAllowedDurations: next.allowedDurations,
      quickBookRadiusStepsKm: next.radiusStepsKm,
    });

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          await supabase.from('platform_settings').upsert({
            id: 'default',
            quick_book_enabled: next.quickBookEnabled,
            quick_book_hold_minutes: next.defaultHoldMinutes,
            quick_book_min_duration_minutes: next.minDurationMinutes,
            quick_book_max_duration_minutes: next.maxDurationMinutes,
            quick_book_allowed_durations: next.allowedDurations,
            quick_book_radius_steps_km: next.radiusStepsKm,
            updated_by: ensureValidUuid(params.adminId),
            updated_at: new Date().toISOString(),
          });
        } catch {
          // Non-blocking if DDL not applied yet
        }
      }
    }

    await repository.recordAuditLog({
      operator_email: params.adminEmail,
      action: 'QUICK_BOOK_GLOBAL_CONFIG_UPDATED',
      category: 'settings',
      details: `Updated Quick Book config: enabled=${next.quickBookEnabled}, hold=${next.defaultHoldMinutes}m, min=${next.minDurationMinutes}m, max=${next.maxDurationMinutes}m`,
    });

    realtimeBus.emit({ domain: 'space', action: 'quick_book_config_updated', isPublic: true });

    return { success: true, config: next };
  }

  // ------------------------------------------------------------------
  // 2. LISTING QUICK BOOK SETTINGS (Owner + Admin)
  // ------------------------------------------------------------------
  async getListingSettings(space: ParkingSpace): Promise<QuickBookingSettings> {
    const store = getLocalStore();
    const cached = store.getQuickBookingSettings(space.id);

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          const { data, error } = await supabase
            .from('quick_booking_settings')
            .select('*')
            .eq('listing_id', ensureValidUuid(space.id))
            .maybeSingle();

          if (!error && data) {
            const parsed = data as QuickBookingSettings;
            store.saveQuickBookingSettings(parsed, false);
            return parsed;
          }
        } catch {
          // Fallback cleanly
        }
      }
    }

    return cached || defaultListingQuickBookSettings(space);
  }

  async getBatchListingSettings(spaces: ParkingSpace[]): Promise<Map<string, QuickBookingSettings>> {
    const map = new Map<string, QuickBookingSettings>();
    const store = getLocalStore();

    if (spaces.length === 0) return map;

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          const validIds = spaces.map((s) => ensureValidUuid(s.id));
          const { data, error } = await supabase
            .from('quick_booking_settings')
            .select('*')
            .in('listing_id', validIds);

          if (!error && data) {
            for (const row of data as QuickBookingSettings[]) {
              map.set(row.listing_id, row);
              store.saveQuickBookingSettings(row, false);
            }
          }
        } catch {
          // Graceful fallback
        }
      }
    }

    for (const sp of spaces) {
      if (!map.has(sp.id)) {
        map.set(sp.id, store.getQuickBookingSettings(sp.id) || defaultListingQuickBookSettings(sp));
      }
    }
    return map;
  }

  async saveListingSettings(params: {
    listingId: string;
    actorId: string;
    actorRole: string;
    actorEmail: string;
    updates: {
      is_enabled?: boolean;
      admin_disabled?: boolean;
      minimum_duration_minutes?: number;
      maximum_duration_minutes?: number;
      duration_increment_minutes?: number;
      minimum_notice_minutes?: number;
      buffer_minutes?: number;
      max_advance_days?: number;
      operating_hours_start?: string | null;
      operating_hours_end?: string | null;
      available_days?: number[];
      total_capacity?: number;
      hourly_rate?: number;
    };
  }): Promise<{
    success: boolean;
    settings?: QuickBookingSettings;
    space?: ParkingSpace;
    conflicts?: Booking[];
    error?: string;
  }> {
    const store = getLocalStore();
    const space = (await repository.getSpaceById(params.listingId)) || store.getSpaceById(params.listingId);
    if (!space) {
      return { success: false, error: 'Parking space not found.' };
    }

    const isAdmin = ['admin', 'super_admin', 'operations_manager'].includes(params.actorRole);
    if (!isAdmin && space.provider_id !== params.actorId) {
      return { success: false, error: 'Unauthorized: You do not own this parking space.' };
    }

    const existing = await this.getListingSettings(space);

    // Owners cannot override an Admin block on Quick Book
    if (!isAdmin && existing.admin_disabled && params.updates.is_enabled === true) {
      return {
        success: false,
        error: 'Quick Book for this listing has been restricted by Admin Operations.',
      };
    }

    const minMins = Math.max(15, Number(params.updates.minimum_duration_minutes ?? existing.minimum_duration_minutes));
    const maxMins = Math.min(1440, Number(params.updates.maximum_duration_minutes ?? existing.maximum_duration_minutes));
    const incMins = [15, 30, 60].includes(Number(params.updates.duration_increment_minutes))
      ? Number(params.updates.duration_increment_minutes)
      : existing.duration_increment_minutes;

    if (maxMins < minMins) {
      return { success: false, error: 'Maximum Quick Book duration must be >= minimum duration.' };
    }

    if (
      params.updates.operating_hours_start &&
      params.updates.operating_hours_end &&
      params.updates.operating_hours_start >= params.updates.operating_hours_end
    ) {
      return { success: false, error: 'Closing operating hour must be after opening hour.' };
    }

    const existingBookings = await repository.getBookingsByProvider(space.provider_id);
    const nowIsoCheck = new Date().toISOString();
    const activeConflicts = existingBookings.filter(
      (b) => b.space_id === space.id && (b.status === 'confirmed' || b.status === 'active') && b.end_time > nowIsoCheck
    );

    const isDisabling = params.updates.is_enabled === false || params.updates.admin_disabled === true;
    const isReducingCap =
      params.updates.total_capacity !== undefined &&
      Number(params.updates.total_capacity) < (space.total_capacity || 1);

    const nowIso = new Date().toISOString();
    const nextSettings: QuickBookingSettings = {
      id: existing.id || crypto.randomUUID(),
      listing_id: space.id,
      is_enabled: params.updates.is_enabled ?? existing.is_enabled,
      admin_disabled: isAdmin ? (params.updates.admin_disabled ?? existing.admin_disabled ?? false) : (existing.admin_disabled ?? false),
      minimum_duration_minutes: minMins,
      maximum_duration_minutes: maxMins,
      duration_increment_minutes: incMins,
      minimum_notice_minutes: Math.max(0, Number(params.updates.minimum_notice_minutes ?? existing.minimum_notice_minutes)),
      buffer_minutes: Math.max(0, Math.min(120, Number(params.updates.buffer_minutes ?? existing.buffer_minutes))),
      max_advance_days: Math.max(1, Math.min(365, Number(params.updates.max_advance_days ?? existing.max_advance_days ?? 7))),
      operating_hours_start:
        params.updates.operating_hours_start !== undefined
          ? params.updates.operating_hours_start || null
          : existing.operating_hours_start || null,
      operating_hours_end:
        params.updates.operating_hours_end !== undefined
          ? params.updates.operating_hours_end || null
          : existing.operating_hours_end || null,
      available_days:
        Array.isArray(params.updates.available_days) && params.updates.available_days.length > 0
          ? params.updates.available_days.map(Number).filter((d) => d >= 0 && d <= 6)
          : existing.available_days || [0, 1, 2, 3, 4, 5, 6],
      created_at: existing.created_at || nowIso,
      updated_at: nowIso,
    };

    store.saveQuickBookingSettings(nextSettings);

    // Optional capacity / hourly price update on parent space
    const spaceUpdates: Partial<ParkingSpace> = {};
    if (params.updates.total_capacity !== undefined) {
      spaceUpdates.total_capacity = Math.max(1, Math.min(500, Math.round(Number(params.updates.total_capacity))));
    }
    if (params.updates.hourly_rate !== undefined && Number(params.updates.hourly_rate) > 0) {
      spaceUpdates.hourly_rate = Number(params.updates.hourly_rate);
    }

    let updatedSpace = space;
    if (Object.keys(spaceUpdates).length > 0) {
      updatedSpace = (await repository.updateParkingSpace(space.id, spaceUpdates)) || {
        ...space,
        ...spaceUpdates,
      };
    }

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          await supabase.from('quick_booking_settings').upsert({
            listing_id: ensureValidUuid(space.id),
            is_enabled: nextSettings.is_enabled,
            admin_disabled: nextSettings.admin_disabled,
            minimum_duration_minutes: nextSettings.minimum_duration_minutes,
            maximum_duration_minutes: nextSettings.maximum_duration_minutes,
            duration_increment_minutes: nextSettings.duration_increment_minutes,
            minimum_notice_minutes: nextSettings.minimum_notice_minutes,
            buffer_minutes: nextSettings.buffer_minutes,
            max_advance_days: nextSettings.max_advance_days,
            operating_hours_start: nextSettings.operating_hours_start,
            operating_hours_end: nextSettings.operating_hours_end,
            available_days: nextSettings.available_days,
            updated_at: nowIso,
          }, { onConflict: 'listing_id' });
        } catch (err) {
          console.warn('[QuickBookService] saveListingSettings DB notice:', err);
        }
      }
    }

    await repository.recordAuditLog({
      operator_email: params.actorEmail,
      action: isAdmin ? 'ADMIN_QUICK_BOOK_LISTING_UPDATED' : 'OWNER_QUICK_BOOK_SETTINGS_UPDATED',
      category: 'space',
      target_id: space.id,
      target_name: space.title,
      details: `QuickBook enabled=${nextSettings.is_enabled}, adminDisabled=${nextSettings.admin_disabled}, min=${minMins}m, max=${maxMins}m, buffer=${nextSettings.buffer_minutes}m, capacity=${updatedSpace.total_capacity || 1}`,
    });

    realtimeBus.emit({
      domain: 'space',
      action: 'quick_book_settings_updated',
      entityId: space.id,
      spaceId: space.id,
      providerId: space.provider_id,
      isPublic: true,
    });

    return {
      success: true,
      settings: nextSettings,
      space: updatedSpace,
      conflicts: isDisabling || isReducingCap ? activeConflicts : [],
    };
  }

  // ------------------------------------------------------------------
  // 3. SERVER-SIDE AUTHORITATIVE PRICE QUOTING
  // ------------------------------------------------------------------
  async calculateAuthoritativeQuote(params: {
    space: ParkingSpace;
    startTime: string;
    endTime: string;
    customerId?: string;
    persistQuote?: boolean;
  }): Promise<{
    pricing: {
      durationMinutes: number;
      totalHours: number;
      baseAmount: number;
      platformFee: number;
      taxAmount: number;
      totalAmount: number;
      providerPayoutAmount: number;
      commissionRateUsed: number;
      commissionSourceUsed?: string;
      gstRateUsed: number;
      currency: string;
    };
    quote?: BookingPriceQuote;
  }> {
    const calc = await repository.calculatePricingWithPolicy(
      params.space,
      params.startTime,
      params.endTime,
      { instantProrate: true }
    );

    const startMs = new Date(params.startTime).getTime();
    const endMs = new Date(params.endTime).getTime();
    const durationMinutes = Math.max(15, Math.round((endMs - startMs) / 60_000));
    const settings = getLocalStore().getPlatformSettings();

    const breakdown = {
      durationMinutes,
      totalHours: calc.totalHours,
      baseAmount: calc.baseAmount,
      platformFee: calc.platformFee,
      taxAmount: calc.taxAmount,
      totalAmount: calc.totalAmount,
      providerPayoutAmount: calc.providerPayoutAmount,
      commissionRateUsed: calc.commissionRateApplied,
      commissionSourceUsed: calc.commissionSource || 'global_default',
      gstRateUsed: 0,
      currency: 'INR',
    };

    if (!params.persistQuote || !params.customerId) {
      return { pricing: breakdown };
    }

    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 6 * 60_000).toISOString();
    const quote: BookingPriceQuote = {
      id: crypto.randomUUID(),
      customer_id: params.customerId,
      listing_id: params.space.id,
      start_at: params.startTime,
      end_at: params.endTime,
      duration_minutes: durationMinutes,
      pricing_breakdown: breakdown,
      total_amount: breakdown.totalAmount,
      currency: 'INR',
      expires_at: expiresIso,
      created_at: nowIso,
    };

    getLocalStore().saveBookingPriceQuote(quote);

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          await supabase.from('booking_price_quotes').insert({
            id: quote.id,
            customer_id: ensureValidUuid(quote.customer_id),
            listing_id: ensureValidUuid(quote.listing_id),
            start_at: quote.start_at,
            end_at: quote.end_at,
            duration_minutes: quote.duration_minutes,
            pricing_breakdown: quote.pricing_breakdown,
            total_amount: quote.total_amount,
            currency: 'INR',
            expires_at: quote.expires_at,
          });
        } catch {
          // Non-blocking if migration pending
        }
      }
    }

    return { pricing: breakdown, quote };
  }

  // ------------------------------------------------------------------
  // 4. PROGRESSIVE NEARBY QUICK BOOK DISCOVERY (1 -> 2 -> 3 -> 5 KM)
  // ------------------------------------------------------------------
  async discoverNearbyQuickBookSpaces(params: {
    lat?: number;
    lng?: number;
    cityId?: string;
    cityName?: string;
    destination?: string;
    startTime?: string;
    endTime?: string;
    vehicleType?: VehicleType;
    sortBy?: 'distance_asc' | 'price_asc' | 'price_desc';
    excludeCustomerId?: string;
    requestedRadiusKm?: number;
    limit?: number;
  }): Promise<{
    globalConfig: GlobalQuickBookConfig;
    matchedRadiusKm: number | null;
    radiusStepsTried: number[];
    cityName: string | null;
    results: QuickBookCandidateResult[];
  }> {
    const globalConfig = await this.getGlobalConfig();
    const hasCoords =
      typeof params.lat === 'number' &&
      typeof params.lng === 'number' &&
      !isNaN(params.lat) &&
      !isNaN(params.lng);

    const { spaces, city } = await locationRepo.searchApprovedSpacesStrict({
      cityId: params.cityId && params.cityId !== 'all' ? params.cityId : undefined,
      cityName: params.cityName && params.cityName !== 'all' ? params.cityName : undefined,
      locality: params.destination?.trim() || undefined,
      vehicleType: params.vehicleType,
      lat: hasCoords ? params.lat : undefined,
      lng: hasCoords ? params.lng : undefined,
      limit: 150,
      offset: 0,
    });

    if (!globalConfig.quickBookEnabled) {
      return {
        globalConfig,
        matchedRadiusKm: null,
        radiusStepsTried: [],
        cityName: city?.name || params.cityName || null,
        results: [],
      };
    }

    const qbMap = await this.getBatchListingSettings(spaces);

    // Filter strictly to Quick-Book-enabled & approved/active spaces
    const quickBookCandidates = spaces.filter((sp) => {
      if (sp.status !== 'approved' || !sp.is_active) return false;
      if (sp.availability_status === 'closed' || sp.admin_availability_override === 'force_closed') return false;
      const qb = qbMap.get(sp.id) || defaultListingQuickBookSettings(sp);
      return qb.is_enabled && !qb.admin_disabled;
    });

    // Attach real GPS distances when coordinates provided
    const withDistance = quickBookCandidates.map((sp) => {
      let distanceKm: number | null = null;
      let walkingTimeMinutes: number | null = null;
      let drivingTimeMinutes: number | null = null;
      let distanceText: string | null = null;

      if (hasCoords && sp.property?.latitude && sp.property?.longitude) {
        distanceKm = calculateDistanceKm(
          params.lat!,
          params.lng!,
          Number(sp.property.latitude),
          Number(sp.property.longitude)
        );
        const formatted = formatDistanceInfo(distanceKm);
        distanceText = formatted.distanceText;
        walkingTimeMinutes = formatted.walkingTimeMinutes;
        drivingTimeMinutes = formatted.drivingTimeMinutes;
      }

      return { sp, distanceKm, distanceText, walkingTimeMinutes, drivingTimeMinutes };
    });

    // Progressive radius expansion: 1 km -> 2 km -> 3 km -> 5 km (or requested max radius)
    const steps = params.requestedRadiusKm
      ? [params.requestedRadiusKm]
      : globalConfig.radiusStepsKm.length > 0
        ? globalConfig.radiusStepsKm
        : [1, 2, 3, 5];

    const radiusStepsTried: number[] = [];
    let matchedRadiusKm: number | null = null;
    let scopedCandidates = withDistance;

    if (hasCoords) {
      let bestCount = -1;
      for (const radius of steps) {
        radiusStepsTried.push(radius);
        const within = withDistance.filter(
          (item) => item.distanceKm !== null && item.distanceKm <= radius
        );
        if (within.length > bestCount) {
          scopedCandidates = within;
          if (within.length > 0 && (bestCount <= 0 || within.length > bestCount)) {
            matchedRadiusKm = radius;
          }
          bestCount = within.length;
        }
        if (within.length >= 3) {
          break;
        }
      }
      if (scopedCandidates.length === 0 && !params.requestedRadiusKm) {
        matchedRadiusKm = steps[steps.length - 1];
      }
    }

    const hasInterval = Boolean(params.startTime && params.endTime);
    const candidateSpaceIds = scopedCandidates.map((item) => item.sp.id);
    const batchEvalMap =
      hasInterval && candidateSpaceIds.length > 0
        ? await availabilityRepo.evaluateBatchSpaces(
            candidateSpaceIds,
            params.startTime!,
            params.endTime!,
            params.vehicleType,
            true
          )
        : {};

    const evaluated = await Promise.all(
      scopedCandidates.map(async (item): Promise<QuickBookCandidateResult> => {
        const qb = qbMap.get(item.sp.id) || defaultListingQuickBookSettings(item.sp);
        const capacity = Math.max(1, Number(item.sp.total_capacity || 1));

        let badge: QuickBookAvailabilityBadge = hasInterval ? 'available_now' : 'check_availability';
        let reasonCode: string | undefined;
        let availMsg: string | undefined;
        let availableSpots = capacity;
        let quotedPricing: QuickBookCandidateResult['quotedPricing'] = null;

        if (hasInterval) {
          const evalRes = batchEvalMap[item.sp.id] || { available: true };
          const quoteRes = await this.calculateAuthoritativeQuote({
            space: item.sp,
            startTime: params.startTime!,
            endTime: params.endTime!,
          });

          quotedPricing = quoteRes.pricing;
          if (evalRes.available) {
            badge = 'available_now';
          } else if (evalRes.reasonCode === 'ACTIVE_HOLD_CONFLICT') {
            badge = 'temporarily_held';
            reasonCode = evalRes.reasonCode;
            availMsg = evalRes.message;
            availableSpots = 0;
          } else {
            badge = 'unavailable';
            reasonCode = evalRes.reasonCode;
            availMsg = evalRes.message;
            availableSpots = 0;
          }
        }

        return {
          space: item.sp,
          distanceKm: item.distanceKm,
          distanceText: item.distanceText,
          walkingTimeMinutes: item.walkingTimeMinutes,
          drivingTimeMinutes: item.drivingTimeMinutes,
          availabilityBadge: badge,
          reasonCode,
          availabilityMessage: availMsg,
          quickBookSettings: qb,
          totalCapacity: capacity,
          availableSpots,
          quotedPricing,
        };
      })
    );

    // Sort: available first, then requested sort criteria
    const sortBy = params.sortBy || (hasCoords ? 'distance_asc' : 'price_asc');
    evaluated.sort((a, b) => {
      const rank = (badge: QuickBookAvailabilityBadge) =>
        badge === 'available_now' ? 0 : badge === 'check_availability' ? 1 : badge === 'temporarily_held' ? 2 : 3;
      const rDiff = rank(a.availabilityBadge) - rank(b.availabilityBadge);
      if (rDiff !== 0) return rDiff;

      if (sortBy === 'price_asc') return a.space.hourly_rate - b.space.hourly_rate;
      if (sortBy === 'price_desc') return b.space.hourly_rate - a.space.hourly_rate;
      if (a.distanceKm !== null && b.distanceKm !== null) return a.distanceKm - b.distanceKm;
      return a.space.hourly_rate - b.space.hourly_rate;
    });

    return {
      globalConfig,
      matchedRadiusKm,
      radiusStepsTried,
      cityName: city?.name || params.cityName || null,
      results: evaluated.slice(0, params.limit || 40),
    };
  }

  // ------------------------------------------------------------------
  // 5. ATOMIC QUICK BOOK HOLD + AUTHORITATIVE BOOKING CREATION
  // ------------------------------------------------------------------
  async initiateQuickBookHold(params: {
    spaceId: string;
    customerId: string;
    customerEmail?: string | null;
    customerName?: string | null;
    vehicleId?: string;
    vehiclePlate?: string;
    vehicleType?: VehicleType;
    startTime: string;
    endTime: string;
    idempotencyKey?: string;
  }): Promise<{
    success: boolean;
    bookingId?: string;
    bookingRef?: string;
    hold?: BookingHold;
    pricing?: any;
    quoteId?: string;
    vehicle?: CustomerVehicle;
    error?: string;
    reasonCode?: string;
  }> {
    const globalConfig = await this.getGlobalConfig();
    if (!globalConfig.quickBookEnabled) {
      return { success: false, error: 'Quick Book is currently paused across the marketplace.', reasonCode: 'QUICK_BOOK_DISABLED' };
    }

    const space = await repository.getSpaceById(params.spaceId);
    if (!space || space.status !== 'approved' || !space.is_active) {
      return { success: false, error: 'This parking space is unavailable.', reasonCode: 'LISTING_UNPUBLISHED' };
    }

    // Active city check
    if (space.property?.city || space.property?.city_id) {
      const activeCities = await locationRepo.getCities({ activeOnly: true });
      if (activeCities.length > 0) {
        const cityActive = activeCities.some(
          (c) =>
            (space.property?.city_id && c.id === space.property.city_id) ||
            (space.property?.city && c.name.toLowerCase() === space.property.city.trim().toLowerCase())
        );
        if (!cityActive) {
          return { success: false, error: `Parking reservations in ${space.property?.city || 'this city'} are currently paused.` };
        }
      }
    }

    // Resolve or create vehicle
    const store = getLocalStore();
    let resolvedVehicle: CustomerVehicle | undefined;
    if (params.vehicleId) {
      const custVehicles = await repository.getVehiclesByCustomer(params.customerId);
      resolvedVehicle = custVehicles.find((v) => v.id === params.vehicleId) || store.getVehicleById(params.vehicleId);
      if (resolvedVehicle && resolvedVehicle.customer_id !== params.customerId) {
        return { success: false, error: 'Unauthorized vehicle selection.' };
      }
    }
    if (!resolvedVehicle && params.vehiclePlate) {
      const cleanPlate = params.vehiclePlate.trim().toUpperCase();
      resolvedVehicle = store.findVehicleByPlate(params.customerId, cleanPlate);
      if (!resolvedVehicle) {
        const existingVehicles = await repository.getVehiclesByCustomer(params.customerId);
        resolvedVehicle = {
          id: crypto.randomUUID(),
          customer_id: params.customerId,
          vehicle_type: params.vehicleType || 'car_sedan',
          registration_number: cleanPlate,
          is_default: existingVehicles.length === 0,
          created_at: new Date().toISOString(),
        };
        await repository.createVehicle(resolvedVehicle);
      }
    }
    if (!resolvedVehicle) {
      return { success: false, error: 'Please select or enter a valid vehicle for Quick Book.' };
    }

    // Evaluate Quick Book availability authoritatively (capacity, buffer, schedule, blocks, holds)
    const evaluation = await availabilityRepo.evaluateSpace(params.spaceId, params.startTime, params.endTime, {
      excludingCustomerId: params.customerId,
      vehicleType: resolvedVehicle.vehicle_type,
      isQuickBook: true,
    });
    if (!evaluation.available) {
      return {
        success: false,
        error: evaluation.customerMessage || 'This spot is unavailable for Quick Book right now.',
        reasonCode: evaluation.reasonCode,
      };
    }

    const [providerProfile, customerProfile, quoteData] = await Promise.all([
      repository.getProviderProfile(space.provider_id),
      repository.getProfileById(params.customerId),
      this.calculateAuthoritativeQuote({
        space,
        startTime: params.startTime,
        endTime: params.endTime,
        customerId: params.customerId,
        persistQuote: true,
      }),
    ]);

    if (
      providerProfile?.verification_status === 'suspended' ||
      providerProfile?.booking_restriction_status === 'suspended' ||
      providerProfile?.booking_restriction_status === 'restricted'
    ) {
      return { success: false, error: 'This parking space is temporarily restricted from accepting bookings.' };
    }

    const holdMinutes = globalConfig.defaultHoldMinutes || 5;
    const hold = await repository.createHold(
      params.spaceId,
      params.customerId,
      params.startTime,
      params.endTime,
      holdMinutes,
      {
        vehicleId: resolvedVehicle.id,
        bookingType: 'instant',
        source: 'quick_book',
        idempotencyKey: params.idempotencyKey || null,
        quotedPricingJson: quoteData.pricing as unknown as Record<string, unknown>,
        isQuickBook: true,
      }
    );

    if (!hold) {
      return {
        success: false,
        error: 'Unable to lock this spot right now. Another driver may have just reserved it.',
        reasonCode: 'ACTIVE_HOLD_CONFLICT',
      };
    }

    // Idempotent reuse: if a booking already points to this active hold, return it
    if (hold.booking_id) {
      const existingBk = await repository.getBookingById(hold.booking_id);
      if (existingBk && existingBk.status === 'hold_pending') {
        return {
          success: true,
          bookingId: existingBk.id,
          bookingRef: existingBk.booking_reference,
          hold,
          pricing: quoteData.pricing,
          quoteId: quoteData.quote?.id,
          vehicle: resolvedVehicle,
        };
      }
    }

    const bookingId = crypto.randomUUID();
    const bookingRef =
      'PKB-QB-' +
      new Date().toISOString().slice(2, 10).replace(/-/g, '') +
      '-' +
      Math.random().toString(36).substring(2, 6).toUpperCase();

    const displayNameRaw = params.customerName || customerProfile?.full_name || 'Verified Driver';
    const parts = displayNameRaw.trim().split(' ');
    const maskedName = parts.length > 1 ? `${parts[0]} ${parts[1][0]}.` : displayNameRaw;

    const booking: Booking = {
      id: bookingId,
      booking_reference: bookingRef,
      booking_customer_reference: 'PBN-REF-' + Math.random().toString(36).substring(2, 10).toUpperCase(),
      customer_display_name: maskedName,
      customer_public_id: customerProfile?.customer_public_id || null,
      owner_public_id: space.owner_public_id || providerProfile?.owner_public_id || null,
      space_public_id: space.space_public_id || space.id,
      space_id: space.id,
      customer_id: params.customerId,
      provider_id: space.provider_id,
      vehicle_id: resolvedVehicle.id,
      start_time: params.startTime,
      end_time: params.endTime,
      scheduled_start_at: params.startTime,
      scheduled_end_at: params.endTime,
      status: 'hold_pending',
      booking_state: 'pending_payment',
      payment_status: 'pending',
      cancellation_status: null,
      refund_status: 'not_applicable',
      captured_amount: 0,
      refunded_amount: 0,
      checkout_status: 'PENDING',
      occupancy_status: 'reserved',
      customer_response_status: 'none',
      total_hours: quoteData.pricing.totalHours,
      base_amount: quoteData.pricing.baseAmount,
      platform_fee: quoteData.pricing.platformFee,
      tax_amount: quoteData.pricing.taxAmount,
      total_amount: quoteData.pricing.totalAmount,
      provider_payout_amount: quoteData.pricing.providerPayoutAmount,
      gross_amount_paise: inrToPaise(quoteData.pricing.totalAmount),
      commission_percentage: Number((quoteData.pricing.commissionRateUsed * 100).toFixed(2)),
      commission_rate: quoteData.pricing.commissionRateUsed,
      platform_commission_paise: inrToPaise(quoteData.pricing.platformFee),
      owner_share_paise: inrToPaise(quoteData.pricing.providerPayoutAmount),
      commission_source: (quoteData.pricing.commissionSourceUsed as 'global_default' | 'owner_override') || 'global_default',
      booking_type: 'instant',
      source: 'quick_book',
      hold_id: hold.id,
      quote_id: quoteData.quote?.id || null,
      duration_minutes: quoteData.pricing.durationMinutes,
      pricing_snapshot_json: quoteData.pricing as unknown as Record<string, unknown>,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    try {
      await repository.createBooking(booking);
    } catch (err) {
      await repository.releaseHold(params.spaceId, params.customerId);
      return {
        success: false,
        error:
          err instanceof Error
            ? err.message
            : 'Unable to persist Quick Book reservation. Please try again.',
      };
    }

    // Link booking_id onto the hold
    store.updateHoldRecord(hold.id, { booking_id: bookingId });
    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          await supabase
            .from('booking_holds')
            .update({ booking_id: ensureValidUuid(bookingId) })
            .eq('id', ensureValidUuid(hold.id));
        } catch {}
      }
    }

    // Keep temporary hold invisible from customer/owner/admin booking panels until payment is confirmed
    await repository.recordAuditLog({
      operator_email: params.customerEmail || 'customer',
      action: 'QUICK_BOOK_HOLD_CREATED',
      category: 'booking',
      target_id: bookingId,
      target_name: bookingRef,
      details: `${holdMinutes}-minute Quick Book hold created for ${space.title}. Duration: ${quoteData.pricing.durationMinutes}m, Total: ₹${quoteData.pricing.totalAmount}`,
    });

    return {
      success: true,
      bookingId,
      bookingRef,
      hold,
      pricing: quoteData.pricing,
      quoteId: quoteData.quote?.id,
      vehicle: resolvedVehicle,
    };
  }

  // ------------------------------------------------------------------
  // 6. HOLD VALIDATION & EXPIRY RECONCILIATION
  // ------------------------------------------------------------------
  async validateActiveHoldForBooking(booking: Booking): Promise<{
    valid: boolean;
    reason?: string;
    hold?: BookingHold;
  }> {
    if (!booking.hold_id) {
      return { valid: true };
    }

    const store = getLocalStore();
    let hold: BookingHold | undefined = store.getHoldById(booking.hold_id);

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          const { data } = await supabase
            .from('booking_holds')
            .select('*')
            .eq('id', ensureValidUuid(booking.hold_id))
            .maybeSingle();
          if (data) {
            hold = data as BookingHold;
          }
        } catch {}
      }
    }

    if (!hold) {
      return { valid: false, reason: 'Temporary reservation hold could not be found.' };
    }

    if (hold.customer_id !== booking.customer_id) {
      return { valid: false, reason: 'Hold ownership verification failed.' };
    }

    if (hold.status && hold.status !== 'active' && hold.status !== 'converted') {
      return { valid: false, reason: `Hold is no longer active (status: ${hold.status}).`, hold };
    }

    if (!hold.is_active && hold.status !== 'converted') {
      return { valid: false, reason: 'Reservation hold has already been released or expired.', hold };
    }

    if (new Date(hold.expires_at).getTime() <= Date.now()) {
      await this.markHoldExpired(hold, booking);
      return {
        valid: false,
        reason: 'Your reservation hold expired before payment was confirmed.',
        hold,
      };
    }

    return { valid: true, hold };
  }

  async markHoldConverted(holdId: string | null | undefined, bookingId: string, paymentRef?: string): Promise<void> {
    if (!holdId) return;
    const nowIso = new Date().toISOString();
    getLocalStore().updateHoldRecord(holdId, {
      is_active: false,
      status: 'converted',
      booking_id: bookingId,
      payment_reference: paymentRef || null,
      updated_at: nowIso,
    });

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          await supabase
            .from('booking_holds')
            .update({
              is_active: false,
              status: 'converted',
              booking_id: ensureValidUuid(bookingId),
              payment_reference: paymentRef || null,
              updated_at: nowIso,
            })
            .eq('id', ensureValidUuid(holdId));
        } catch {}
      }
    }
  }

  async markHoldExpired(hold: BookingHold, booking?: Booking): Promise<void> {
    const nowIso = new Date().toISOString();
    getLocalStore().updateHoldRecord(hold.id, {
      is_active: false,
      status: 'expired',
      updated_at: nowIso,
    });

    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          await supabase
            .from('booking_holds')
            .update({ is_active: false, status: 'expired', updated_at: nowIso })
            .eq('id', ensureValidUuid(hold.id));
        } catch {}
      }
    }

    if (booking && booking.status === 'hold_pending') {
      await repository.updateBookingStatus(booking.id, 'expired', 'Reservation hold expired');
      await notificationService.sendNotification({
        userId: booking.customer_id,
        recipientRole: 'customer',
        eventType: 'QUICK_BOOK_HOLD_EXPIRED',
        title: 'Reservation Hold Expired',
        message: `Your hold for ${booking.booking_reference} expired before payment completion. Search again to lock an available bay.`,
        bookingId: booking.id,
        link: '/quick-book',
        idempotencyKey: `qb_hold_expired:${hold.id}`,
        skipPush: true,
      });
    }
  }

  async handleLatePaymentAfterHoldExpiry(params: {
    booking: Booking;
    paymentId: string;
    amountInr: number;
    reason: string;
  }): Promise<void> {
    const { booking, paymentId, amountInr, reason } = params;
    await repository.updateBookingStatus(booking.id, 'payment_failed', reason);
    await overstayRepo.updateBookingOverstayState(booking.id, {
      status: 'payment_failed',
      booking_state: 'cancelled',
      payment_status: 'captured',
    });

    const txRes = await cancellationRepo.recordCapturedPaymentTransaction({
      bookingId: booking.id,
      razorpayOrderId: `expired_hold_${booking.id.slice(0, 8)}`,
      razorpayPaymentId: paymentId,
      razorpaySignature: 'verified_post_expiry_reconciliation',
      amount: amountInr,
      method: 'razorpay',
    });

    await cancellationRepo.initiateProviderRefund({
      booking,
      amountInr,
      refundType: 'payment_failure',
      reason: `Payment captured after hold expiration (${reason})`,
      adminId: booking.customer_id,
      adminEmail: 'system-hold-reconcile@parkbnb.in',
      idempotencyKey: `expired_hold_refund:${booking.id}:${paymentId}`,
      paymentTransaction: txRes.transaction,
    });

    await notificationService.sendNotification({
      userId: booking.customer_id,
      recipientRole: 'customer',
      eventType: 'QUICK_BOOK_PAYMENT_REVERSAL',
      title: 'Booking Not Confirmed — Refund Initiated',
      message: `Your hold for ${booking.booking_reference} expired before payment verification, so no booking was created. A refund has been initiated.`,
      bookingId: booking.id,
      link: '/account/payments',
      idempotencyKey: `qb_expired_refund_cust:${booking.id}:${paymentId}`,
      skipPush: true,
    });

    await notificationService.notifyAdmins({
      eventType: 'PAYMENT_RECONCILIATION_REQUIRED',
      title: `Late Payment After Hold Expiry (${booking.booking_reference})`,
      message: `Payment ${paymentId} captured after hold expiration. Reversal/refund initiated cleanly without false booking confirmation.`,
      bookingId: booking.id,
      link: '/admin/cancellations',
      idempotencyKey: `qb_expired_refund_admin:${booking.id}:${paymentId}`,
    });
  }

  // ------------------------------------------------------------------
  // 7. ADMIN MONITORING WORKSPACE
  // ------------------------------------------------------------------
  async getAdminQuickBookWorkspace(): Promise<{
    globalConfig: GlobalQuickBookConfig;
    quickBookBookings: Booking[];
    holds: BookingHold[];
    spacesWithSettings: Array<{ space: ParkingSpace; settings: QuickBookingSettings }>;
  }> {
    const [globalConfig, allBookings, allSpaces] = await Promise.all([
      this.getGlobalConfig(),
      repository.getAllBookings(300),
      repository.getAllSpaces(),
    ]);

    const settingsMap = await this.getBatchListingSettings(allSpaces);

    let holds: BookingHold[] = getLocalStore().getAllHolds();
    if (this.isLivePostgres()) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          const { data } = await supabase
            .from('booking_holds')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(150);
          if (data) {
            holds = data as BookingHold[];
          }
        } catch {}
      }
    }

    const quickBookBookings = allBookings.filter(
      (b) =>
        isBookingPaymentConfirmed(b) &&
        (b.source === 'quick_book' || b.booking_type === 'instant' || b.booking_reference?.startsWith('PKB-QB-'))
    );

    const spacesWithSettings = allSpaces.map((sp) => ({
      space: sp,
      settings: settingsMap.get(sp.id) || defaultListingQuickBookSettings(sp),
    }));

    return {
      globalConfig,
      quickBookBookings,
      holds,
      spacesWithSettings,
    };
  }
}

export const quickBookService = new QuickBookService();
