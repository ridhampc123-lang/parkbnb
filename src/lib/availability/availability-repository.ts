import crypto from 'crypto';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import {
  DEFAULT_OVERSTAY_POLICY,
  resolveOwnerOverstayPolicy,
} from '@/lib/overstay/overstay-engine';
import {
  ParkingSpace,
  WeeklyScheduleRule,
  AvailabilityBlock,
  AvailabilityAuditLog,
  Booking,
  BookingHold,
  VehicleType,
  OwnerOverstayPolicy,
  QuickBookingSettings,
} from '@/types/database';
import {
  evaluateSpaceAvailability,
  AvailabilityEvaluationResult,
} from './availability-engine';
import { DEFAULT_PARKING_TIMEZONE, localDateTimeToUtcIso } from './timezone';

function isSchemaFallbackError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || '');
  return (
    err.code === 'PGRST204' ||
    err.code === 'PGRST205' ||
    err.code === '42P01' ||
    msg.includes('Could not find the table') ||
    msg.includes('column')
  );
}

/**
 * Per-space async mutex to serialize concurrent reservation/hold/block mutations in Node.js,
 * complementing PostgreSQL's row-level locks and GiST exclusion constraints.
 */
const spaceLockQueues = new Map<string, Promise<unknown>>();

export async function withSpaceConcurrencyLock<T>(
  spaceId: string,
  task: () => Promise<T>
): Promise<T> {
  const lockKey = ensureValidUuid(spaceId);
  const previous = spaceLockQueues.get(lockKey) || Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  spaceLockQueues.set(lockKey, previous.then(() => current));

  await previous;
  try {
    return await task();
  } finally {
    release();
    if (spaceLockQueues.get(lockKey) === current) {
      spaceLockQueues.delete(lockKey);
    }
  }
}

export class AvailabilityRepository {
  private static instance: AvailabilityRepository | null = null;

  public static getInstance(): AvailabilityRepository {
    if (!AvailabilityRepository.instance) {
      AvailabilityRepository.instance = new AvailabilityRepository();
    }
    return AvailabilityRepository.instance;
  }

  private async getClient() {
    return getSupabaseServiceRoleClient() || (await getSupabaseServerClient());
  }

  private isLivePostgres(): boolean {
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;
    return !isTest;
  }

  // -------------------------------------------------------------
  // 1. FETCH RULES, BLOCKS, HOLDS, BOOKINGS & AUDIT LOGS
  // -------------------------------------------------------------
  async getWeeklyRules(spaceId: string): Promise<WeeklyScheduleRule[]> {
    const validId = ensureValidUuid(spaceId);
    const supabase = await this.getClient();

    if (supabase && this.isLivePostgres()) {
      try {
        const { data, error } = await supabase
          .from('availability_rules')
          .select('*')
          .eq('space_id', validId)
          .order('day_of_week', { ascending: true });

        if (!error && data) {
          const rules = data.map((r: any) => ({
            id: r.id,
            space_id: r.space_id,
            day_of_week: Number(r.day_of_week),
            start_time: String(r.start_time).slice(0, 5),
            end_time: String(r.end_time).slice(0, 5),
            is_enabled: r.is_enabled !== false,
            is_recurring: r.is_recurring !== false,
            updated_at: r.updated_at,
          })) as WeeklyScheduleRule[];
          getLocalStore().setWeeklyRules(spaceId, rules);
          return rules;
        }
      } catch (e) {
        console.warn('[AvailabilityRepo] getWeeklyRules notice:', e);
      }
    }

    return getLocalStore().getWeeklyRules(spaceId);
  }

  async getSpaceBlocks(spaceId: string): Promise<AvailabilityBlock[]> {
    const validId = ensureValidUuid(spaceId);
    const supabase = await this.getClient();

    if (supabase && this.isLivePostgres()) {
      try {
        const { data, error } = await supabase
          .from('provider_blocks')
          .select('*')
          .eq('space_id', validId)
          .order('start_time', { ascending: true });

        if (!error && data) {
          const space = await repository.getSpaceById(spaceId);
          return (data as any[])
            .filter((b) => b.is_active !== false)
            .map((b) => ({
              id: b.id,
              space_id: b.space_id,
              provider_id: b.created_by || space?.provider_id || '',
              block_type: b.block_type || 'time_range',
              start_time: b.start_time,
              end_time: b.end_time,
              reason: b.reason || 'Owner unavailable',
              private_note: b.private_note || b.reason || null,
              is_active: b.is_active !== false,
              created_by: b.created_by,
              created_at: b.created_at,
              updated_at: b.updated_at,
            }));
        }
      } catch (e) {
        console.warn('[AvailabilityRepo] getSpaceBlocks notice:', e);
      }
    }

    return getLocalStore().getAvailabilityBlocks(spaceId).filter((b) => b.is_active !== false);
  }

  async getProviderBlocks(providerId: string): Promise<AvailabilityBlock[]> {
    const validProviderId = ensureValidUuid(providerId);
    const supabase = await this.getClient();

    if (supabase && this.isLivePostgres()) {
      try {
        const { data: spaces } = await supabase
          .from('parking_spaces')
          .select('id, provider_id')
          .eq('provider_id', validProviderId);

        const spaceIds = (spaces || []).map((s: any) => s.id);
        if (spaceIds.length > 0) {
          const { data: blocksData, error } = await supabase
            .from('provider_blocks')
            .select('*')
            .in('space_id', spaceIds)
            .order('start_time', { ascending: true });

          if (!error && blocksData) {
            return (blocksData as any[])
              .filter((b) => b.is_active !== false)
              .map((b) => ({
                id: b.id,
                space_id: b.space_id,
                provider_id: providerId,
                block_type: b.block_type || 'time_range',
                start_time: b.start_time,
                end_time: b.end_time,
                reason: b.reason || 'Owner unavailable',
                private_note: b.private_note || b.reason || null,
                is_active: b.is_active !== false,
                created_by: b.created_by,
                created_at: b.created_at,
              }));
          }
        }
      } catch (e) {
        console.warn('[AvailabilityRepo] getProviderBlocks notice:', e);
      }
    }

    return getLocalStore().getAvailabilityBlocksByProvider(providerId).filter((b) => b.is_active !== false);
  }

  async getSpaceAuditLogs(spaceId?: string): Promise<AvailabilityAuditLog[]> {
    const supabase = await this.getClient();
    if (supabase && this.isLivePostgres()) {
      try {
        let query = supabase
          .from('availability_audit_logs')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(100);
        if (spaceId) {
          query = query.eq('space_id', ensureValidUuid(spaceId));
        }
        const { data, error } = await query;
        if (!error && data) {
          return data as AvailabilityAuditLog[];
        }
      } catch {
        // Fallback to local store if table isn't migrated yet
      }
    }
    return getLocalStore().getAvailabilityAuditLogs(spaceId);
  }

  async recordAvailabilityAudit(entry: Omit<AvailabilityAuditLog, 'id' | 'created_at'>): Promise<void> {
    const record: AvailabilityAuditLog = {
      id: crypto.randomUUID(),
      created_at: new Date().toISOString(),
      ...entry,
    };

    getLocalStore().recordAvailabilityAudit(record);

    const supabase = await this.getClient();
    if (supabase && this.isLivePostgres()) {
      try {
        await supabase.from('availability_audit_logs').insert({
          id: record.id,
          space_id: ensureValidUuid(record.space_id),
          actor_id: record.actor_id ? ensureValidUuid(record.actor_id) : null,
          actor_role: record.actor_role,
          action_type: record.action_type,
          previous_state: record.previous_state || null,
          new_state: record.new_state || null,
          reason: record.reason || null,
          reference_id: record.reference_id || null,
        });
      } catch {
        // Non-blocking if DDL not applied yet; also write to general audit_logs
      }
    }

    await repository.recordAuditLog({
      operator_email: `${entry.actor_role}:${entry.actor_id || 'system'}`,
      action: entry.action_type,
      category: 'space',
      target_id: entry.space_id,
      details: entry.reason || `Availability action ${entry.action_type} on space ${entry.space_id}`,
    });
  }

  // -------------------------------------------------------------
  // 2. CENTRAL AUTHORITATIVE AVAILABILITY ENGINE
  // -------------------------------------------------------------
  async evaluateSpace(
    spaceId: string,
    startTime: string,
    endTime: string,
    options?: {
      excludingCustomerId?: string;
      excludingBookingId?: string;
      isExtensionWindow?: boolean;
      vehicleType?: VehicleType;
      enforceLeadTime?: boolean;
      isQuickBook?: boolean;
    }
  ): Promise<AvailabilityEvaluationResult> {
    const store = getLocalStore();
    const space = (await repository.getSpaceById(spaceId)) || store.getSpaceById(spaceId);

    if (!space) {
      return {
        available: false,
        reasonCode: 'LISTING_UNPUBLISHED',
        customerMessage: 'Parking space not found.',
        timezone: DEFAULT_PARKING_TIMEZONE,
      };
    }

    const validSpaceId = ensureValidUuid(space.id);
    const supabase = await this.getClient();

    let rules: WeeklyScheduleRule[] = store.getWeeklyRules(space.id);
    let blocks: AvailabilityBlock[] = store.getAvailabilityBlocks(space.id);
    let bookings: Booking[] = [];
    let holds: BookingHold[] = [];
    let ownerVerified = true;
    let ownerPolicy: OwnerOverstayPolicy = DEFAULT_OVERSTAY_POLICY;
    let quickBookSettings: QuickBookingSettings | null = store.getQuickBookingSettings(space.id) || null;
    let globalQuickBookEnabled = store.getPlatformSettings().quickBookEnabled !== false;

    if (supabase && this.isLivePostgres()) {
      try {
        const [rulesRes, blocksRes, bookingsRes, holdsRes, provRes, qbRes, platRes] = await Promise.all([
          supabase.from('availability_rules').select('*').eq('space_id', validSpaceId),
          supabase.from('provider_blocks').select('*').eq('space_id', validSpaceId),
          supabase
            .from('bookings')
            .select('*')
            .eq('space_id', validSpaceId)
            .in('status', ['confirmed', 'active', 'hold_pending', 'disputed']),
          supabase
            .from('booking_holds')
            .select('*')
            .eq('space_id', validSpaceId)
            .order('created_at', { ascending: false })
            .limit(100),
          supabase
            .from('provider_profiles')
            .select('*')
            .eq('id', ensureValidUuid(space.provider_id))
            .maybeSingle(),
          supabase
            .from('quick_booking_settings')
            .select('*')
            .eq('listing_id', validSpaceId)
            .maybeSingle(),
          supabase
            .from('platform_settings')
            .select('quick_book_enabled')
            .eq('id', 'default')
            .maybeSingle(),
        ]);

        if (!rulesRes.error && rulesRes.data) {
          rules = rulesRes.data.map((r: any) => ({
            id: r.id,
            space_id: r.space_id,
            day_of_week: Number(r.day_of_week),
            start_time: String(r.start_time).slice(0, 5),
            end_time: String(r.end_time).slice(0, 5),
            is_enabled: r.is_enabled !== false,
            is_recurring: r.is_recurring !== false,
          }));
        }

        if (!blocksRes.error && blocksRes.data) {
          blocks = (blocksRes.data as any[])
            .filter((b) => b.is_active !== false)
            .map((b) => ({
              id: b.id,
              space_id: b.space_id,
              provider_id: space.provider_id,
              block_type: b.block_type || 'time_range',
              start_time: b.start_time,
              end_time: b.end_time,
              reason: b.reason || 'Unavailable',
              private_note: b.private_note || null,
              is_active: b.is_active !== false,
              created_at: b.created_at,
            }));
        }

        if (!bookingsRes.error && bookingsRes.data) {
          bookings = bookingsRes.data as Booking[];

          // Auto-heal past bookings whose end_time already passed:
          // - Unchecked-in 'confirmed' reservations expire ('expired')
          // - Checked-in 'active' sessions auto-complete ('completed')
          const nowMs = Date.now();
          const nowIso = new Date(nowMs).toISOString();
          const pastEligible = bookings.filter(
            (b) =>
              (b.status === 'confirmed' || b.status === 'active') &&
              b.checkout_status !== 'OVERSTAY_CONFIRMED' &&
              b.occupancy_status !== 'overstay_confirmed' &&
              !isNaN(new Date(b.end_time).getTime()) &&
              new Date(b.end_time).getTime() <= nowMs
          );
          const expiredNoShowIds = pastEligible
            .filter((b) => b.status === 'confirmed' && !b.check_in_at && b.checkout_status !== 'CHECKED_IN')
            .map((b) => b.id);
          const completedActiveIds = pastEligible
            .filter((b) => !(b.status === 'confirmed' && !b.check_in_at && b.checkout_status !== 'CHECKED_IN'))
            .map((b) => b.id);

          if (expiredNoShowIds.length > 0 && supabase) {
            void supabase
              .from('bookings')
              .update({
                status: 'expired',
                booking_state: 'cancelled',
                checkout_status: 'CANCELLED',
                occupancy_status: 'vacant_confirmed',
                gate_status: 'checked_out',
                departure_confirmed_at: nowIso,
                updated_at: nowIso,
              })
              .in('id', expiredNoShowIds)
              .eq('status', 'confirmed');
          }

          if (completedActiveIds.length > 0 && supabase) {
            void supabase
              .from('bookings')
              .update({
                status: 'completed',
                booking_state: 'completed',
                checkout_status: 'CHECKOUT_COMPLETED',
                occupancy_status: 'vacant_confirmed',
                gate_status: 'checked_out',
                departure_confirmed_at: nowIso,
                updated_at: nowIso,
              })
              .in('id', completedActiveIds)
              .in('status', ['confirmed', 'active']);
          }
        }
        if (!holdsRes.error && holdsRes.data) {
          holds = holdsRes.data as BookingHold[];
        }

        // Auto-heal expired/released hold_pending bookings in DB so stale unconfirmed holds never linger
        if (bookings.length > 0 && supabase) {
          const nowMsForHold = Date.now();
          const nowIsoForHold = new Date(nowMsForHold).toISOString();
          const holdMap = new Map<string, BookingHold>(holds.map((h) => [h.id, h]));
          const staleHoldPendingIds = bookings
            .filter((b) => {
              if (b.status !== 'hold_pending') return false;
              const linked = b.hold_id ? holdMap.get(b.hold_id) : undefined;
              if (linked) {
                return (
                  !linked.is_active ||
                  (linked.status && linked.status !== 'active') ||
                  new Date(linked.expires_at).getTime() <= nowMsForHold
                );
              }
              if (b.hold_id && holds.length > 0) {
                return true;
              }
              const timeoutMs =
                (b.source === 'quick_book' || b.booking_type === 'instant' ? 5 : 10) * 60_000;
              return new Date(b.created_at).getTime() + timeoutMs <= nowMsForHold;
            })
            .map((b) => b.id);

          if (staleHoldPendingIds.length > 0) {
            bookings = bookings.filter((b) => !staleHoldPendingIds.includes(b.id));
            void supabase
              .from('bookings')
              .update({
                status: 'expired',
                booking_state: 'cancelled',
                checkout_status: 'CANCELLED',
                occupancy_status: 'vacant_confirmed',
                updated_at: nowIsoForHold,
              })
              .in('id', staleHoldPendingIds)
              .eq('status', 'hold_pending');
          }
        }
        if (!provRes.error && provRes.data) {
          ownerVerified =
            provRes.data.verification_status !== 'suspended' &&
            provRes.data.verification_status !== 'rejected';
          ownerPolicy = resolveOwnerOverstayPolicy(provRes.data as any);
        }
        if (!qbRes.error && qbRes.data) {
          quickBookSettings = qbRes.data as QuickBookingSettings;
          store.saveQuickBookingSettings(quickBookSettings, false);
        }
        if (!platRes.error && platRes.data && typeof platRes.data.quick_book_enabled === 'boolean') {
          globalQuickBookEnabled = platRes.data.quick_book_enabled;
        }
      } catch (e) {
        console.warn('[AvailabilityRepo] evaluateSpace DB lookup warning:', e);
      }
    } else {
      // Offline / unit test mode: read from store
      bookings = store.getAllBookings().filter((b) => b.space_id === space.id || b.space_id === spaceId);
      const prov = store.getProviderProfile(space.provider_id);
      if (prov) {
        ownerVerified = prov.verification_status !== 'suspended' && prov.verification_status !== 'rejected';
        ownerPolicy = resolveOwnerOverstayPolicy(prov);
      }
      // Also run store hold & booking check via store.evaluateAvailability when in test mode
      return store.evaluateAvailability(
        spaceId,
        startTime,
        endTime,
        options?.excludingCustomerId,
        options?.vehicleType,
        options?.excludingBookingId,
        options?.isExtensionWindow,
        options?.isQuickBook
      );
    }

    const platformSettings = store.getPlatformSettings();

    return evaluateSpaceAvailability({
      space,
      startTime,
      endTime,
      excludingCustomerId: options?.excludingCustomerId,
      excludingBookingId: options?.excludingBookingId,
      isExtensionWindow: options?.isExtensionWindow,
      vehicleType: options?.vehicleType,
      rules,
      blocks,
      bookings,
      holds,
      emergencyMaintenanceMode: platformSettings.emergencyMaintenanceMode,
      ownerVerified,
      ownerPolicy,
      enforceLeadTime: options?.enforceLeadTime,
      isQuickBook: options?.isQuickBook,
      quickBookSettings,
      globalQuickBookEnabled,
    });
  }

  /**
   * Authoritative batch availability check for customer search results.
   * Uses batched `.in(...)` queries (constant query count) in live Postgres mode
   * instead of N*8 per-space queries, while running the identical availability engine.
   */
  async evaluateBatchSpaces(
    spaceIds: string[],
    startTime: string,
    endTime: string,
    vehicleType?: VehicleType,
    isQuickBook = false
  ): Promise<Record<string, { available: boolean; reasonCode?: string; message?: string }>> {
    const result: Record<string, { available: boolean; reasonCode?: string; message?: string }> = {};
    if (spaceIds.length === 0) return result;

    const store = getLocalStore();
    const supabase = await this.getClient();

    if (!supabase || !this.isLivePostgres()) {
      await Promise.all(
        spaceIds.map(async (id) => {
          const evalRes = await this.evaluateSpace(id, startTime, endTime, { vehicleType, isQuickBook });
          result[id] = {
            available: evalRes.available,
            reasonCode: evalRes.reasonCode,
            message: evalRes.customerMessage,
          };
        })
      );
      return result;
    }

    try {
      const uuidByOriginal = new Map<string, string>();
      const validIds: string[] = [];
      for (const id of spaceIds) {
        const valid = ensureValidUuid(id);
        uuidByOriginal.set(id, valid);
        validIds.push(valid);
      }
      const uniqueValidIds = Array.from(new Set(validIds));

      const [spacesRes, rulesRes, blocksRes, bookingsRes, holdsRes, qbRes, platRes] = await Promise.all([
        supabase.from('parking_spaces').select('*').in('id', uniqueValidIds),
        supabase.from('availability_rules').select('*').in('space_id', uniqueValidIds),
        supabase.from('provider_blocks').select('*').in('space_id', uniqueValidIds),
        supabase
          .from('bookings')
          .select('*')
          .in('space_id', uniqueValidIds)
          .in('status', ['confirmed', 'active', 'hold_pending', 'disputed']),
        supabase
          .from('booking_holds')
          .select('*')
          .in('space_id', uniqueValidIds)
          .eq('is_active', true),
        supabase.from('quick_booking_settings').select('*').in('listing_id', uniqueValidIds),
        supabase
          .from('platform_settings')
          .select('quick_book_enabled, emergency_maintenance_mode')
          .eq('id', 'default')
          .maybeSingle(),
      ]);

      const spaceById = new Map<string, ParkingSpace>();
      const providerIds = new Set<string>();
      for (const sp of (spacesRes.data || []) as ParkingSpace[]) {
        spaceById.set(sp.id, sp);
        if (sp.provider_id) providerIds.add(ensureValidUuid(sp.provider_id));
      }

      const providersById = new Map<string, any>();
      if (providerIds.size > 0) {
        const { data: provData } = await supabase
          .from('provider_profiles')
          .select('*')
          .in('id', Array.from(providerIds));
        for (const p of provData || []) {
          providersById.set(p.id, p);
        }
      }

      const rulesBySpace = new Map<string, WeeklyScheduleRule[]>();
      for (const r of rulesRes.data || []) {
        const list = rulesBySpace.get(r.space_id) || [];
        list.push({
          id: r.id,
          space_id: r.space_id,
          day_of_week: Number(r.day_of_week),
          start_time: String(r.start_time).slice(0, 5),
          end_time: String(r.end_time).slice(0, 5),
          is_enabled: r.is_enabled !== false,
          is_recurring: r.is_recurring !== false,
        });
        rulesBySpace.set(r.space_id, list);
      }

      const blocksBySpace = new Map<string, AvailabilityBlock[]>();
      for (const b of (blocksRes.data || []) as any[]) {
        if (b.is_active === false) continue;
        const list = blocksBySpace.get(b.space_id) || [];
        list.push({
          id: b.id,
          space_id: b.space_id,
          provider_id: b.created_by || '',
          block_type: b.block_type || 'time_range',
          start_time: b.start_time,
          end_time: b.end_time,
          reason: b.reason || 'Unavailable',
          private_note: b.private_note || null,
          is_active: true,
          created_at: b.created_at,
        });
        blocksBySpace.set(b.space_id, list);
      }

      const bookingsBySpace = new Map<string, Booking[]>();
      for (const b of (bookingsRes.data || []) as Booking[]) {
        const list = bookingsBySpace.get(b.space_id) || [];
        list.push(b);
        bookingsBySpace.set(b.space_id, list);
      }

      const holdsBySpace = new Map<string, BookingHold[]>();
      for (const h of (holdsRes.data || []) as BookingHold[]) {
        const list = holdsBySpace.get(h.space_id) || [];
        list.push(h);
        holdsBySpace.set(h.space_id, list);
      }

      const qbBySpace = new Map<string, QuickBookingSettings>();
      for (const qb of (qbRes.data || []) as QuickBookingSettings[]) {
        qbBySpace.set(qb.listing_id, qb);
      }

      const platformSettings = store.getPlatformSettings();
      const globalQuickBookEnabled =
        typeof platRes.data?.quick_book_enabled === 'boolean'
          ? platRes.data.quick_book_enabled
          : platformSettings.quickBookEnabled !== false;
      const maintenanceEnabled =
        typeof platRes.data?.emergency_maintenance_mode === 'boolean'
          ? platRes.data.emergency_maintenance_mode
          : platformSettings.emergencyMaintenanceMode;

      for (const originalId of spaceIds) {
        const validId = uuidByOriginal.get(originalId)!;
        const space = spaceById.get(validId) || store.getSpaceById(originalId);
        if (!space) {
          result[originalId] = {
            available: false,
            reasonCode: 'LISTING_UNPUBLISHED',
            message: 'Parking space not found.',
          };
          continue;
        }

        const prov = space.provider_id ? providersById.get(ensureValidUuid(space.provider_id)) : null;
        const ownerVerified = prov
          ? prov.verification_status !== 'suspended' && prov.verification_status !== 'rejected'
          : true;
        const ownerPolicy = prov ? resolveOwnerOverstayPolicy(prov) : DEFAULT_OVERSTAY_POLICY;

        const evalRes = evaluateSpaceAvailability({
          space,
          startTime,
          endTime,
          vehicleType,
          rules: rulesBySpace.get(validId) || store.getWeeklyRules(space.id),
          blocks: blocksBySpace.get(validId) || store.getAvailabilityBlocks(space.id),
          bookings: bookingsBySpace.get(validId) || [],
          holds: holdsBySpace.get(validId) || [],
          emergencyMaintenanceMode: maintenanceEnabled,
          ownerVerified,
          ownerPolicy,
          isQuickBook,
          quickBookSettings: qbBySpace.get(validId) || store.getQuickBookingSettings(space.id) || null,
          globalQuickBookEnabled,
        });

        result[originalId] = {
          available: evalRes.available,
          reasonCode: evalRes.reasonCode,
          message: evalRes.customerMessage,
        };
      }
      return result;
    } catch (err) {
      console.warn('[AvailabilityRepo] Batched evaluateBatchSpaces fallback:', err);
      await Promise.all(
        spaceIds.map(async (id) => {
          const evalRes = await this.evaluateSpace(id, startTime, endTime, { vehicleType, isQuickBook });
          result[id] = {
            available: evalRes.available,
            reasonCode: evalRes.reasonCode,
            message: evalRes.customerMessage,
          };
        })
      );
      return result;
    }
  }

  // -------------------------------------------------------------
  // 3. OWNER QUICK OPEN / CLOSE CONTROL
  // -------------------------------------------------------------
  async setListingAvailabilityStatus(params: {
    spaceId: string;
    actorId: string;
    actorRole: string;
    availabilityStatus: 'open' | 'closed';
    reason?: string;
    isAdminOverride?: boolean;
  }): Promise<{
    success: boolean;
    space?: ParkingSpace;
    upcomingConfirmedCount?: number;
    error?: string;
  }> {
    return withSpaceConcurrencyLock(params.spaceId, async () => {
      const store = getLocalStore();
      const space = (await repository.getSpaceById(params.spaceId)) || store.getSpaceById(params.spaceId);
      if (!space) {
        return { success: false, error: 'Parking space not found.' };
      }

      const isAdmin = params.actorRole === 'admin' || params.actorRole === 'super_admin' || params.actorRole === 'operations_manager';
      if (!isAdmin && space.provider_id !== params.actorId) {
        return { success: false, error: 'Unauthorized: You do not own this parking space.' };
      }

      if (!isAdmin && space.admin_availability_override === 'force_closed' && params.availabilityStatus === 'open') {
        return {
          success: false,
          error: 'This listing has an administrative restriction placed on availability. Please contact ParkBnB Operations Support.',
        };
      }

      const previousStatus = space.availability_status || 'open';
      const nowIso = new Date().toISOString();

      const updates: Partial<ParkingSpace> = {
        availability_status: params.availabilityStatus,
        availability_updated_at: nowIso,
        availability_updated_by: params.actorId,
      };
      if (params.isAdminOverride) {
        updates.admin_availability_override = params.availabilityStatus === 'closed' ? 'force_closed' : null;
      }

      // Check existing upcoming confirmed/active bookings (NEVER cancel them!)
      const providerBookings = await repository.getBookingsByProvider(space.provider_id);
      const nowMs = Date.now();
      const upcomingConfirmed = providerBookings.filter(
        (b) =>
          b.space_id === space.id &&
          (b.status === 'confirmed' || b.status === 'active') &&
          new Date(b.end_time).getTime() > nowMs
      );

      try {
        await repository.updateParkingSpace(space.id, updates);
      } catch (err: any) {
        // Retry cleanly if migration SQL columns aren't added yet
        if (isSchemaFallbackError(err)) {
          store.updateSpace(space.id, updates);
        } else {
          return { success: false, error: err?.message || 'Failed to update listing availability status.' };
        }
      }

      const updatedSpace = store.updateSpace(space.id, updates) || { ...space, ...updates };

      await this.recordAvailabilityAudit({
        space_id: space.id,
        actor_id: params.actorId,
        actor_role: params.actorRole,
        action_type:
          params.availabilityStatus === 'closed'
            ? params.isAdminOverride
              ? 'ADMIN_FORCE_CLOSED'
              : 'OWNER_CLOSED_LISTING'
            : params.isAdminOverride
              ? 'ADMIN_RESTRICTION_CLEARED'
              : 'OWNER_OPENED_LISTING',
        previous_state: { availability_status: previousStatus },
        new_state: { availability_status: params.availabilityStatus },
        reason: params.reason || null,
      });

      return {
        success: true,
        space: updatedSpace,
        upcomingConfirmedCount: upcomingConfirmed.length,
      };
    });
  }

  // -------------------------------------------------------------
  // 4. WEEKLY RECURRING SCHEDULE MANAGEMENT
  // -------------------------------------------------------------
  async saveWeeklySchedule(params: {
    spaceId: string;
    actorId: string;
    actorRole: string;
    scheduleMode: 'every_day' | 'custom_weekly';
    timezone?: string;
    rules: Array<{
      day_of_week: number;
      start_time: string;
      end_time: string;
      is_enabled: boolean;
    }>;
  }): Promise<{
    success: boolean;
    rules?: WeeklyScheduleRule[];
    upcomingConfirmedCount?: number;
    error?: string;
  }> {
    return withSpaceConcurrencyLock(params.spaceId, async () => {
      const store = getLocalStore();
      const space = (await repository.getSpaceById(params.spaceId)) || store.getSpaceById(params.spaceId);
      if (!space) return { success: false, error: 'Parking space not found.' };

      const isAdmin = params.actorRole === 'admin' || params.actorRole === 'super_admin' || params.actorRole === 'operations_manager';
      if (!isAdmin && space.provider_id !== params.actorId) {
        return { success: false, error: 'Unauthorized: You do not own this parking space.' };
      }

      // Validate rules
      for (const r of params.rules) {
        if (r.day_of_week < 0 || r.day_of_week > 6) {
          return { success: false, error: 'Invalid weekday index.' };
        }
        if (r.is_enabled && r.start_time >= r.end_time) {
          return { success: false, error: `Invalid hours on weekday ${r.day_of_week}: Closing time must be after opening time.` };
        }
      }

      const timezone = params.timezone || space.availability_timezone || DEFAULT_PARKING_TIMEZONE;
      const nowIso = new Date().toISOString();

      const normalizedRules: WeeklyScheduleRule[] = params.rules.map((r) => ({
        id: crypto.randomUUID(),
        space_id: space.id,
        day_of_week: r.day_of_week,
        start_time: r.start_time,
        end_time: r.end_time,
        is_enabled: r.is_enabled,
        is_recurring: true,
        updated_at: nowIso,
      }));

      const supabase = await this.getClient();
      if (supabase && this.isLivePostgres()) {
        const validSpaceId = ensureValidUuid(space.id);
        try {
          await supabase
            .from('parking_spaces')
            .update({
              availability_schedule_mode: params.scheduleMode,
              availability_timezone: timezone,
              availability_updated_at: nowIso,
              availability_updated_by: ensureValidUuid(params.actorId),
            })
            .eq('id', validSpaceId);

          await supabase.from('availability_rules').delete().eq('space_id', validSpaceId);

          if (normalizedRules.length > 0) {
            const insertPayload = normalizedRules.map((r) => ({
              id: r.id,
              space_id: validSpaceId,
              day_of_week: r.day_of_week,
              start_time: r.start_time,
              end_time: r.end_time,
              is_enabled: r.is_enabled,
              is_recurring: true,
            }));
            let { error: insErr } = await supabase.from('availability_rules').insert(insertPayload);
            if (insErr && isSchemaFallbackError(insErr)) {
              // Retry without optional is_enabled column if legacy schema
              const legacyPayload = normalizedRules
                .filter((r) => r.is_enabled)
                .map((r) => ({
                  id: r.id,
                  space_id: validSpaceId,
                  day_of_week: r.day_of_week,
                  start_time: r.start_time,
                  end_time: r.end_time,
                  is_recurring: true,
                }));
              if (legacyPayload.length > 0) {
                await supabase.from('availability_rules').insert(legacyPayload);
              }
            }
          }
        } catch (e) {
          console.warn('[AvailabilityRepo] saveWeeklySchedule DB notice:', e);
        }
      }

      store.updateSpace(space.id, {
        availability_schedule_mode: params.scheduleMode,
        availability_timezone: timezone,
        availability_updated_at: nowIso,
      });
      store.setWeeklyRules(space.id, normalizedRules);

      const providerBookings = await repository.getBookingsByProvider(space.provider_id);
      const upcomingConfirmed = providerBookings.filter(
        (b) =>
          b.space_id === space.id &&
          (b.status === 'confirmed' || b.status === 'active') &&
          new Date(b.end_time).getTime() > Date.now()
      );

      await this.recordAvailabilityAudit({
        space_id: space.id,
        actor_id: params.actorId,
        actor_role: params.actorRole,
        action_type: 'WEEKLY_SCHEDULE_UPDATED',
        previous_state: { mode: space.availability_schedule_mode || 'every_day' },
        new_state: { mode: params.scheduleMode, timezone, activeRulesCount: normalizedRules.filter((r) => r.is_enabled).length },
        reason: `Schedule mode set to ${params.scheduleMode} (${timezone}).`,
      });

      return {
        success: true,
        rules: normalizedRules,
        upcomingConfirmedCount: upcomingConfirmed.length,
      };
    });
  }

  // -------------------------------------------------------------
  // 5. DATE & TIME BLOCKING WITH CONFLICT PROTECTION
  // -------------------------------------------------------------
  async createAvailabilityBlock(params: {
    spaceId: string;
    actorId: string;
    actorRole: string;
    startTime: string;
    endTime: string;
    blockType?: 'full_day' | 'time_range' | 'multi_day' | 'recurring_closure';
    reason: string;
    privateNote?: string;
  }): Promise<{ success: boolean; block?: AvailabilityBlock; error?: string; conflictRefs?: string[] }> {
    return withSpaceConcurrencyLock(params.spaceId, async () => {
      const store = getLocalStore();
      const space = (await repository.getSpaceById(params.spaceId)) || store.getSpaceById(params.spaceId);
      if (!space) return { success: false, error: 'Parking space not found.' };

      const isAdmin = params.actorRole === 'admin' || params.actorRole === 'super_admin' || params.actorRole === 'operations_manager';
      if (!isAdmin && space.provider_id !== params.actorId) {
        return { success: false, error: 'Unauthorized: You do not own this parking space.' };
      }

      const reqStart = new Date(params.startTime).getTime();
      const reqEnd = new Date(params.endTime).getTime();
      if (isNaN(reqStart) || isNaN(reqEnd) || reqEnd <= reqStart) {
        return { success: false, error: 'Invalid time range: End time must be strictly after start time.' };
      }

      const supabase = await this.getClient();
      const validSpaceId = ensureValidUuid(space.id);

      // Check database bookings & active holds before permitting block
      if (supabase && this.isLivePostgres()) {
        const now = Date.now();
        const { data: dbBookings } = await supabase
          .from('bookings')
          .select('id, booking_reference, start_time, end_time, status')
          .eq('space_id', validSpaceId)
          .in('status', ['confirmed', 'active']);

        const conflicts: string[] = [];
        for (const b of dbBookings || []) {
          const bStart = new Date(b.start_time).getTime();
          const bEnd = new Date(b.end_time).getTime();
          if (reqStart < bEnd && reqEnd > bStart) {
            conflicts.push(b.booking_reference);
          }
        }
        if (conflicts.length > 0) {
          return {
            success: false,
            conflictRefs: conflicts,
            error: `Cannot block this period: Confirmed reservation (${conflicts.join(', ')}) already exists. Follow cancellation or support procedures instead.`,
          };
        }

        const { data: dbHolds } = await supabase
          .from('booking_holds')
          .select('id, start_time, end_time, expires_at')
          .eq('space_id', validSpaceId)
          .eq('is_active', true);

        for (const h of dbHolds || []) {
          if (new Date(h.expires_at).getTime() > now) {
            const hStart = new Date(h.start_time).getTime();
            const hEnd = new Date(h.end_time).getTime();
            if (reqStart < hEnd && reqEnd > hStart) {
              return {
                success: false,
                error: 'A customer is currently completing checkout for this slot. Wait for the temporary hold to conclude before blocking.',
              };
            }
          }
        }

        const blockId = crypto.randomUUID();
        const insertPayload: Record<string, unknown> = {
          id: blockId,
          space_id: validSpaceId,
          start_time: params.startTime,
          end_time: params.endTime,
          reason: params.reason,
          block_type: params.blockType || 'time_range',
          private_note: params.privateNote || params.reason,
          is_active: true,
          created_by: ensureValidUuid(params.actorId),
        };

        let { data: inserted, error: insErr } = await supabase
          .from('provider_blocks')
          .insert(insertPayload)
          .select()
          .single();

        if (insErr && isSchemaFallbackError(insErr)) {
          const retry = await supabase
            .from('provider_blocks')
            .insert({
              id: blockId,
              space_id: validSpaceId,
              start_time: params.startTime,
              end_time: params.endTime,
              reason: params.reason,
            })
            .select()
            .single();
          inserted = retry.data;
          insErr = retry.error;
        }

        if (insErr) {
          return { success: false, error: insErr.message };
        }

        const savedBlock: AvailabilityBlock = {
          id: inserted.id,
          space_id: space.id,
          provider_id: space.provider_id,
          block_type: params.blockType || 'time_range',
          start_time: inserted.start_time,
          end_time: inserted.end_time,
          reason: inserted.reason || params.reason,
          private_note: params.privateNote || params.reason,
          is_active: true,
          created_by: params.actorId,
          created_at: inserted.created_at,
        };
        store.saveAvailabilityBlockRecord(savedBlock);

        await this.recordAvailabilityAudit({
          space_id: space.id,
          actor_id: params.actorId,
          actor_role: params.actorRole,
          action_type: 'BLOCK_CREATED',
          new_state: { start_time: params.startTime, end_time: params.endTime, block_type: params.blockType },
          reason: params.reason,
          reference_id: savedBlock.id,
        });

        return { success: true, block: savedBlock };
      }

      // Store fallback (unit test / offline mode)
      const storeRes = store.createAvailabilityBlock({
        spaceId: space.id,
        providerId: space.provider_id,
        startTime: params.startTime,
        endTime: params.endTime,
        reason: params.reason,
        blockType: params.blockType,
        privateNote: params.privateNote,
      });

      if (storeRes.success && storeRes.block) {
        await this.recordAvailabilityAudit({
          space_id: space.id,
          actor_id: params.actorId,
          actor_role: params.actorRole,
          action_type: 'BLOCK_CREATED',
          new_state: { start_time: params.startTime, end_time: params.endTime, block_type: params.blockType },
          reason: params.reason,
          reference_id: storeRes.block.id,
        });
      }

      return storeRes;
    });
  }

  async deleteAvailabilityBlock(params: {
    blockId: string;
    actorId: string;
    actorRole: string;
  }): Promise<{ success: boolean; spaceId?: string; error?: string }> {
    const supabase = await this.getClient();
    const store = getLocalStore();
    const isAdmin = params.actorRole === 'admin' || params.actorRole === 'super_admin' || params.actorRole === 'operations_manager';

    let targetSpaceId: string | undefined;

    if (supabase && this.isLivePostgres()) {
      const validBlockId = ensureValidUuid(params.blockId);
      const { data: existing } = await supabase
        .from('provider_blocks')
        .select('id, space_id, start_time, end_time, reason')
        .eq('id', validBlockId)
        .maybeSingle();

      if (existing) {
        targetSpaceId = existing.space_id;
        const space = await repository.getSpaceById(existing.space_id);
        if (!isAdmin && space && space.provider_id !== params.actorId) {
          return { success: false, error: 'Unauthorized to remove this block.' };
        }
        await supabase.from('provider_blocks').delete().eq('id', validBlockId);
      }
    }

    const removedFromStore = store.deleteAvailabilityBlock(
      params.blockId,
      isAdmin ? undefined : params.actorId
    );

    if (!targetSpaceId && !removedFromStore) {
      return { success: false, error: 'Block not found or unauthorized.' };
    }

    if (targetSpaceId) {
      await this.recordAvailabilityAudit({
        space_id: targetSpaceId,
        actor_id: params.actorId,
        actor_role: params.actorRole,
        action_type: 'BLOCK_REMOVED',
        reference_id: params.blockId,
        reason: 'Owner removed availability block and reopened eligible slot.',
      });
    }

    return { success: true, spaceId: targetSpaceId };
  }

  // -------------------------------------------------------------
  // 6. SANITIZED CUSTOMER-SAFE BOOKED INTERVALS (NO PRIVATE NOTES!)
  // -------------------------------------------------------------
  async getPublicBusyIntervals(
    spaceId: string,
    dateStr?: string
  ): Promise<Array<{ startTime: string; endTime: string; status: 'booked' | 'held' | 'unavailable' }>> {
    const store = getLocalStore();
    const space = (await repository.getSpaceById(spaceId)) || store.getSpaceById(spaceId);
    const timezone = space?.availability_timezone || DEFAULT_PARKING_TIMEZONE;
    const intervals: Array<{ startTime: string; endTime: string; status: 'booked' | 'held' | 'unavailable' }> = [];

    let dayStartMs = -Infinity;
    let dayEndMs = Infinity;
    if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      dayStartMs = new Date(localDateTimeToUtcIso(dateStr, '00:00', timezone)).getTime();
      dayEndMs = dayStartMs + 24 * 60 * 60_000;
    }

    const overlapsSelectedDay = (startIso: string, endIso: string): boolean => {
      const sMs = new Date(startIso).getTime();
      const eMs = new Date(endIso).getTime();
      if (isNaN(sMs) || isNaN(eMs)) return false;
      return sMs < dayEndMs && eMs > dayStartMs;
    };

    const blocks = await this.getSpaceBlocks(spaceId);
    for (const blk of blocks) {
      if (blk.is_active === false) continue;
      if (overlapsSelectedDay(blk.start_time, blk.end_time)) {
        // NEVER expose private owner note/reason to customers!
        intervals.push({
          startTime: blk.start_time,
          endTime: blk.end_time,
          status: 'unavailable',
        });
      }
    }

    const nowMs = Date.now();
    const validSpaceId = ensureValidUuid(space?.id || spaceId);
    const supabase = await this.getClient();

    if (supabase && this.isLivePostgres()) {
      try {
        const [{ data: liveBookings }, { data: liveHolds }] = await Promise.all([
          supabase
            .from('bookings')
            .select('start_time, end_time, status, created_at, checkout_status, occupancy_status, hold_id, source, booking_type')
            .eq('space_id', validSpaceId)
            .in('status', ['confirmed', 'active', 'hold_pending']),
          supabase
            .from('booking_holds')
            .select('id, is_active, status, expires_at')
            .eq('space_id', validSpaceId)
            .eq('is_active', true),
        ]);

        const activeHoldMap = new Map<string, any>((liveHolds || []).map((h: any) => [h.id, h]));

        for (const b of (liveBookings || []) as any[]) {
          const bEndMs = new Date(b.end_time).getTime();
          const isOverstay =
            b.occupancy_status === 'overstay_confirmed' || b.checkout_status === 'OVERSTAY_CONFIRMED';
          if (b.status === 'hold_pending') {
            if (b.hold_id) {
              const linked = activeHoldMap.get(b.hold_id);
              if (!linked || !linked.is_active || (linked.status && linked.status !== 'active') || new Date(linked.expires_at).getTime() <= nowMs) {
                continue;
              }
            } else {
              const holdTimeoutMs =
                (b.source === 'quick_book' || b.booking_type === 'instant' ? 5 : 10) * 60_000;
              if (new Date(b.created_at).getTime() + holdTimeoutMs <= nowMs) continue;
            }
          } else if (!isOverstay && !isNaN(bEndMs) && bEndMs <= nowMs) {
            continue;
          }

          if (overlapsSelectedDay(b.start_time, b.end_time)) {
            intervals.push({
              startTime: b.start_time,
              endTime: b.end_time,
              status: b.status === 'hold_pending' ? 'held' : 'booked',
            });
          }
        }
        return intervals;
      } catch {
        // Fall through safely to store intervals
      }
    }

    const storeBooked = store.getBookedIntervals(spaceId);
    for (const item of storeBooked) {
      const endMs = new Date(item.endTime).getTime();
      if (!isNaN(endMs) && endMs <= nowMs) continue;
      if (overlapsSelectedDay(item.startTime, item.endTime)) {
        intervals.push({
          startTime: item.startTime,
          endTime: item.endTime,
          status: item.status === 'hold_pending' ? 'held' : 'booked',
        });
      }
    }

    return intervals;
  }
}

export const availabilityRepo = AvailabilityRepository.getInstance();
