import crypto from 'crypto';
import { cache } from 'react';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getLocalStore } from '@/lib/store/marketplace-store';
import {
  Profile,
  ProviderProfile,
  Property,
  ParkingSpace,
  CustomerVehicle,
  Booking,
  BookingHold,
  FinancialLedgerEntry,
  SupportTicket,
  BookingStatus,
  VehicleType,
  AuditLogEntry,
  DashboardMetrics,
  Review,
  HowItWorksGuide,
  AdminCommissionSummary,
} from '@/types/database';
import {
  generateCustomerPublicId,
  generateOwnerPublicId,
  generateBookingCustomerReference,
  maskCustomerDisplayName,
} from '@/lib/privacy/customer-privacy';
import { availabilityRepo, withSpaceConcurrencyLock } from '@/lib/availability/availability-repository';
import { DEFAULT_PARKING_TIMEZONE } from '@/lib/availability/timezone';
import { isBookingPaymentConfirmed } from '@/lib/booking/payment-visibility';
import { commissionService } from '@/lib/payments/commission-engine';

/**
 * Ensures any identifier passed to PostgreSQL UUID columns is a strictly valid RFC-4122 UUID.
 * Prevents PostgreSQL 'invalid input syntax for type uuid' errors.
 */
export function ensureValidUuid(id?: string | null): string {
  if (!id) return crypto.randomUUID();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return id;
  }
  const hash = crypto.createHash('md5').update(id).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

/**
 * Authoritative Supabase Database Repository Layer.
 * Interacts directly with live PostgreSQL tables using elevated service role execution for server actions,
 * adapts gracefully to present database columns, and syncs seamlessly with MarketplaceStore.
 */
export class SupabaseRepository {
  private static instance: SupabaseRepository | null = null;
  private adminMetricsCache: { value: DashboardMetrics; expiresAt: number } | null = null;

  public invalidateMetricsCache(): void {
    this.adminMetricsCache = null;
  }

  public static getInstance(): SupabaseRepository {
    if (!SupabaseRepository.instance) {
      SupabaseRepository.instance = new SupabaseRepository();
    }
    return SupabaseRepository.instance;
  }

  /**
   * Internal helper: Returns the privileged Supabase Service Role client for authoritative server writes,
   * falling back to the server SSR client when running in standard request context.
   */
  private async getClient() {
    return getSupabaseServiceRoleClient() || (await getSupabaseServerClient());
  }

  // -------------------------------------------------------------
  // 1. PROFILES & USER ACCOUNTS
  // -------------------------------------------------------------

  async getProfileLookupById(
    id: string
  ): Promise<
    | { status: 'found'; profile: Profile }
    | { status: 'not_found' }
    | { status: 'error' }
  > {
    const config = getSupabaseConfigStatus();
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', id)
          .single();

        if (!error && data) {
          const profile = data as Profile;
          getLocalStore().createProfile(profile, false);
          return { status: 'found', profile };
        }

        // When cloud database affirmatively returns no row, user does not exist
        if (error && error.code === 'PGRST116') {
          return { status: 'not_found' };
        }

        if (error) {
          console.warn('[Repository] getProfileLookupById db error:', error.code, error.message);
          return { status: 'error' };
        }
      } catch (e) {
        console.warn('[Repository] getProfileLookupById error:', e);
        return { status: 'error' };
      }
    }

    if (config.isConfigured) {
      return { status: 'error' };
    }

    const localProfile = getLocalStore().getProfileById(id);
    return localProfile ? { status: 'found', profile: localProfile } : { status: 'not_found' };
  }

  async getProfileById(id: string): Promise<Profile | null> {
    const result = await this.getProfileLookupById(id);
    return result.status === 'found' ? result.profile : null;
  }

  async getProfilesByIds(ids: string[]): Promise<Profile[]> {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return [];
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const validIds = uniqueIds.map((id) => ensureValidUuid(id)).slice(0, 200);
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .in('id', validIds);

        if (!error && data) {
          const profiles = data as Profile[];
          profiles.forEach((p) => getLocalStore().createProfile(p, false));
          return profiles;
        }
      } catch (e) {
        console.warn('[Repository] getProfilesByIds error:', e);
      }
    }
    const store = getLocalStore();
    return uniqueIds
      .map((id) => store.getProfileById(id))
      .filter((p): p is Profile => Boolean(p));
  }

  async getProfileByEmail(email: string): Promise<Profile | null> {
    const cleanEmail = email.trim().toLowerCase();
    const config = getSupabaseConfigStatus();
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .eq('email', cleanEmail)
          .single();

        if (!error && data) {
          const profile = data as Profile;
          getLocalStore().createProfile(profile, false);
          return profile;
        }

        if (error && error.code === 'PGRST116') {
          return null;
        }
      } catch (e) {
        console.warn('[Repository] getProfileByEmail error:', e);
      }
    }

    if (config.isConfigured) {
      return null;
    }

    return getLocalStore().getProfileByEmail(cleanEmail) || null;
  }

  async getProfileByPhone(phone: string): Promise<Profile | null> {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    if (!cleanPhone) return null;
    const config = getSupabaseConfigStatus();
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .or(`phone.eq.${cleanPhone},phone.eq.+91${cleanPhone},phone.ilike.%${cleanPhone}`)
          .limit(1);

        if (!error && data && data.length > 0) {
          const profile = data[0] as Profile;
          getLocalStore().createProfile(profile);
          return profile;
        }

        if (!error && data && data.length === 0) {
          return null;
        }

        if (error && error.code === 'PGRST116') {
          return null;
        }
      } catch (e) {
        console.warn('[Repository] getProfileByPhone error:', e);
      }
    }

    if (config.isConfigured) {
      return null;
    }

    return getLocalStore().getProfileByPhone(cleanPhone) || null;
  }

  async getAllProfiles(limit = 500): Promise<Profile[]> {
    const config = getSupabaseConfigStatus();
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          const profiles = data as Profile[];
          profiles.forEach(p => getLocalStore().createProfile(p, false));
          return profiles;
        }
      } catch (e) {
        console.warn('[Repository] getAllProfiles error:', e);
      }
    }

    if (config.isConfigured) {
      return [];
    }

    return getLocalStore().getAllProfiles();
  }

  /**
   * Authoritatively upserts a customer or provider profile into Supabase PostgreSQL.
   * Resilient to unmigrated schema columns: gracefully retries with standard columns on PGRST204.
   */
  async upsertProfile(profile: Partial<Profile> & { id: string }): Promise<Profile> {
    const store = getLocalStore();
    const existing = store.getProfileById(profile.id);
    const mergedProfile: Profile = {
      id: profile.id,
      customer_public_id: profile.customer_public_id || existing?.customer_public_id || generateCustomerPublicId(),
      full_name: profile.full_name || existing?.full_name || 'Valued Guest',
      email: profile.email || existing?.email || null,
      phone: profile.phone || existing?.phone || null,
      phone_verified: profile.phone_verified ?? existing?.phone_verified ?? false,
      phone_verified_at: profile.phone_verified_at || existing?.phone_verified_at || (profile.phone_verified ? new Date().toISOString() : undefined),
      role: profile.role || existing?.role || 'customer',
      avatar_url: profile.avatar_url || existing?.avatar_url || null,
      status: profile.status || existing?.status || 'active',
      password_hash: profile.password_hash || existing?.password_hash || null,
      password_salt: profile.password_salt || existing?.password_salt || null,
      privacy_settings: profile.privacy_settings || existing?.privacy_settings || {
        in_app_notifications: true,
      },
      created_at: existing?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // Keep memory store updated immediately
    store.createProfile(mergedProfile);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        // Attempt full insert with all privacy and persistent credential fields
        const { error } = await supabase.from('profiles').upsert({
          id: mergedProfile.id,
          customer_public_id: mergedProfile.customer_public_id,
          full_name: mergedProfile.full_name,
          email: mergedProfile.email,
          phone: mergedProfile.phone,
          phone_verified: mergedProfile.phone_verified,
          phone_verified_at: mergedProfile.phone_verified_at,
          role: mergedProfile.role,
          avatar_url: mergedProfile.avatar_url,
          status: mergedProfile.status,
          password_hash: mergedProfile.password_hash,
          password_salt: mergedProfile.password_salt,
          privacy_settings: mergedProfile.privacy_settings,
          updated_at: mergedProfile.updated_at,
        });

        if (error) {
          // If customer_public_id or privacy_settings column not yet migrated, fall back to core columns
          if (error.code === 'PGRST204') {
            await supabase.from('profiles').upsert({
              id: mergedProfile.id,
              full_name: mergedProfile.full_name,
              email: mergedProfile.email,
              phone: mergedProfile.phone,
              phone_verified: mergedProfile.phone_verified,
              role: mergedProfile.role,
              avatar_url: mergedProfile.avatar_url,
              updated_at: mergedProfile.updated_at,
            });
          } else {
            console.warn('[Repository] upsertProfile error:', error.message);
          }
        }
      } catch (err) {
        console.warn('[Repository] upsertProfile threw:', err);
      }
    }

    return mergedProfile;
  }

  async updateProfile(id: string, updates: Partial<Profile>): Promise<Profile | null> {
    const store = getLocalStore();
    const updated = store.updateProfile(id, updates);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const payload: Record<string, unknown> = {
          ...updates,
          updated_at: new Date().toISOString(),
        };

        const { error } = await supabase
          .from('profiles')
          .update(payload)
          .eq('id', id);

        if (error && error.code === 'PGRST204') {
          // Strip unmigrated columns and retry
          const safePayload: Record<string, unknown> = { updated_at: new Date().toISOString() };
          if (updates.full_name !== undefined) safePayload.full_name = updates.full_name;
          if (updates.email !== undefined) safePayload.email = updates.email;
          if (updates.phone !== undefined) safePayload.phone = updates.phone;
          if (updates.phone_verified !== undefined) safePayload.phone_verified = updates.phone_verified;
          if (updates.role !== undefined) safePayload.role = updates.role;
          if (updates.avatar_url !== undefined) safePayload.avatar_url = updates.avatar_url;

          await supabase.from('profiles').update(safePayload).eq('id', id);
        }
      } catch (e) {
        console.warn('[Repository] updateProfile error:', e);
      }
    }

    return updated || null;
  }

  async upsertProviderProfile(provider: Partial<ProviderProfile> & { id: string }): Promise<ProviderProfile> {
    const store = getLocalStore();
    const existing = store.getProviderProfile(provider.id) || (await this.getProviderProfile(provider.id));

    const mergedProvider: ProviderProfile = {
      id: provider.id,
      owner_public_id: provider.owner_public_id || existing?.owner_public_id || generateOwnerPublicId(),
      provider_type: provider.provider_type || existing?.provider_type || 'individual_residential',
      business_name: provider.business_name !== undefined ? provider.business_name : (existing?.business_name || null),
      pan_number: provider.pan_number !== undefined ? provider.pan_number : (existing?.pan_number || null),
      gstin: provider.gstin !== undefined ? provider.gstin : (existing?.gstin || null),
      verification_status: provider.verification_status || existing?.verification_status || 'approved',
      rejection_reason: provider.rejection_reason !== undefined ? provider.rejection_reason : (existing?.rejection_reason || null),
      verified_at: provider.verified_at || existing?.verified_at || ((provider.verification_status || existing?.verification_status || 'approved') === 'approved' ? new Date().toISOString() : null),
      verified_by: provider.verified_by !== undefined ? provider.verified_by : (existing?.verified_by || null),
      bank_name: provider.bank_name !== undefined ? provider.bank_name : (existing?.bank_name || null),
      bank_account_number: provider.bank_account_number !== undefined ? provider.bank_account_number : (existing?.bank_account_number || null),
      bank_account_holder: provider.bank_account_holder !== undefined ? provider.bank_account_holder : (existing?.bank_account_holder || null),
      bank_ifsc_code: provider.bank_ifsc_code !== undefined ? provider.bank_ifsc_code : (existing?.bank_ifsc_code || null),
      upi_id: provider.upi_id !== undefined ? provider.upi_id : (existing?.upi_id || null),
      payout_preference: provider.payout_preference || existing?.payout_preference || 'bank_transfer',
      commission_rate: provider.commission_rate ?? existing?.commission_rate ?? null,
      created_at: existing?.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    store.saveProviderProfile(mergedProvider);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const payload: Record<string, unknown> = {
          id: mergedProvider.id,
          provider_type: mergedProvider.provider_type,
          business_name: mergedProvider.business_name,
          pan_number: mergedProvider.pan_number,
          gstin: mergedProvider.gstin,
          verification_status: mergedProvider.verification_status,
          rejection_reason: mergedProvider.rejection_reason,
          verified_at: mergedProvider.verified_at,
          verified_by: mergedProvider.verified_by,
          bank_name: mergedProvider.bank_name,
          bank_account_number: mergedProvider.bank_account_number,
          bank_account_holder: mergedProvider.bank_account_holder,
          bank_ifsc_code: mergedProvider.bank_ifsc_code,
          updated_at: mergedProvider.updated_at,
        };
        if (mergedProvider.owner_public_id) payload.owner_public_id = mergedProvider.owner_public_id;
        if (mergedProvider.upi_id) payload.upi_id = mergedProvider.upi_id;
        if (mergedProvider.payout_preference) payload.payout_preference = mergedProvider.payout_preference;

        let { error: provErr } = await supabase.from('provider_profiles').upsert(payload);
        let attempts = 0;
        while (provErr && provErr.code === 'PGRST204' && attempts < 5) {
          attempts += 1;
          const missingColMatch = provErr.message?.match(/Could not find the '([^']+)' column/);
          if (missingColMatch?.[1] && missingColMatch[1] in payload) {
            delete payload[missingColMatch[1]];
          } else {
            delete payload.bank_name;
            delete payload.upi_id;
            delete payload.payout_preference;
          }
          const retry = await supabase.from('provider_profiles').upsert(payload);
          provErr = retry.error;
        }
        if (provErr) {
          console.warn('[Repository] upsertProviderProfile error:', provErr.message);
        }
      } catch (err) {
        console.warn('[Repository] upsertProviderProfile threw:', err);
      }
    }

    return mergedProvider;
  }

  async getProviderProfile(id: string): Promise<ProviderProfile | null> {
    const validId = ensureValidUuid(id);
    const config = getSupabaseConfigStatus();
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('provider_profiles')
          .select('*')
          .eq('id', validId)
          .single();

        if (!error && data) {
          const provider = data as ProviderProfile;
          getLocalStore().saveProviderProfile(provider, false);
          return provider;
        }

        if (error && error.code === 'PGRST116') {
          return null;
        }
      } catch (e) {
        console.warn('[Repository] getProviderProfile error:', e);
      }
    }

    if (config.isConfigured) {
      return null;
    }

    const store = getLocalStore();
    return store.getProviderProfile(id) || null;
  }

  async getAllProviderProfiles(limit = 500): Promise<ProviderProfile[]> {
    const config = getSupabaseConfigStatus();
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('provider_profiles')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          const providers = data as ProviderProfile[];
          providers.forEach((p) => getLocalStore().saveProviderProfile(p, false));
          return providers;
        }
        if (error) {
          console.warn('[Repository] getAllProviderProfiles error:', error.message);
        }
      } catch (e) {
        console.warn('[Repository] getAllProviderProfiles error:', e);
      }
    }
    if (config.isConfigured) {
      return [];
    }
    return getLocalStore().getAllProviders();
  }

  async getAllHosts(): Promise<Array<{
    profile: Profile;
    provider: ProviderProfile;
    spacesCount: number;
    activeSpacesCount: number;
    totalEarnings: number;
    unpaidBalance: number;
    spaces: ParkingSpace[];
  }>> {
    const config = getSupabaseConfigStatus();
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const [
          { data: profilesData },
          { data: providersData },
          { data: spacesData },
          { data: bookingsData },
        ] = await Promise.all([
          supabase.from('profiles').select('*').limit(1000),
          supabase.from('provider_profiles').select('*').limit(500),
          supabase.from('parking_spaces').select('*').limit(1000),
          supabase
            .from('bookings')
            .select('id, provider_id, status, provider_payout_amount')
            .in('status', ['completed', 'confirmed'])
            .limit(2000),
        ]);

        if (providersData && Array.isArray(providersData)) {
          const profilesList = (profilesData as Profile[]) || [];
          const spacesList = (spacesData as ParkingSpace[]) || [];
          const bookingsList = (bookingsData as Booking[]) || [];

          const profileMap = new Map(profilesList.map(p => [p.id, p]));
          const spacesByProvider = new Map<string, ParkingSpace[]>();
          for (const s of spacesList) {
            const arr = spacesByProvider.get(s.provider_id);
            if (arr) arr.push(s);
            else spacesByProvider.set(s.provider_id, [s]);
          }
          const earningsByProvider = new Map<string, number>();
          for (const b of bookingsList) {
            earningsByProvider.set(
              b.provider_id,
              (earningsByProvider.get(b.provider_id) || 0) + (Number(b.provider_payout_amount) || 0)
            );
          }

          const results: Array<{
            profile: Profile;
            provider: ProviderProfile;
            spacesCount: number;
            activeSpacesCount: number;
            totalEarnings: number;
            unpaidBalance: number;
            spaces: ParkingSpace[];
          }> = [];

          for (const prov of providersData as ProviderProfile[]) {
            const prof = profileMap.get(prov.id);
            // Strictly only display users whose actual role is 'provider'
            if (!prof || prof.role !== 'provider') continue;

            const hostSpaces = spacesByProvider.get(prov.id) || [];
            const totalEarnings = earningsByProvider.get(prov.id) || 0;

            results.push({
              profile: prof,
              provider: prov,
              spacesCount: hostSpaces.length,
              activeSpacesCount: hostSpaces.filter(s => s.status === 'approved' && s.is_active).length,
              totalEarnings: Math.round(totalEarnings * 100) / 100,
              unpaidBalance: 0,
              spaces: hostSpaces,
            });
          }
          return results;
        }
      } catch (err) {
        console.warn('[Repository] getAllHosts sync notice:', err);
      }
    }

    if (config.isConfigured) {
      return [];
    }

    // In isolated test/fallback environments without live database, filter strictly by provider role
    const store = getLocalStore();
    return store.getAllHosts().filter(h => h.profile && h.profile.role === 'provider');
  }

  invalidateAdminMetricsCache() {
    this.adminMetricsCache = null;
  }

  async getAdminMetrics(options?: { startDate?: string; endDate?: string }): Promise<DashboardMetrics> {
    const hasWindow = Boolean(options?.startDate || options?.endDate);
    if (
      !hasWindow &&
      process.env.NODE_ENV !== 'test' &&
      this.adminMetricsCache &&
      Date.now() < this.adminMetricsCache.expiresAt
    ) {
      return this.adminMetricsCache.value;
    }
    const windows = await this.getAdminMetricsMultiWindow(
      hasWindow && options ? { custom: options } : undefined
    );
    return hasWindow && windows.custom ? windows.custom : windows.all;
  }

  async getAdminMetricsMultiWindow(
    extraWindows?: Record<string, { startDate?: string; endDate?: string }>
  ): Promise<Record<'today' | '7days' | '30days' | 'all', DashboardMetrics> & Record<string, DashboardMetrics>> {
    const now = new Date();
    const startOfTodayIso = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
    ).toISOString();
    const days7AgoIso = new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString();
    const days30AgoIso = new Date(now.getTime() - 30 * 24 * 60 * 60_000).toISOString();

    const buildWindowMap = (
      compute: (opts?: { startDate?: string; endDate?: string }) => DashboardMetrics
    ) => {
      const out: Record<string, DashboardMetrics> = {
        today: compute({ startDate: startOfTodayIso }),
        '7days': compute({ startDate: days7AgoIso }),
        '30days': compute({ startDate: days30AgoIso }),
        all: compute(),
      };
      if (extraWindows) {
        for (const [k, v] of Object.entries(extraWindows)) {
          out[k] = compute(v);
        }
      }
      return out as Record<'today' | '7days' | '30days' | 'all', DashboardMetrics> &
        Record<string, DashboardMetrics>;
    };

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const isLive = Boolean(
          getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test'
        );
        const [
          { data: profiles },
          { data: providers },
          { data: spaces },
          { data: bookings },
          { data: ledgerRows },
          { data: activeRule },
          { count: openCancelCount, error: openCancelError },
          { count: ticketCount, error: ticketError },
          { count: totalTicketsCount, error: totalTicketsError },
        ] = await Promise.all([
          supabase.from('profiles').select('id, role, status'),
          supabase.from('provider_profiles').select('id, verification_status, commission_rate'),
          supabase.from('parking_spaces').select('id, status, is_active'),
          supabase.from('bookings').select('id, status, booking_state, payment_status, captured_amount, checkout_status, occupancy_status, total_amount, provider_payout_amount, platform_fee, tax_amount, created_at'),
          supabase.from('financial_ledger_entries').select('id, entry_type, debit_account, credit_account, amount, created_at'),
          supabase.from('commission_rules').select('rate_percentage, tax_rate_percentage').eq('is_active', true).order('created_at', { ascending: false }).limit(1).maybeSingle(),
          supabase.from('cancellation_requests').select('id', { count: 'exact', head: true }).in('status', ['submitted', 'under_review']),
          supabase.from('support_tickets').select('id', { count: 'exact', head: true }).in('status', ['open', 'in_progress']),
          supabase.from('support_tickets').select('id', { count: 'exact', head: true }),
        ]);

        const allProf = (profiles || []) as Profile[];
        const allProv = (providers || []) as ProviderProfile[];
        const allSpc = (spaces || []) as ParkingSpace[];
        const confirmedBookings = ((bookings || []) as Booking[]).filter((b) =>
          isBookingPaymentConfirmed(b)
        );
        const rawLedger = (ledgerRows || []) as FinancialLedgerEntry[];

        const totalCustomers = allProf.filter(p => p.role === 'customer').length;
        const activeCustomers = allProf.filter(p => p.role === 'customer' && p.status === 'active').length;
        const suspendedCustomers = allProf.filter(p => p.role === 'customer' && p.status === 'suspended').length;

        const totalProviders = allProv.length;
        const verifiedOwners = allProv.filter(p => p.verification_status === 'approved').length;
        const pendingOwnerVerification = allProv.filter(p => p.verification_status === 'submitted' || p.verification_status === 'under_review').length;
        const rejectedOwners = allProv.filter(p => p.verification_status === 'rejected').length;

        const totalListings = allSpc.length;
        const activeListings = allSpc.filter(s => s.status === 'approved' && s.is_active).length;
        const pendingListings = allSpc.filter(s => s.status === 'submitted' || s.status === 'under_review').length;
        const rejectedListings = allSpc.filter(s => s.status === 'rejected').length;

        const defaultRate = activeRule?.rate_percentage
          ? Number(activeRule.rate_percentage) / 100
          : getLocalStore().getPlatformSettings().platformCommissionRate;
        const gstRate = activeRule?.tax_rate_percentage
          ? Number(activeRule.tax_rate_percentage) / 100
          : getLocalStore().getPlatformSettings().gstRate;
        const round2 = (n: number) => Math.round(n * 100) / 100;
        const maintenanceMode = getLocalStore().getPlatformSettings().emergencyMaintenanceMode;

        const computeForWindow = (opts?: { startDate?: string; endDate?: string }): DashboardMetrics => {
          const localMetrics = getLocalStore().getAdminMetrics(opts);
          let allBk = confirmedBookings;
          let allLedger = rawLedger;
          if (opts?.startDate) {
            const sMs = new Date(opts.startDate).getTime();
            allBk = allBk.filter((b) => new Date(b.created_at).getTime() >= sMs);
            allLedger = allLedger.filter((e) => new Date(e.created_at).getTime() >= sMs);
          }
          if (opts?.endDate) {
            const eMs = new Date(opts.endDate).getTime();
            allBk = allBk.filter((b) => new Date(b.created_at).getTime() <= eMs);
            allLedger = allLedger.filter((e) => new Date(e.created_at).getTime() <= eMs);
          }

          const upcomingBookings = allBk.filter(b => b.status === 'confirmed').length;
          const activeBookings = allBk.filter(b => b.status === 'active').length;
          const completedBookings = allBk.filter(b => b.status === 'completed').length;
          const cancelledBookings = allBk.filter(b => typeof b.status === 'string' && b.status.includes('cancelled')).length;
          const overdueBookingsCount = allBk.filter(
            (b) =>
              b.checkout_status === 'OVERDUE_UNCONFIRMED' ||
              b.checkout_status === 'OVERSTAY_CONFIRMED' ||
              b.occupancy_status === 'overstay_confirmed'
          ).length;

          const eligible = allBk.filter(b => b.status === 'completed' || b.status === 'confirmed' || b.status === 'active');
          const paymentTotals = round2(eligible.reduce((sum, b) => sum + (Number(b.total_amount) || 0), 0));
          const adminCommissionFee = round2(eligible.reduce((sum, b) => sum + (Number(b.platform_fee) || 0), 0));
          const adminTaxCollected = round2(eligible.reduce((sum, b) => sum + (Number(b.tax_amount) || 0), 0));
          const platformRevenue = round2(adminCommissionFee + adminTaxCollected);
          const ownerPayableBalance = round2(eligible.reduce((sum, b) => sum + (Number(b.provider_payout_amount) || 0), 0));

          const commissionSummary = getLocalStore().getAdminCommissionSummary(
            allLedger.length > 0 ? allLedger : undefined,
            allBk,
            defaultRate,
            gstRate
          );

          return {
            totalCustomers,
            activeCustomers,
            suspendedCustomers,
            totalProviders,
            totalParkingOwners: totalProviders,
            verifiedOwners,
            pendingOwnerVerification,
            pendingVerifications: pendingOwnerVerification + pendingListings,
            rejectedOwners,
            totalListings,
            activeListings,
            pendingListings,
            rejectedListings,
            availableParkingSpaces: activeListings,
            totalBookings: allBk.length,
            upcomingBookings,
            activeBookings,
            completedBookings,
            cancelledBookings,
            disputedBookings: allBk.filter(b => b.status === 'disputed').length,
            overdueBookingsCount,
            paymentTotals,
            grossTransactionVolume: paymentTotals,
            platformRevenue,
            adminCommissionFee,
            adminTaxCollected,
            adminCommissionReversed: commissionSummary.commissionReversed,
            adminAccountSettled: commissionSummary.adminAccountSettled,
            adminAccountBalance: commissionSummary.adminAccountBalance,
            totalRefunded: commissionSummary.totalRefundsDisbursed,
            platformCommissionRate: defaultRate,
            gstRate,
            ownerPayableBalance,
            pendingPayouts: commissionSummary.pendingHostPayouts,
            pendingHostPayouts: commissionSummary.pendingHostPayouts,
            openDisputes:
              !ticketError && ticketCount !== null && ticketCount !== undefined
                ? Number(ticketCount)
                : isLive
                  ? 0
                  : localMetrics.openDisputes,
            refundRequests:
              !openCancelError && openCancelCount !== null && openCancelCount !== undefined
                ? Number(openCancelCount)
                : isLive
                  ? 0
                  : localMetrics.refundRequests,
            supportTickets:
              !totalTicketsError && totalTicketsCount !== null && totalTicketsCount !== undefined
                ? Number(totalTicketsCount)
                : isLive
                  ? 0
                  : localMetrics.supportTickets,
            maintenanceMode,
          };
        };

        const result = buildWindowMap(computeForWindow);
        if (process.env.NODE_ENV !== 'test') {
          this.adminMetricsCache = { value: result.all, expiresAt: Date.now() + 10_000 };
        }
        return result;
      } catch (err) {
        console.warn('[Repository] getAdminMetrics error:', err);
      }
    }

    return buildWindowMap((opts) => getLocalStore().getAdminMetrics(opts));
  }

  // -------------------------------------------------------------
  // 2. PARKING SPACES & PROPERTIES
  // -------------------------------------------------------------

  async getApprovedSpaces(filters?: {
    city?: string;
    cityId?: string;
    area?: string;
    vehicleType?: VehicleType;
  }): Promise<ParkingSpace[]> {
    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      try {
        let query = supabase
          .from('parking_spaces')
          .select(`
            *,
            property:properties!inner (*),
            photos:parking_space_photos (*)
          `)
          .eq('status', 'approved')
          .eq('is_active', true)
          .order('created_at', { ascending: false })
          .limit(300);

        if (filters?.city) {
          query = query.ilike('properties.city', filters.city.trim());
        }

        // Run active cities lookup and spaces query in parallel
        const [{ data: activeCitiesData }, { data, error }] = await Promise.all([
          supabase.from('cities').select('id, name, is_active').eq('is_active', true),
          query,
        ]);

        const activeCityNames = new Set(
          (activeCitiesData || []).map((c: any) => String(c.name || '').trim().toLowerCase())
        );
        const activeCityIds = new Set(
          (activeCitiesData || []).map((c: any) => String(c.id))
        );

        if (!error && data) {
          let spaces = data as unknown as ParkingSpace[];
          spaces.forEach(s => getLocalStore().createSpace(s, false));

          // Enforce active city boundary isolation
          if (activeCityNames.size > 0) {
            spaces = spaces.filter(s => {
              const pCity = (s.property?.city || '').trim().toLowerCase();
              const pCityId = s.property?.city_id;
              if (pCityId && activeCityIds.size > 0) {
                return activeCityIds.has(pCityId) || activeCityNames.has(pCity);
              }
              return pCity ? activeCityNames.has(pCity) : true;
            });
          }

          if (filters) {
            if (filters.cityId) {
              const matchedCity = (activeCitiesData || []).find((c: any) => c.id === filters.cityId);
              if (!matchedCity) {
                return [];
              }
              const targetName = String(matchedCity.name || '').trim().toLowerCase();
              spaces = spaces.filter(
                s =>
                  s.property?.city_id === filters.cityId ||
                  (s.property?.city || '').trim().toLowerCase() === targetName
              );
            }
            if (filters.city) {
              const target = filters.city.trim().toLowerCase();
              spaces = spaces.filter(s => (s.property?.city || '').trim().toLowerCase() === target);
            }
            if (filters.area) {
              spaces = spaces.filter(s => s.property?.area?.toLowerCase().includes(filters.area!.toLowerCase()));
            }
            if (filters.vehicleType) {
              spaces = spaces.filter(s => !s.vehicle_types || s.vehicle_types.includes(filters.vehicleType!));
            }
          }
          return spaces;
        }
      } catch (e) {
        console.warn('[Repository] getApprovedSpaces error:', e);
      }
    }
    if (getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test') {
      return [];
    }
    let spaces = getLocalStore().getApprovedPublicSpaces();
    const activeStoreCities = getLocalStore().getCities().filter(c => c.is_active);
    if (activeStoreCities.length > 0) {
      const activeNames = new Set(activeStoreCities.map(c => c.name.trim().toLowerCase()));
      const activeIds = new Set(activeStoreCities.map(c => c.id));
      spaces = spaces.filter(s => {
        const cName = (s.property?.city || '').trim().toLowerCase();
        const cId = s.property?.city_id;
        return (cId && activeIds.has(cId)) || activeNames.has(cName);
      });
    }
    if (!filters) return spaces;
    return spaces.filter(s => {
      if (filters.cityId) {
        const targetCity = getLocalStore().getCityById(filters.cityId);
        if (!targetCity || !targetCity.is_active) return false;
        const matchesId = s.property?.city_id === filters.cityId;
        const matchesName = (s.property?.city || '').trim().toLowerCase() === targetCity.name.trim().toLowerCase();
        if (!matchesId && !matchesName) return false;
      }
      if (filters.city && (s.property?.city || '').trim().toLowerCase() !== filters.city.trim().toLowerCase()) return false;
      if (filters.area && !s.property?.area.toLowerCase().includes(filters.area.toLowerCase())) return false;
      if (filters.vehicleType && s.vehicle_types && !s.vehicle_types.includes(filters.vehicleType)) return false;
      return true;
    });
  }

  async getAllSpaces(limit = 500): Promise<ParkingSpace[]> {
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('parking_spaces')
          .select(`
            *,
            property:properties (*),
            photos:parking_space_photos (*)
          `)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          const spaces = data as unknown as ParkingSpace[];
          spaces.forEach(s => getLocalStore().createSpace(s, false));
          return spaces;
        }
      } catch (e) {
        console.warn('[Repository] getAllSpaces error:', e);
      }
    }
    if (getSupabaseConfigStatus().isConfigured) {
      return [];
    }
    return getLocalStore().getAllSpaces();
  }

  async getSpaceById(id: string): Promise<ParkingSpace | null> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const validId = ensureValidUuid(id);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        let query = supabase
          .from('parking_spaces')
          .select(`
            *,
            property:properties (*),
            photos:parking_space_photos (*)
          `);

        if (isUuid) {
          query = query.or(`id.eq.${id},space_public_id.eq.${id}`);
        } else {
          query = query.or(`space_public_id.eq.${id},id.eq.${validId}`);
        }

        const { data, error } = await query.maybeSingle();

        if (!error && data) {
          const space = data as unknown as ParkingSpace;
          getLocalStore().createSpace(space, false);
          return space;
        }
      } catch (e) {
        console.warn('[Repository] getSpaceById error:', e);
      }
    }
    return getLocalStore().getSpaceById(id) || null;
  }

  async getSpacesByProvider(providerId: string): Promise<ParkingSpace[]> {
    const validProviderId = ensureValidUuid(providerId);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('parking_spaces')
          .select(`
            *,
            property:properties (*),
            photos:parking_space_photos (*)
          `)
          .eq('provider_id', validProviderId)
          .order('created_at', { ascending: false });

        if (!error && data) {
          const spaces = data as unknown as ParkingSpace[];
          spaces.forEach(s => getLocalStore().createSpace(s, false));
          return spaces;
        }
      } catch (e) {
        console.warn('[Repository] getSpacesByProvider error:', e);
      }
    }
    return getLocalStore().getSpacesByProvider(providerId);
  }

  async createParkingSpace(space: ParkingSpace): Promise<ParkingSpace> {
    const validSpaceId = ensureValidUuid(space.id);
    const validPropertyId = ensureValidUuid(space.property_id || space.property?.id);
    const validProviderId = ensureValidUuid(space.provider_id);

    const normalizedSpace: ParkingSpace = {
      ...space,
      id: validSpaceId,
      property_id: validPropertyId,
      provider_id: validProviderId,
      identifier: space.identifier || 'BAY-1',
    };

    if (normalizedSpace.property) {
      normalizedSpace.property.id = validPropertyId;
      normalizedSpace.property.provider_id = validProviderId;
    }

    const supabase = await this.getClient();
    if (supabase) {
      try {
        // 1. Ensure user profile exists in public.profiles (and auth.users if needed) to satisfy foreign keys
        const { data: existingProfile } = await supabase
          .from('profiles')
          .select('id, role')
          .eq('id', validProviderId)
          .maybeSingle();

        if (!existingProfile) {
          const adminClient = getSupabaseServiceRoleClient();
          let email = 'host@parkbnb.in';
          let fullName = 'Verified Host';
          if (adminClient) {
            try {
              const { data: authUser } = await adminClient.auth.admin.getUserById(validProviderId);
              if (authUser?.user) {
                email = authUser.user.email || email;
                fullName = (authUser.user.user_metadata?.full_name as string) || fullName;
              } else {
                const { data: newAuthUser } = await adminClient.auth.admin.createUser({
                  id: validProviderId,
                  email: `host_${validProviderId.slice(0, 8)}@parkbnb.in`,
                  password: crypto.randomUUID(),
                  email_confirm: true,
                  user_metadata: { role: 'provider', full_name: fullName },
                });
                if (newAuthUser?.user?.email) {
                  email = newAuthUser.user.email;
                }
              }
            } catch (err: any) {
              console.warn('[Repository] auth user ensure notice:', err?.message);
            }
          }

          const { error: profileErr } = await supabase.from('profiles').upsert({
            id: validProviderId,
            email,
            full_name: fullName,
            role: 'provider',
            status: 'active',
            phone_verified: true,
          });
          if (profileErr) {
            console.error('[Repository] profiles upsert failed:', profileErr.message);
            throw new Error(`Failed to ensure host profile: ${profileErr.message}`);
          }
        }

        // 2. Ensure provider profile exists in Supabase PostgreSQL without overwriting existing provider details
        const { data: existingProv } = await supabase
          .from('provider_profiles')
          .select('id, owner_public_id')
          .eq('id', validProviderId)
          .maybeSingle();

        if (!existingProv) {
          const provPayload: Record<string, unknown> = {
            id: validProviderId,
            provider_type: 'individual_residential',
            verification_status: 'approved',
          };
          if (normalizedSpace.owner_public_id) {
            provPayload.owner_public_id = normalizedSpace.owner_public_id;
          }
          const { error: provErr } = await supabase.from('provider_profiles').upsert(provPayload);
          if (provErr) {
            console.error('[Repository] provider_profiles upsert failed:', provErr.message);
            throw new Error(`Failed to ensure provider profile: ${provErr.message}`);
          }
        } else if (!existingProv.owner_public_id && normalizedSpace.owner_public_id) {
          await supabase
            .from('provider_profiles')
            .update({ owner_public_id: normalizedSpace.owner_public_id })
            .eq('id', validProviderId);
        }

        // 3. Ensure property exists in Supabase PostgreSQL
        const propPayload: Record<string, unknown> = {
          id: validPropertyId,
          provider_id: validProviderId,
          title: normalizedSpace.property?.title || 'Parking Property',
          property_type: normalizedSpace.property?.property_type || 'residential',
          address_line1: normalizedSpace.property?.address_line1 || 'Near Main Road',
          address_line2: normalizedSpace.property?.address_line2 || null,
          landmark: normalizedSpace.property?.landmark || normalizedSpace.landmark || null,
          google_maps_link: normalizedSpace.property?.google_maps_link || normalizedSpace.google_maps_link || null,
          area: normalizedSpace.property?.area || 'Ahmedabad Central',
          city: normalizedSpace.property?.city || 'Ahmedabad',
          postal_code: normalizedSpace.property?.postal_code || '380009',
          latitude: Number(normalizedSpace.property?.latitude || 23.0225),
          longitude: Number(normalizedSpace.property?.longitude || 72.5714),
        };
        if (normalizedSpace.property?.country_id) propPayload.country_id = normalizedSpace.property.country_id;
        if (normalizedSpace.property?.state_id) propPayload.state_id = normalizedSpace.property.state_id;
        if (normalizedSpace.property?.city_id) propPayload.city_id = normalizedSpace.property.city_id;
        if (normalizedSpace.property?.locality_id) propPayload.locality_id = normalizedSpace.property.locality_id;

        let { error: propErr } = await supabase.from('properties').upsert(propPayload);
        if (propErr && (propErr.code === 'PGRST204' || String(propErr.message).includes('column'))) {
          delete propPayload.google_maps_link;
          delete propPayload.landmark;
          delete propPayload.country_id;
          delete propPayload.state_id;
          delete propPayload.city_id;
          delete propPayload.locality_id;
          const retry = await supabase.from('properties').upsert(propPayload);
          propErr = retry.error;
        }
        if (propErr) {
          console.error('[Repository] properties upsert failed:', propErr.message);
          throw new Error(`Failed to ensure property: ${propErr.message}`);
        }

        // 4. Insert parking space into PostgreSQL
        const spacePayload: Record<string, unknown> = {
          id: validSpaceId,
          property_id: validPropertyId,
          provider_id: validProviderId,
          identifier: normalizedSpace.identifier,
          title: normalizedSpace.title,
          description: normalizedSpace.description || null,
          google_maps_link: normalizedSpace.google_maps_link || null,
          landmark: normalizedSpace.landmark || null,
          parking_type: normalizedSpace.parking_type || 'covered',
          hourly_rate: Number(normalizedSpace.hourly_rate || 50),
          daily_rate: normalizedSpace.daily_rate ? Number(normalizedSpace.daily_rate) : null,
          monthly_rate: normalizedSpace.monthly_rate ? Number(normalizedSpace.monthly_rate) : null,
          min_duration_hours: Number(normalizedSpace.min_duration_hours || 1),
          max_duration_hours: Number(normalizedSpace.max_duration_hours || 720),
          access_instructions: normalizedSpace.access_instructions || null,
          security_features: normalizedSpace.security_features || [],
          has_ev_charging: Boolean(normalizedSpace.has_ev_charging),
          height_limit_meters: normalizedSpace.height_limit_meters ? Number(normalizedSpace.height_limit_meters) : null,
          status: normalizedSpace.status || 'submitted',
          is_active: normalizedSpace.is_active ?? false,
          availability_status: normalizedSpace.availability_status || 'open',
          availability_schedule_mode: normalizedSpace.availability_schedule_mode || 'every_day',
          availability_timezone: normalizedSpace.availability_timezone || DEFAULT_PARKING_TIMEZONE,
          availability_updated_at: normalizedSpace.availability_updated_at || new Date().toISOString(),
        };
        if (normalizedSpace.vehicle_types) {
          spacePayload.vehicle_types = normalizedSpace.vehicle_types;
        }
        if (normalizedSpace.space_public_id) {
          spacePayload.space_public_id = normalizedSpace.space_public_id;
        }
        if (normalizedSpace.owner_public_id) {
          spacePayload.owner_public_id = normalizedSpace.owner_public_id;
        }

        let { data, error } = await supabase
          .from('parking_spaces')
          .upsert(spacePayload)
          .select()
          .single();

        if (error && error.code === 'PGRST204') {
          const msg = String(error.message || '');
          if (msg.includes('vehicle_types')) delete spacePayload.vehicle_types;
          if (msg.includes('google_maps_link')) delete spacePayload.google_maps_link;
          if (msg.includes('landmark')) delete spacePayload.landmark;
          if (msg.includes('availability_status')) delete spacePayload.availability_status;
          if (msg.includes('availability_schedule_mode')) delete spacePayload.availability_schedule_mode;
          if (msg.includes('availability_timezone')) delete spacePayload.availability_timezone;
          if (msg.includes('availability_updated_at')) delete spacePayload.availability_updated_at;
          if (msg.includes('space_public_id')) delete spacePayload.space_public_id;
          if (msg.includes('owner_public_id')) delete spacePayload.owner_public_id;
          const retry = await supabase
            .from('parking_spaces')
            .upsert(spacePayload)
            .select()
            .single();
          data = retry.data;
          error = retry.error;
        }

        if (error) {
          console.error('[Repository] createParkingSpace failed:', error.message);
          throw new Error(`Failed to save parking space: ${error.message}`);
        }

        // 5. Insert photos into parking_space_photos
        if (normalizedSpace.photos && normalizedSpace.photos.length > 0) {
          for (const photo of normalizedSpace.photos) {
            await supabase.from('parking_space_photos').upsert({
              id: ensureValidUuid(photo.id),
              space_id: validSpaceId,
              storage_path: photo.storage_path,
              is_primary: photo.is_primary,
              display_order: photo.display_order || 0,
            });
          }
        }

        // 6. Sync parking_space_vehicle_types join table as well
        if (normalizedSpace.vehicle_types && normalizedSpace.vehicle_types.length > 0) {
          try {
            await supabase
              .from('parking_space_vehicle_types')
              .upsert(
                normalizedSpace.vehicle_types.map((vt) => ({
                  space_id: validSpaceId,
                  vehicle_type: vt,
                })),
                { onConflict: 'space_id,vehicle_type' }
              );
          } catch {
            // Non-blocking if table/constraint differs
          }
        }

        // Sync to local store ONLY after confirmed database persistence
        const originalSpaceId = space.id || validSpaceId;
        const finalSpace = { ...normalizedSpace, ...(data || {}) };
        getLocalStore().createSpace({ ...finalSpace, id: originalSpaceId });
        if (originalSpaceId !== validSpaceId) {
          getLocalStore().createSpace({ ...finalSpace, id: validSpaceId });
        }
        return finalSpace;
      } catch (e: any) {
        console.error('[Repository] createParkingSpace threw:', e);
        throw e;
      }
    }

    const originalSpaceId = space.id || validSpaceId;
    getLocalStore().createSpace({ ...normalizedSpace, id: originalSpaceId });
    if (originalSpaceId !== validSpaceId) {
      getLocalStore().createSpace({ ...normalizedSpace, id: validSpaceId });
    }
    return normalizedSpace;
  }

  async updateParkingSpace(id: string, updates: Partial<ParkingSpace>): Promise<ParkingSpace | null> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
    const validId = ensureValidUuid(id);
    const store = getLocalStore();
    const updated = store.updateSpace(validId, updates);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const payload: Record<string, unknown> = {
          ...updates,
          updated_at: new Date().toISOString(),
        };
        // Clean joined fields
        delete payload.property;
        delete payload.photos;
        delete payload.vehicle_types;

        let query = supabase.from('parking_spaces').update(payload);
        if (isUuid) {
          query = query.eq('id', id);
        } else {
          query = query.or(`space_public_id.eq.${id},id.eq.${validId}`);
        }

        let { data, error } = await query
          .select(`
            *,
            property:properties (*),
            photos:parking_space_photos (*)
          `)
          .maybeSingle();

        if (error && error.code === 'PGRST204') {
          const missingColMatch = error.message?.match(/Could not find the '([^']+)' column/);
          if (missingColMatch?.[1] && missingColMatch[1] in payload) {
            delete payload[missingColMatch[1]];
            let retryQuery = supabase.from('parking_spaces').update(payload);
            retryQuery = isUuid ? retryQuery.eq('id', id) : retryQuery.or(`space_public_id.eq.${id},id.eq.${validId}`);
            const retry = await retryQuery
              .select(`
                *,
                property:properties (*),
                photos:parking_space_photos (*)
              `)
              .maybeSingle();
            data = retry.data;
            error = retry.error;
          }
        }

        if (error) {
          console.error('[Repository] updateParkingSpace error:', error.message);
          throw new Error(`Failed to update parking space: ${error.message}`);
        }
        if (data) {
          const finalSpace = { ...(updated || {}), ...data } as ParkingSpace;
          store.createSpace(finalSpace);
          return finalSpace;
        }
      } catch (e: any) {
        console.error('[Repository] updateParkingSpace threw:', e);
        throw e;
      }
    }
    return updated || null;
  }

  async deleteParkingSpace(id: string): Promise<boolean> {
    const validId = ensureValidUuid(id);
    const store = getLocalStore();
    store.deleteSpace(validId);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { error } = await supabase
          .from('parking_spaces')
          .delete()
          .eq('id', validId);

        if (error) {
          console.error('[Repository] deleteParkingSpace error:', error.message);
          throw new Error(`Failed to delete parking space: ${error.message}`);
        }
      } catch (e: any) {
        console.error('[Repository] deleteParkingSpace threw:', e);
        throw e;
      }
    }
    return true;
  }

  async updatePropertyLocation(
    propertyId: string,
    updates: Partial<Property>
  ): Promise<Property | null> {
    const validPropId = ensureValidUuid(propertyId);
    const store = getLocalStore();
    const existingSpaces = store.getAllSpaces().filter(s => s.property_id === propertyId || s.property_id === validPropId);
    for (const sp of existingSpaces) {
      if (sp.property) {
        store.updateSpace(sp.id, { property: { ...sp.property, ...updates } });
      }
    }

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;
    if (supabase && !isTest) {
      try {
        const payload: Record<string, unknown> = {};
        if (updates.address_line1 !== undefined) payload.address_line1 = updates.address_line1;
        if (updates.address_line2 !== undefined) payload.address_line2 = updates.address_line2;
        if (updates.landmark !== undefined) payload.landmark = updates.landmark;
        if (updates.area !== undefined) payload.area = updates.area;
        if (updates.city !== undefined) payload.city = updates.city;
        if (updates.postal_code !== undefined) payload.postal_code = updates.postal_code;
        if (updates.latitude !== undefined) payload.latitude = updates.latitude;
        if (updates.longitude !== undefined) payload.longitude = updates.longitude;
        if (updates.google_maps_link !== undefined) payload.google_maps_link = updates.google_maps_link;
        if (updates.country_id !== undefined) payload.country_id = updates.country_id;
        if (updates.state_id !== undefined) payload.state_id = updates.state_id;
        if (updates.city_id !== undefined) payload.city_id = updates.city_id;
        if (updates.locality_id !== undefined) payload.locality_id = updates.locality_id;

        let { data, error } = await supabase
          .from('properties')
          .update(payload)
          .eq('id', validPropId)
          .select()
          .maybeSingle();

        if (error && (error.code === 'PGRST204' || String(error.message).includes('column'))) {
          delete payload.country_id;
          delete payload.state_id;
          delete payload.city_id;
          delete payload.locality_id;
          const retry = await supabase
            .from('properties')
            .update(payload)
            .eq('id', validPropId)
            .select()
            .maybeSingle();
          data = retry.data;
          error = retry.error;
        }
        if (!error && data) {
          return data as Property;
        }
      } catch (e) {
        console.warn('[Repository] updatePropertyLocation error:', e);
      }
    }
    return existingSpaces[0]?.property || null;
  }

  async updatePreferredCity(userId: string, cityId: string, cityName: string): Promise<boolean> {
    const validUserId = ensureValidUuid(userId);
    const store = getLocalStore();
    const prof = store.getProfileById(userId) || store.getProfileById(validUserId);
    if (prof) {
      store.createProfile({ ...prof, preferred_city_id: cityId, preferred_city: cityName });
    }

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;
    if (supabase && !isTest) {
      try {
        const { error } = await supabase
          .from('profiles')
          .update({
            preferred_city_id: cityId,
            preferred_city: cityName,
            updated_at: new Date().toISOString(),
          })
          .eq('id', validUserId);

        if (error && (error.code === 'PGRST204' || String(error.message).includes('column'))) {
          // Schema doesn't have preferred_city columns yet; ignore silently
          return true;
        }
        return !error;
      } catch {
        return false;
      }
    }
    return true;
  }

  // -------------------------------------------------------------
  // 3. CUSTOMER VEHICLES
  // -------------------------------------------------------------

  async getAllVehicles(limit = 1000): Promise<CustomerVehicle[]> {
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('customer_vehicles')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          const vehicles = data as CustomerVehicle[];
          vehicles.forEach(v => getLocalStore().createVehicle(v, false));
          return vehicles;
        }
      } catch (e) {
        console.warn('[Repository] getAllVehicles error:', e);
      }
    }
    return getLocalStore().getAllVehicles();
  }

  async getVehiclesByCustomer(customerId: string): Promise<CustomerVehicle[]> {
    const validCustomerId = ensureValidUuid(customerId);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('customer_vehicles')
          .select('*')
          .eq('customer_id', validCustomerId)
          .order('created_at', { ascending: false });

        if (!error && data) {
          const vehicles = data as CustomerVehicle[];
          vehicles.forEach(v => getLocalStore().createVehicle(v, false));
          return vehicles;
        }
      } catch (e) {
        console.warn('[Repository] getVehiclesByCustomer error:', e);
      }
    }
    return getLocalStore().getVehiclesByCustomer(customerId);
  }

  async createVehicle(vehicle: CustomerVehicle): Promise<CustomerVehicle> {
    const validVehicleId = ensureValidUuid(vehicle.id);
    const validCustomerId = ensureValidUuid(vehicle.customer_id);

    const normalizedVehicle: CustomerVehicle = {
      ...vehicle,
      id: validVehicleId,
      customer_id: validCustomerId,
    };

    const originalVehicleId = vehicle.id || validVehicleId;
    getLocalStore().createVehicle({ ...vehicle, id: originalVehicleId });
    if (originalVehicleId !== validVehicleId) {
      getLocalStore().createVehicle({ ...normalizedVehicle, id: validVehicleId });
    }

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('customer_vehicles')
          .upsert({
            id: validVehicleId,
            customer_id: validCustomerId,
            registration_number: normalizedVehicle.registration_number,
            vehicle_type: normalizedVehicle.vehicle_type,
            make_model: normalizedVehicle.make_model || null,
            color: normalizedVehicle.color || null,
            is_default: Boolean(normalizedVehicle.is_default),
          })
          .select()
          .single();

        if (!error && data) {
          return data as CustomerVehicle;
        }
      } catch (e) {
        console.warn('[Repository] createVehicle error:', e);
      }
    }

    return normalizedVehicle;
  }

  async deleteVehicle(vehicleId: string, customerId: string): Promise<boolean> {
    const memoryDeleted = getLocalStore().deleteVehicle(vehicleId, customerId);
    if (!memoryDeleted) {
      return false;
    }

    const validVehicleId = ensureValidUuid(vehicleId);
    const validCustomerId = ensureValidUuid(customerId);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        await supabase
          .from('customer_vehicles')
          .delete()
          .eq('id', validVehicleId)
          .eq('customer_id', validCustomerId);
      } catch (e) {
        console.warn('[Repository] deleteVehicle error:', e);
      }
    }
    return true;
  }

  async setDefaultVehicle(vehicleId: string, customerId: string): Promise<boolean> {
    const validVehicleId = ensureValidUuid(vehicleId);
    const validCustomerId = ensureValidUuid(customerId);
    getLocalStore().setDefaultVehicle(vehicleId, customerId);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        await supabase
          .from('customer_vehicles')
          .update({ is_default: false })
          .eq('customer_id', validCustomerId);

        await supabase
          .from('customer_vehicles')
          .update({ is_default: true })
          .eq('id', validVehicleId)
          .eq('customer_id', validCustomerId);

        return true;
      } catch (e) {
        console.warn('[Repository] setDefaultVehicle error:', e);
      }
    }
    return true;
  }

  // -------------------------------------------------------------
  // 4. BOOKINGS & GATE ACCESS
  // -------------------------------------------------------------

  private async enrichBookingsWithPublicIds(bookings: Booking[]): Promise<Booking[]> {
    if (!bookings || bookings.length === 0) return bookings;

    const store = getLocalStore();
    const missingCustomerIds = Array.from(
      new Set(
        bookings
          .filter(
            (b) =>
              b.customer_id &&
              (!b.customer_public_id || !b.customer_display_name) &&
              !store.getProfileById(b.customer_id)?.customer_public_id
          )
          .map((b) => b.customer_id)
      )
    );
    const missingProviderIds = Array.from(
      new Set(
        bookings
          .filter(
            (b) =>
              b.provider_id &&
              !b.owner_public_id &&
              !store.getProviderProfile(b.provider_id)?.owner_public_id
          )
          .map((b) => b.provider_id)
      )
    );

    const profileMap = new Map<string, { customer_public_id?: string | null; full_name?: string | null }>();
    const providerMap = new Map<string, { owner_public_id?: string | null }>();

    if (missingCustomerIds.length > 0 || missingProviderIds.length > 0) {
      const supabase = await this.getClient();
      if (supabase) {
        try {
          const [profRes, provRes] = await Promise.all([
            missingCustomerIds.length > 0
              ? supabase.from('profiles').select('id, customer_public_id, full_name').in('id', missingCustomerIds)
              : Promise.resolve({ data: null }),
            missingProviderIds.length > 0
              ? supabase.from('provider_profiles').select('id, owner_public_id').in('id', missingProviderIds)
              : Promise.resolve({ data: null }),
          ]);
          if (profRes.data) {
            for (const row of profRes.data as any[]) {
              profileMap.set(row.id, row);
            }
          }
          if (provRes.data) {
            for (const row of provRes.data as any[]) {
              providerMap.set(row.id, row);
            }
          }
        } catch (e) {
          console.warn('[Repository] enrichBookingsWithPublicIds lookup notice:', e);
        }
      }
    }

    return bookings.map((b) => {
      const memBooking = store.getBookingById(b.id);
      const prof = profileMap.get(b.customer_id) || store.getProfileById(b.customer_id);
      const prov = providerMap.get(b.provider_id) || store.getProviderProfile(b.provider_id);
      const space = b.space || store.getSpaceById(b.space_id);

      const resolvedOwnerId =
        b.owner_public_id ||
        memBooking?.owner_public_id ||
        space?.owner_public_id ||
        prov?.owner_public_id ||
        undefined;

      const resolvedCustomerId =
        b.customer_public_id ||
        memBooking?.customer_public_id ||
        prof?.customer_public_id ||
        b.customer?.customer_public_id ||
        undefined;

      const resolvedSpacePublicId =
        b.space_public_id ||
        memBooking?.space_public_id ||
        space?.space_public_id ||
        undefined;

      const resolvedDisplayName =
        b.customer_display_name ||
        memBooking?.customer_display_name ||
        (prof?.full_name ? maskCustomerDisplayName(prof.full_name) : undefined);

      return {
        ...b,
        owner_public_id: resolvedOwnerId,
        customer_public_id: resolvedCustomerId,
        space_public_id: resolvedSpacePublicId,
        customer_display_name: resolvedDisplayName,
        booking_customer_reference:
          b.booking_customer_reference ||
          memBooking?.booking_customer_reference ||
          generateBookingCustomerReference(),
        space: space
          ? {
              ...space,
              owner_public_id: space.owner_public_id || resolvedOwnerId,
            }
          : b.space,
      };
    });
  }

  async getBookingsByCustomer(customerId: string, limit = 150): Promise<Booking[]> {
    const validCustomerId = ensureValidUuid(customerId);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('bookings')
          .select(`
            *,
            space:parking_spaces (*),
            vehicle:customer_vehicles (*)
          `)
          .eq('customer_id', validCustomerId)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          const bookings = await this.enrichBookingsWithPublicIds(data as unknown as Booking[]);
          bookings.forEach(b => getLocalStore().createBooking(b, false));
          return bookings;
        }
      } catch (e) {
        console.warn('[Repository] getBookingsByCustomer error:', e);
      }
    }
    return this.enrichBookingsWithPublicIds(getLocalStore().getBookingsByCustomer(customerId));
  }

  async getBookingsByProvider(providerId: string, limit = 200): Promise<Booking[]> {
    const validProviderId = ensureValidUuid(providerId);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('bookings')
          .select(`
            *,
            space:parking_spaces (*),
            vehicle:customer_vehicles (*)
          `)
          .eq('provider_id', validProviderId)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          const bookings = await this.enrichBookingsWithPublicIds(data as unknown as Booking[]);
          bookings.forEach(b => getLocalStore().createBooking(b, false));
          return bookings;
        }
      } catch (e) {
        console.warn('[Repository] getBookingsByProvider error:', e);
      }
    }
    return this.enrichBookingsWithPublicIds(getLocalStore().getBookingsByProvider(providerId));
  }

  async getBookingsBySpace(spaceId: string, limit = 150): Promise<Booking[]> {
    const validSpaceId = ensureValidUuid(spaceId);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('bookings')
          .select(`
            *,
            space:parking_spaces (*),
            vehicle:customer_vehicles (*)
          `)
          .eq('space_id', validSpaceId)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          const bookings = await this.enrichBookingsWithPublicIds(data as unknown as Booking[]);
          bookings.forEach(b => getLocalStore().createBooking(b, false));
          return bookings;
        }
      } catch (e) {
        console.warn('[Repository] getBookingsBySpace error:', e);
      }
    }
    return this.enrichBookingsWithPublicIds(getLocalStore().getBookingsBySpace(spaceId));
  }

  async getBookingById(bookingId: string): Promise<Booking | null> {
    const validBookingId = ensureValidUuid(bookingId);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('bookings')
          .select(`
            *,
            space:parking_spaces (*),
            vehicle:customer_vehicles (*)
          `)
          .eq('id', validBookingId)
          .single();

        if (!error && data) {
          const [enriched] = await this.enrichBookingsWithPublicIds([data as unknown as Booking]);
          if (enriched) getLocalStore().createBooking(enriched, false);
          return enriched;
        }
      } catch (e) {
        console.warn('[Repository] getBookingById error:', e);
      }
    }
    const local = getLocalStore().getBookingById(bookingId) || getLocalStore().getBookingById(validBookingId) || null;
    if (!local) return null;
    const [enriched] = await this.enrichBookingsWithPublicIds([local]);
    return enriched;
  }

  async createBooking(booking: Booking): Promise<Booking> {
    const validBookingId = ensureValidUuid(booking.id);
    const validSpaceId = ensureValidUuid(booking.space_id);
    const validCustomerId = ensureValidUuid(booking.customer_id);
    const validProviderId = ensureValidUuid(booking.provider_id);
    const validVehicleId = ensureValidUuid(booking.vehicle_id);

    const normalizedBooking: Booking = {
      ...booking,
      id: validBookingId,
      space_id: validSpaceId,
      customer_id: validCustomerId,
      provider_id: validProviderId,
      vehicle_id: validVehicleId,
      booking_customer_reference: booking.booking_customer_reference || generateBookingCustomerReference(),
      customer_display_name: booking.customer_display_name || maskCustomerDisplayName('Valued Customer'),
    };

    const originalBookingId = booking.id || validBookingId;
    const supabase = await this.getClient();

    if (supabase) {
      const payload: Record<string, unknown> = {
        id: validBookingId,
        booking_reference: normalizedBooking.booking_reference,
        booking_customer_reference: normalizedBooking.booking_customer_reference,
        customer_display_name: normalizedBooking.customer_display_name,
        space_id: validSpaceId,
        customer_id: validCustomerId,
        provider_id: validProviderId,
        vehicle_id: validVehicleId,
        start_time: normalizedBooking.start_time,
        end_time: normalizedBooking.end_time,
        booking_duration_range: `[${normalizedBooking.start_time}, ${normalizedBooking.end_time}]`,
        status: normalizedBooking.status,
        total_hours: normalizedBooking.total_hours,
        base_amount: normalizedBooking.base_amount,
        platform_fee: normalizedBooking.platform_fee,
        tax_amount: normalizedBooking.tax_amount,
        total_amount: normalizedBooking.total_amount,
        provider_payout_amount: normalizedBooking.provider_payout_amount,
        gate_status: normalizedBooking.gate_status || 'booked',
        booking_type: normalizedBooking.booking_type || 'scheduled',
        source: normalizedBooking.source || 'scheduled',
        hold_id: normalizedBooking.hold_id ? ensureValidUuid(normalizedBooking.hold_id) : null,
        quote_id: normalizedBooking.quote_id ? ensureValidUuid(normalizedBooking.quote_id) : null,
        duration_minutes: normalizedBooking.duration_minutes ?? Math.round((normalizedBooking.total_hours || 1) * 60),
        assigned_slot_number: normalizedBooking.assigned_slot_number ?? 1,
        pricing_snapshot_json: normalizedBooking.pricing_snapshot_json ?? null,
        gross_amount_paise: normalizedBooking.gross_amount_paise ?? Math.round(normalizedBooking.total_amount * 100),
        commission_percentage: normalizedBooking.commission_percentage ?? null,
        platform_commission_paise: normalizedBooking.platform_commission_paise ?? Math.round(normalizedBooking.platform_fee * 100),
        owner_share_paise: normalizedBooking.owner_share_paise ?? Math.round(normalizedBooking.provider_payout_amount * 100),
        commission_source: normalizedBooking.commission_source ?? null,
        commission_snapshot_at: normalizedBooking.commission_snapshot_at ?? null,
        booking_state: normalizedBooking.booking_state || 'pending_payment',
        payment_status: normalizedBooking.payment_status || 'pending',
        captured_amount: normalizedBooking.captured_amount ?? 0,
        checkout_status: normalizedBooking.checkout_status || 'PENDING',
        occupancy_status: normalizedBooking.occupancy_status || 'reserved',
        customer_response_status: normalizedBooking.customer_response_status || 'none',
      };

      const fallbackPayload = {
        id: validBookingId,
        booking_reference: normalizedBooking.booking_reference,
        space_id: validSpaceId,
        customer_id: validCustomerId,
        provider_id: validProviderId,
        vehicle_id: validVehicleId,
        start_time: normalizedBooking.start_time,
        end_time: normalizedBooking.end_time,
        booking_duration_range: `[${normalizedBooking.start_time}, ${normalizedBooking.end_time}]`,
        status: normalizedBooking.status,
        total_hours: normalizedBooking.total_hours,
        base_amount: normalizedBooking.base_amount,
        platform_fee: normalizedBooking.platform_fee,
        tax_amount: normalizedBooking.tax_amount,
        total_amount: normalizedBooking.total_amount,
        provider_payout_amount: normalizedBooking.provider_payout_amount,
      };

      const tryInsert = async (client: typeof supabase) => {
        const { data, error } = await client.from('bookings').insert(payload).select().single();
        if (!error && data) return { data, errorMessage: null as string | null };
        if (error?.code === 'PGRST204') {
          const { data: fbData, error: fbError } = await client
            .from('bookings')
            .insert(fallbackPayload)
            .select()
            .single();
          if (!fbError && fbData) return { data: fbData, errorMessage: null as string | null };
          return { data: null, errorMessage: fbError?.message || error.message };
        }
        return { data: null, errorMessage: error?.message || 'Unknown booking insert failure' };
      };

      let result = await tryInsert(supabase);
      if (!result.data) {
        const svc = getSupabaseServiceRoleClient();
        if (svc) {
          result = await tryInsert(svc);
        }
      }

      if (!result.data) {
        console.error('[Repository] createBooking failed:', result.errorMessage);
        throw new Error(`Unable to create booking reservation: ${result.errorMessage}`);
      }

      const persisted = { ...normalizedBooking, ...result.data };
      getLocalStore().createBooking({ ...persisted, id: originalBookingId });
      if (originalBookingId !== validBookingId) {
        getLocalStore().createBooking({ ...persisted, id: validBookingId });
      }
      return persisted;
    }

    getLocalStore().createBooking({ ...normalizedBooking, id: originalBookingId });
    if (originalBookingId !== validBookingId) {
      getLocalStore().createBooking({ ...normalizedBooking, id: validBookingId });
    }
    return normalizedBooking;
  }

  async updateBookingStatus(
    bookingId: string,
    status: BookingStatus,
    reason?: string
  ): Promise<Booking | null> {
    const validBookingId = ensureValidUuid(bookingId);
    const store = getLocalStore();

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const updatePayload: Record<string, unknown> = {
          status,
          cancellation_reason: reason || null,
          cancelled_at: status.includes('cancelled') ? new Date().toISOString() : undefined,
          check_out_at: status === 'completed' ? new Date().toISOString() : undefined,
          updated_at: new Date().toISOString(),
        };
        if (status === 'payment_failed' || status === 'expired') {
          updatePayload.booking_state = 'cancelled';
          updatePayload.checkout_status = 'CANCELLED';
          updatePayload.occupancy_status = 'vacant_confirmed';
          if (status === 'payment_failed') {
            updatePayload.payment_status = 'failed';
          }
        } else if (status.includes('cancelled')) {
          updatePayload.booking_state = 'cancelled';
          updatePayload.checkout_status = 'CANCELLED';
          updatePayload.occupancy_status = 'vacant_confirmed';
        }

        let { error } = await supabase
          .from('bookings')
          .update(updatePayload)
          .eq('id', validBookingId);

        if (error && error.code === 'PGRST204') {
          const fallbackRes = await supabase
            .from('bookings')
            .update({
              status,
              cancellation_reason: reason || null,
              cancelled_at: status.includes('cancelled') ? new Date().toISOString() : undefined,
              check_out_at: status === 'completed' ? new Date().toISOString() : undefined,
              updated_at: new Date().toISOString(),
            })
            .eq('id', validBookingId);
          error = fallbackRes.error;
        }

        if (error) {
          console.error('[Repository] updateBookingStatus error:', error.code, error.message);
          if (error.code === '23P01' || error.message?.includes('no_overlapping_confirmed_bookings')) {
            throw new Error('BOOKING_CONFLICT_DETECTED');
          }
        }
      } catch (e: any) {
        if (e?.message === 'BOOKING_CONFLICT_DETECTED') {
          throw e;
        }
        console.warn('[Repository] updateBookingStatus error:', e);
      }
    }

    const updated =
      store.updateBookingStatus(bookingId, status, reason) ||
      store.updateBookingStatus(validBookingId, status, reason);
    return updated || null;
  }

  // -------------------------------------------------------------
  // 5. FINANCIAL LEDGER
  // -------------------------------------------------------------

  async getAllLedgerEntries(limit = 500): Promise<FinancialLedgerEntry[]> {
    const supabase = await this.getClient();
    const localEntries = getLocalStore().getLedgerEntries();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('financial_ledger_entries')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data && data.length > 0) {
          const map = new Map<string, FinancialLedgerEntry>();
          for (const row of data as FinancialLedgerEntry[]) map.set(row.id, row);
          for (const row of localEntries) {
            if (!map.has(row.id)) map.set(row.id, row);
          }
          return Array.from(map.values()).sort(
            (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          );
        }
      } catch (e) {
        console.warn('[Repository] getAllLedgerEntries error:', e);
      }
    }
    return localEntries;
  }

  async getActiveCommissionRule(): Promise<{
    commissionRate: number;
    gstRate: number;
    ruleName: string;
  }> {
    const settings = await commissionService.getPlatformSettings();
    const rate = settings.default_commission_percentage / 100;
    return {
      commissionRate: rate,
      gstRate: 0,
      ruleName: `ParkXora Marketplace Commission (${settings.default_commission_percentage}%)`,
    };
  }

  async saveActiveCommissionRule(params: {
    commissionRate: number;
    gstRate: number;
    ruleName?: string;
  }): Promise<void> {
    const supabase = await this.getClient();
    if (!supabase) return;
    try {
      await supabase.from('commission_rules').update({ is_active: false }).eq('is_active', true);
      await supabase.from('commission_rules').insert({
        name: params.ruleName || 'Admin Configured Commission Rule',
        rate_percentage: Math.round(params.commissionRate * 10000) / 100,
        tax_rate_percentage: Math.round(params.gstRate * 10000) / 100,
        is_active: true,
      });
    } catch (e) {
      console.warn('[Repository] saveActiveCommissionRule error:', e);
    }
  }

  async getAdminCommissionSummary(): Promise<AdminCommissionSummary> {
    const [ledger, bookings, rule] = await Promise.all([
      this.getAllLedgerEntries(1000),
      this.getAllBookings(1000),
      this.getActiveCommissionRule(),
    ]);
    return getLocalStore().getAdminCommissionSummary(
      ledger,
      bookings,
      rule.commissionRate,
      rule.gstRate
    );
  }

  async getLedgerEntriesByProvider(providerId: string): Promise<FinancialLedgerEntry[]> {
    const validProviderId = ensureValidUuid(providerId);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const account = `PROVIDER_ESCROW:${validProviderId}`;
        const { data, error } = await supabase
          .from('financial_ledger_entries')
          .select('*')
          .or(`debit_account.eq.${account},credit_account.eq.${account}`)
          .order('created_at', { ascending: false });

        if (!error && data && data.length > 0) {
          return data as FinancialLedgerEntry[];
        }
      } catch (e) {
        console.warn('[Repository] getLedgerEntriesByProvider error:', e);
      }
    }
    return getLocalStore().getProviderLedger(providerId);
  }

  async recordLedgerEntry(entry: Omit<FinancialLedgerEntry, 'id' | 'created_at'> | FinancialLedgerEntry): Promise<FinancialLedgerEntry> {
    const fullEntry: FinancialLedgerEntry = {
      id: 'id' in entry && entry.id ? ensureValidUuid(entry.id) : crypto.randomUUID(),
      ...entry,
      created_at: 'created_at' in entry && entry.created_at ? entry.created_at : new Date().toISOString(),
    };

    getLocalStore().recordLedgerEntry(fullEntry);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        await supabase.from('financial_ledger_entries').insert({
          id: fullEntry.id,
          booking_id: fullEntry.booking_id ? ensureValidUuid(fullEntry.booking_id) : null,
          entry_type: fullEntry.entry_type,
          debit_account: fullEntry.debit_account,
          credit_account: fullEntry.credit_account,
          amount: fullEntry.amount,
          currency: fullEntry.currency || 'INR',
          description: fullEntry.description,
          reference_id: fullEntry.reference_id || null,
        });
      } catch (e) {
        console.warn('[Repository] recordLedgerEntry error:', e);
      }
    }

    return fullEntry;
  }

  // -------------------------------------------------------------
  // 6. SUPPORT TICKETS
  // -------------------------------------------------------------

  private async hydrateSupportTicketMessages(rows: any[], supabase: any): Promise<SupportTicket[]> {
    if (!rows || rows.length === 0) return [];
    const ticketIds = rows.map((r) => r.id).filter(Boolean);
    const messagesByTicket = new Map<string, any[]>();

    if (supabase && ticketIds.length > 0) {
      try {
        const { data: msgRows, error: msgErr } = await supabase
          .from('support_messages')
          .select('id, ticket_id, sender_id, message, attachment_url, created_at')
          .in('ticket_id', ticketIds)
          .order('created_at', { ascending: true });

        if (!msgErr && Array.isArray(msgRows)) {
          for (const msg of msgRows) {
            const list = messagesByTicket.get(msg.ticket_id) || [];
            list.push(msg);
            messagesByTicket.set(msg.ticket_id, list);
          }
        }
      } catch (e) {
        console.warn('[Repository] hydrateSupportTicketMessages error:', e);
      }
    }

    return rows.map((row) => {
      const dbMsgs = (messagesByTicket.get(row.id) || []).map((m) => ({
        id: m.id,
        sender_id: m.sender_id,
        sender_role: m.sender_id === row.user_id ? 'reporter' : 'support',
        body: m.message,
        message: m.message,
        attachment_url: m.attachment_url ?? null,
        created_at: m.created_at,
      }));
      const inlineMsgs = Array.isArray(row.messages) ? row.messages : [];
      const seen = new Set(dbMsgs.map((m) => m.id));
      const merged = [...dbMsgs];
      for (const m of inlineMsgs) {
        if (m && (!m.id || !seen.has(m.id))) {
          merged.push(m);
        }
      }
      return {
        ...(row as SupportTicket),
        messages: merged,
      };
    });
  }

  async getSupportTicketsByUser(userId: string): Promise<SupportTicket[]> {
    const validUserId = ensureValidUuid(userId);
    const supabase = await this.getClient();
    const isLive = Boolean(
      supabase && getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test'
    );
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('support_tickets')
          .select('*')
          .eq('user_id', validUserId)
          .order('created_at', { ascending: false });

        if (!error && data && (isLive || data.length > 0)) {
          return await this.hydrateSupportTicketMessages(data, supabase);
        }
        if (error) {
          console.warn('[Repository] getSupportTicketsByUser Supabase error:', error.message);
        }
      } catch (e) {
        console.warn('[Repository] getSupportTicketsByUser error:', e);
      }
    }
    return getLocalStore().getTicketsByUser(userId);
  }

  async createSupportTicket(ticket: SupportTicket): Promise<SupportTicket> {
    const validTicketId = ensureValidUuid(ticket.id);
    const validUserId = ensureValidUuid(ticket.user_id);
    const validBookingId = ticket.booking_id ? ensureValidUuid(ticket.booking_id) : null;
    const now = new Date().toISOString();

    const normalizedTicket: SupportTicket = {
      ...ticket,
      id: validTicketId,
      user_id: validUserId,
      booking_id: validBookingId,
      ticket_number:
        ticket.ticket_number || 'TKT-' + Math.floor(100000 + Math.random() * 900000),
      category: ticket.category || 'general',
      priority: ticket.priority || 'medium',
      status: ticket.status || 'open',
      created_at: ticket.created_at || now,
      updated_at: ticket.updated_at || now,
    };

    const supabase = await this.getClient();
    const isLive = Boolean(
      supabase && getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test'
    );

    if (supabase) {
      const insertPayload: Record<string, unknown> = {
        id: validTicketId,
        ticket_number: normalizedTicket.ticket_number,
        user_id: validUserId,
        subject: normalizedTicket.subject,
        category: normalizedTicket.category,
        priority: normalizedTicket.priority,
        status: normalizedTicket.status,
      };
      if (validBookingId) {
        insertPayload.booking_id = validBookingId;
      }

      const { data, error } = await supabase
        .from('support_tickets')
        .insert(insertPayload)
        .select('*')
        .single();

      if (error || !data) {
        console.error('[Repository] createSupportTicket Supabase error:', error?.message || error);
        if (isLive) {
          throw new Error(error?.message || 'Failed to save support ticket to database.');
        }
      } else {
        const initialMessages = Array.isArray(normalizedTicket.messages)
          ? normalizedTicket.messages
          : [];
        if (initialMessages.length > 0) {
          const msgRows = initialMessages
            .map((m: any) => ({
              id: ensureValidUuid(m?.id),
              ticket_id: validTicketId,
              sender_id: ensureValidUuid(m?.sender_id || validUserId),
              message: String(m?.body || m?.message || '').trim(),
              attachment_url: m?.attachment_url || null,
              created_at: m?.created_at || now,
            }))
            .filter((r) => r.message.length > 0);

          if (msgRows.length > 0) {
            const { error: msgError } = await supabase.from('support_messages').insert(msgRows);
            if (msgError) {
              console.warn(
                '[Repository] createSupportTicket initial message insert warning:',
                msgError.message
              );
            }
          }
        }

        const hydrated: SupportTicket = {
          ...(data as SupportTicket),
          internal_notes: normalizedTicket.internal_notes ?? (data as any).internal_notes ?? null,
          messages: normalizedTicket.messages || [],
        };
        getLocalStore().createSupportTicket(hydrated);
        this.invalidateMetricsCache();
        return hydrated;
      }
    }

    getLocalStore().createSupportTicket(normalizedTicket);
    return normalizedTicket;
  }

  async getAllTickets(limit = 300): Promise<SupportTicket[]> {
    const supabase = await this.getClient();
    const isLive = Boolean(
      supabase && getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test'
    );
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('support_tickets')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data && (isLive || data.length > 0)) {
          return await this.hydrateSupportTicketMessages(data, supabase);
        }
        if (error) {
          console.warn('[Repository] getAllTickets Supabase error:', error.message);
        }
      } catch (e) {
        console.warn('[Repository] getAllTickets error:', e);
      }
    }
    return getLocalStore().getAllTickets();
  }

  async updateSupportTicket(
    ticketId: string,
    updates: Partial<SupportTicket>
  ): Promise<SupportTicket | null> {
    const localUpdated = getLocalStore().updateSupportTicket(ticketId, updates);
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const validTicketId = ensureValidUuid(ticketId);
        const coreUpdates: Record<string, unknown> = {
          updated_at: new Date().toISOString(),
        };
        if (updates.status !== undefined) coreUpdates.status = updates.status;
        if (updates.priority !== undefined) coreUpdates.priority = updates.priority;

        const { data, error } = await supabase
          .from('support_tickets')
          .update(coreUpdates)
          .eq('id', validTicketId)
          .select('*')
          .maybeSingle();

        if (error) {
          console.warn('[Repository] updateSupportTicket core update error:', error.message);
        }

        if (data) {
          // Best-effort update of optional migrated columns without failing on pre-migration schemas
          if (updates.internal_notes !== undefined || updates.assigned_to !== undefined) {
            const extUpdates: Record<string, unknown> = {};
            if (updates.internal_notes !== undefined) extUpdates.internal_notes = updates.internal_notes;
            if (updates.assigned_to !== undefined) {
              extUpdates.assigned_to = updates.assigned_to ? ensureValidUuid(updates.assigned_to) : null;
            }
            const { error: extError } = await supabase
              .from('support_tickets')
              .update(extUpdates)
              .eq('id', validTicketId);
            if (extError && !String(extError.message || '').includes('column')) {
              console.warn('[Repository] updateSupportTicket optional fields error:', extError.message);
            }
          }

          // Persist any new reply messages into support_messages
          if (Array.isArray(updates.messages) && updates.messages.length > 0) {
            const { data: existingMsgRows } = await supabase
              .from('support_messages')
              .select('id, sender_id, message')
              .eq('ticket_id', validTicketId);

            const existingIds = new Set((existingMsgRows || []).map((r: any) => r.id));
            const existingTextKeys = new Set(
              (existingMsgRows || []).map((r: any) => `${r.sender_id}:${String(r.message || '').trim()}`)
            );

            const newRows = updates.messages
              .map((m: any) => {
                const msgId = ensureValidUuid(m?.id);
                const senderId = ensureValidUuid(m?.sender_id || (data as any).user_id);
                const text = String(m?.body || m?.message || '').trim();
                return {
                  id: msgId,
                  ticket_id: validTicketId,
                  sender_id: senderId,
                  message: text,
                  attachment_url: m?.attachment_url || null,
                  created_at: m?.created_at || new Date().toISOString(),
                };
              })
              .filter(
                (r) =>
                  r.message.length > 0 &&
                  !existingIds.has(r.id) &&
                  !existingTextKeys.has(`${r.sender_id}:${r.message}`)
              );

            if (newRows.length > 0) {
              const { error: insertMsgErr } = await supabase
                .from('support_messages')
                .insert(newRows);
              if (insertMsgErr) {
                console.warn(
                  '[Repository] updateSupportTicket message insert warning:',
                  insertMsgErr.message
                );
              }
            }
          }

          const [hydrated] = await this.hydrateSupportTicketMessages([data], supabase);
          const mergedResult: SupportTicket = {
            ...(hydrated || (data as SupportTicket)),
            internal_notes:
              updates.internal_notes !== undefined
                ? updates.internal_notes
                : (hydrated as any)?.internal_notes ?? localUpdated?.internal_notes ?? null,
          };
          this.invalidateMetricsCache();
          return mergedResult;
        }
      } catch (e) {
        console.warn('[Repository] updateSupportTicket error:', e);
      }
    }
    return localUpdated;
  }

  // -------------------------------------------------------------
  // 7. BOOKING INVENTORY HOLDS & CONCURRENCY
  // -------------------------------------------------------------

  async createHold(
    spaceId: string,
    customerId: string,
    startTime: string,
    endTime: string,
    holdMinutes = 10,
    opts?: {
      vehicleId?: string | null;
      bookingType?: 'instant' | 'scheduled';
      source?: 'quick_book' | 'scheduled';
      idempotencyKey?: string | null;
      quotedPricingJson?: Record<string, unknown> | null;
      isQuickBook?: boolean;
    }
  ): Promise<BookingHold | null> {
    return withSpaceConcurrencyLock(spaceId, async () => {
      // 0. Check existing active idempotency hold if provided
      if (opts?.idempotencyKey) {
        const localExisting = getLocalStore()
          .getAllHolds()
          .find(
            (h) =>
              h.idempotency_key === opts.idempotencyKey &&
              h.customer_id === customerId &&
              h.is_active &&
              (h.status || 'active') === 'active' &&
              new Date(h.expires_at).getTime() > Date.now()
          );
        if (localExisting) return localExisting;
      }

      // 1. Central Availability Engine verification (listing status, weekly rules, blocks, bookings, holds, timezone)
      const evalResult = await availabilityRepo.evaluateSpace(spaceId, startTime, endTime, {
        excludingCustomerId: customerId,
        isQuickBook: opts?.isQuickBook ?? opts?.source === 'quick_book',
      });
      if (!evalResult.available) {
        return null;
      }

      const validSpaceId = ensureValidUuid(spaceId);
      const validCustomerId = ensureValidUuid(customerId);
      const validVehicleId = opts?.vehicleId ? ensureValidUuid(opts.vehicleId) : null;
      const expiresAtIso = new Date(Date.now() + holdMinutes * 60_000).toISOString();

      const supabase = await this.getClient();
      if (supabase) {
        try {
          let { data, error } = await supabase.rpc('create_booking_hold', {
            p_space_id: validSpaceId,
            p_customer_id: validCustomerId,
            p_start_time: startTime,
            p_end_time: endTime,
            p_hold_minutes: holdMinutes,
            p_vehicle_id: validVehicleId,
            p_booking_type: opts?.bookingType || (opts?.source === 'quick_book' ? 'instant' : 'scheduled'),
            p_source: opts?.source || 'scheduled',
            p_idempotency_key: opts?.idempotencyKey || null,
            p_quoted_pricing_json: opts?.quotedPricingJson || null,
          });

          // Pre-migration 5-arg RPC signature fallback
          if (error && (error.code === 'PGRST202' || error.message?.includes('Could not find the function'))) {
            const legacy = await supabase.rpc('create_booking_hold', {
              p_space_id: validSpaceId,
              p_customer_id: validCustomerId,
              p_start_time: startTime,
              p_end_time: endTime,
              p_hold_minutes: holdMinutes,
            });
            data = legacy.data;
            error = legacy.error;
          }

          if (!error && data && data.length > 0) {
            if (!data[0].success) {
              return null;
            }
            const hold: BookingHold = {
              id: data[0].hold_id,
              space_id: spaceId,
              customer_id: customerId,
              vehicle_id: opts?.vehicleId ?? null,
              start_time: startTime,
              end_time: endTime,
              expires_at: data[0].expires_at,
              is_active: true,
              status: 'active',
              booking_type: opts?.bookingType || (opts?.source === 'quick_book' ? 'instant' : 'scheduled'),
              source: opts?.source || 'scheduled',
              idempotency_key: opts?.idempotencyKey || null,
              quoted_pricing_json: opts?.quotedPricingJson || null,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
            getLocalStore().createHold(spaceId, customerId, startTime, endTime, holdMinutes, opts);
            return hold;
          }

          // Fallback direct atomic table insert if RPC failed (try user client first, then service-role)
          const holdInsertPayload = {
            space_id: validSpaceId,
            customer_id: validCustomerId,
            vehicle_id: validVehicleId,
            start_time: startTime,
            end_time: endTime,
            expires_at: expiresAtIso,
            is_active: true,
            status: 'active',
            booking_type: opts?.bookingType || (opts?.source === 'quick_book' ? 'instant' : 'scheduled'),
            source: opts?.source || 'scheduled',
            idempotency_key: opts?.idempotencyKey || null,
            quoted_pricing_json: opts?.quotedPricingJson || null,
          };

          const holdFallbackPayload = {
            space_id: validSpaceId,
            customer_id: validCustomerId,
            start_time: startTime,
            end_time: endTime,
            expires_at: expiresAtIso,
            is_active: true,
          };

          const tryInsertHold = async (client: typeof supabase) => {
            let { data: ins, error: err } = await client
              .from('booking_holds')
              .insert(holdInsertPayload)
              .select()
              .single();

            if (err && err.code === 'PGRST204') {
              const fb = await client
                .from('booking_holds')
                .insert(holdFallbackPayload)
                .select()
                .single();
              ins = fb.data;
              err = fb.error;
            }
            return { ins, err };
          };

          let { ins: inserted, err: insErr } = await tryInsertHold(supabase);
          if (insErr || !inserted) {
            const svc = getSupabaseServiceRoleClient();
            if (svc) {
              const svcRes = await tryInsertHold(svc);
              inserted = svcRes.ins;
              insErr = svcRes.err;
            }
          }

          if (!insErr && inserted) {
            const hold: BookingHold = {
              id: inserted.id,
              space_id: spaceId,
              customer_id: customerId,
              vehicle_id: opts?.vehicleId ?? null,
              start_time: startTime,
              end_time: endTime,
              expires_at: inserted.expires_at,
              is_active: true,
              status: inserted.status || 'active',
              booking_type: opts?.bookingType || (opts?.source === 'quick_book' ? 'instant' : 'scheduled'),
              source: opts?.source || 'scheduled',
              idempotency_key: opts?.idempotencyKey || null,
              quoted_pricing_json: opts?.quotedPricingJson || null,
              created_at: inserted.created_at,
            };
            getLocalStore().createHold(spaceId, customerId, startTime, endTime, holdMinutes, opts);
            return hold;
          }

          console.error('[Repository] createHold failed in Supabase:', insErr?.message || error?.message);
          return null;
        } catch (e) {
          console.warn('[Repository] createHold notice:', e);
          return null;
        }
      }
      return getLocalStore().createHold(spaceId, customerId, startTime, endTime, holdMinutes, opts);
    });
  }

  async releaseHold(spaceId: string, customerId: string): Promise<void> {
    getLocalStore().releaseHold(spaceId, customerId);

    const validSpaceId = ensureValidUuid(spaceId);
    const validCustomerId = ensureValidUuid(customerId);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { error } = await supabase
          .from('booking_holds')
          .update({ is_active: false, status: 'released', updated_at: new Date().toISOString() })
          .eq('space_id', validSpaceId)
          .eq('customer_id', validCustomerId)
          .eq('is_active', true);

        if (error && error.code === 'PGRST204') {
          await supabase
            .from('booking_holds')
            .update({ is_active: false })
            .eq('space_id', validSpaceId)
            .eq('customer_id', validCustomerId);
        }
      } catch (e) {
        console.warn('[Repository] releaseHold error:', e);
      }
    }
  }

  async cleanupExpiredHoldsAndOtps(): Promise<{ expiredHolds: number; expiredBookings: number; expiredOtps: number }> {
    const supabase = await this.getClient();
    if (supabase) {
      try {
        await supabase.rpc('cleanup_expired_holds_and_otps');
      } catch (e) {
        console.warn('[Repository] cleanupExpiredHoldsAndOtps rpc error:', e);
      }
      try {
        await supabase.rpc('expire_stale_quick_book_holds');
      } catch {
        // Ignore if pre-migration
      }
    }
    return getLocalStore().cleanupExpiredHoldsAndOtps();
  }

  async isSpaceAvailable(spaceId: string, startTime: string, endTime: string, customerId?: string): Promise<boolean> {
    const evaluation = await availabilityRepo.evaluateSpace(spaceId, startTime, endTime, {
      excludingCustomerId: customerId,
    });
    return evaluation.available;
  }

  calculatePricing(
    space: ParkingSpace,
    startTime: string,
    endTime: string,
    customCommissionRate?: number | null,
    opts?: { instantProrate?: boolean }
  ) {
    return getLocalStore().calculatePricing(space, startTime, endTime, customCommissionRate, opts);
  }

  async calculatePricingWithPolicy(
    space: ParkingSpace,
    startTime: string,
    endTime: string,
    opts?: { instantProrate?: boolean }
  ) {
    const effective = await commissionService.resolveEffectiveCommissionForOwner(space.provider_id);
    const calc = getLocalStore().calculatePricing(
      space,
      startTime,
      endTime,
      effective.commissionPercentage / 100,
      opts
    );
    return {
      ...calc,
      commissionSource: effective.source,
    };
  }

  async getAllBookings(limit = 200): Promise<Booking[]> {
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('bookings')
          .select(`
            *,
            space:parking_spaces (*),
            vehicle:customer_vehicles (*)
          `)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (!error && data) {
          return this.enrichBookingsWithPublicIds(data as unknown as Booking[]);
        }
      } catch (e) {
        console.warn('[Repository] getAllBookings error:', e);
      }
    }
    if (getSupabaseConfigStatus().isConfigured) {
      return [];
    }
    return this.enrichBookingsWithPublicIds(getLocalStore().getAllBookings());
  }

  // -------------------------------------------------------------
  // 8. AUDIT LOGGING & COMPLIANCE
  // -------------------------------------------------------------

  async recordAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): Promise<void> {
    getLocalStore().recordAuditLog(entry);

    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { error } = await supabase.from('audit_logs').insert({
          id: crypto.randomUUID(),
          operator_email: entry.operator_email,
          action: entry.action,
          category: entry.category,
          target_id: entry.target_id || null,
          target_name: entry.target_name || null,
          details: entry.details || null,
        });

        if (error && error.code === 'PGRST204') {
          // If custom columns not yet added, use standard schema with metadata json
          await supabase.from('audit_logs').insert({
            id: crypto.randomUUID(),
            action: entry.action,
            entity_type: entry.category || 'system',
            entity_id: entry.target_id || null,
            metadata: {
              operator_email: entry.operator_email,
              category: entry.category,
              target_name: entry.target_name,
              details: entry.details,
            },
          });
        }
      } catch (e) {
        console.warn('[Repository] recordAuditLog error:', e);
      }
    }
  }

  async getAuditLogs(limit = 100): Promise<AuditLogEntry[]> {
    const supabase = await this.getClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('audit_logs')
          .select('*')
          .order('timestamp', { ascending: false })
          .limit(limit);

        if (!error && data && data.length > 0) {
          return data as AuditLogEntry[];
        }
      } catch (e) {
        console.warn('[Repository] getAuditLogs error:', e);
      }
    }
    return getLocalStore().getAuditLogs();
  }

  // -------------------------------------------------------------
  // 9. REVIEWS & RATINGS
  // -------------------------------------------------------------

  async createReview(review: Omit<Review, 'id' | 'created_at'> & { id?: string }): Promise<Review> {
    const validReviewId = ensureValidUuid(review.id);
    const validBookingId = ensureValidUuid(review.booking_id);
    const validSpaceId = ensureValidUuid(review.space_id);
    const validCustomerId = ensureValidUuid(review.customer_id);

    const normalizedReview: Review = {
      id: validReviewId,
      booking_id: validBookingId,
      space_id: validSpaceId,
      customer_id: validCustomerId,
      rating: Math.max(1, Math.min(5, Math.round(review.rating))),
      comment: review.comment ? review.comment.trim() : null,
      is_approved: review.is_approved ?? true,
      created_at: new Date().toISOString(),
    };

    const config = getSupabaseConfigStatus();
    const supabase = getSupabaseServiceRoleClient() || (await this.getClient());
    if (supabase) {
      const { error } = await supabase.from('reviews').upsert({
        id: validReviewId,
        booking_id: validBookingId,
        space_id: validSpaceId,
        customer_id: validCustomerId,
        rating: normalizedReview.rating,
        comment: normalizedReview.comment,
        is_approved: normalizedReview.is_approved,
        created_at: normalizedReview.created_at,
      });
      if (error) {
        console.error('[Repository] createReview failed:', error.message);
        throw new Error(`Failed to save review: ${error.message}`);
      }
    } else if (config.isConfigured) {
      throw new Error('Database client unavailable while saving review.');
    }

    getLocalStore().addReview({
      ...normalizedReview,
      id: validReviewId,
    });

    return normalizedReview;
  }

  async getReviewByBookingId(bookingId: string): Promise<Review | null> {
    const validBookingId = ensureValidUuid(bookingId);
    const config = getSupabaseConfigStatus();
    const supabase = getSupabaseServiceRoleClient() || (await this.getClient());
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('reviews')
          .select('*, customer:profiles (*), space:parking_spaces (*)')
          .or(`booking_id.eq.${validBookingId},id.eq.${validBookingId}`)
          .maybeSingle();

        if (!error) {
          return (data as unknown as Review) || null;
        }
        console.warn('[Repository] getReviewByBookingId error:', error.message);
      } catch (err: any) {
        console.warn('[Repository] getReviewByBookingId exception:', err?.message);
      }
    }

    if (config.isConfigured) {
      return null;
    }

    return getLocalStore().getAllReviews().find(r => r.booking_id === bookingId || r.booking_id === validBookingId || r.id === bookingId) || null;
  }

  async getReviewsByProvider(providerId: string): Promise<(Review & { space?: ParkingSpace; customer?: Profile })[]> {
    const config = getSupabaseConfigStatus();
    const spaces = await this.getSpacesByProvider(providerId);
    const spaceMap = new Map<string, ParkingSpace>();
    const spaceIds: string[] = [];

    for (const s of spaces) {
      spaceMap.set(s.id, s);
      spaceIds.push(s.id);
      const validUuid = ensureValidUuid(s.id);
      if (validUuid !== s.id) {
        spaceMap.set(validUuid, s);
        spaceIds.push(validUuid);
      }
      if (s.space_public_id) {
        spaceMap.set(s.space_public_id, s);
        const pubUuid = ensureValidUuid(s.space_public_id);
        spaceMap.set(pubUuid, s);
        spaceIds.push(pubUuid);
      }
    }

    const storeReviews = getLocalStore().getReviewsByProvider(providerId);
    const storeReviewMap = new Map(storeReviews.map(r => [r.id, r]));

    const supabase = getSupabaseServiceRoleClient() || (await this.getClient());
    if (supabase) {
      if (spaceIds.length === 0) {
        return [];
      }

      try {
        const { data, error } = await supabase
          .from('reviews')
          .select(`
            *,
            customer:profiles (*),
            space:parking_spaces (*)
          `)
          .in('space_id', spaceIds)
          .order('created_at', { ascending: false });

        if (!error && data) {
          const dbReviews = data as any[];
          return dbReviews.map((r) => {
            const localRev = storeReviewMap.get(r.id);
            const matchedSpace = spaceMap.get(r.space_id) || r.space;
            return {
              ...r,
              space: matchedSpace,
              response: localRev?.response || r.response || null,
              is_reported: localRev?.is_reported ?? r.is_reported ?? false,
              report_reason: localRev?.report_reason || r.report_reason || null,
            };
          });
        }
        if (error) {
          console.warn('[Repository] getReviewsByProvider error:', error.message);
        }
      } catch (err: any) {
        console.warn('[Repository] getReviewsByProvider exception:', err?.message);
      }
    }

    if (config.isConfigured) {
      return [];
    }

    return storeReviews;
  }

  async getReviewsBySpace(spaceId: string): Promise<(Review & { customer?: Profile })[]> {
    const validSpaceId = ensureValidUuid(spaceId);
    const config = getSupabaseConfigStatus();
    const supabase = getSupabaseServiceRoleClient() || (await this.getClient());
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('reviews')
          .select(`
            *,
            customer:profiles (*)
          `)
          .eq('space_id', validSpaceId)
          .eq('is_approved', true)
          .order('created_at', { ascending: false });

        if (!error && data) {
          return data as unknown as (Review & { customer?: Profile })[];
        }
        if (error) {
          console.warn('[Repository] getReviewsBySpace error:', error.message);
        }
      } catch (err: any) {
        console.warn('[Repository] getReviewsBySpace exception:', err?.message);
      }
    }

    if (config.isConfigured) {
      return [];
    }

    return getLocalStore().getReviewsBySpace(spaceId) as any;
  }

  // -------------------------------------------------------------
  // 10. HOW IT WORKS GUIDES & VIDEO WALKTHROUGHS
  // -------------------------------------------------------------

  private isMissingGuidesRelation(err: any): boolean {
    const code = err?.code || '';
    const msg = String(err?.message || '').toLowerCase();
    return code === 'PGRST205' || code === '42P01' || msg.includes('how_it_works_guides');
  }

  async getHowItWorksGuides(publishedOnly = false): Promise<{
    guides: HowItWorksGuide[];
    tableMissing: boolean;
  }> {
    const config = getSupabaseConfigStatus();
    const supabase = getSupabaseServiceRoleClient() || (await this.getClient());

    if (supabase && process.env.NODE_ENV !== 'test') {
      try {
        let query = supabase
          .from('how_it_works_guides')
          .select('*')
          .order('display_order', { ascending: true })
          .order('created_at', { ascending: false });

        if (publishedOnly) {
          query = query.eq('is_published', true);
        }

        const { data, error } = await query;
        if (!error && data) {
          const guides = data as HowItWorksGuide[];
          return { guides, tableMissing: false };
        }
        if (error && this.isMissingGuidesRelation(error)) {
          return {
            guides: getLocalStore().getGuides(publishedOnly),
            tableMissing: true,
          };
        }
        if (error) {
          console.warn('[Repository] getHowItWorksGuides error:', error.message);
        }
      } catch (err: any) {
        console.warn('[Repository] getHowItWorksGuides exception:', err?.message);
      }
    }

    return {
      guides: getLocalStore().getGuides(publishedOnly),
      tableMissing: config.isConfigured,
    };
  }

  async upsertHowItWorksGuide(
    input: Partial<HowItWorksGuide> &
      Pick<HowItWorksGuide, 'title' | 'content_type' | 'category' | 'summary' | 'body'>
  ): Promise<{ guide: HowItWorksGuide; persistedToDb: boolean }> {
    const now = new Date().toISOString();
    const validId = input.id ? ensureValidUuid(input.id) : crypto.randomUUID();
    const normalized: HowItWorksGuide = {
      id: validId,
      title: input.title.trim(),
      content_type: input.content_type,
      category: input.category,
      summary: input.summary.trim(),
      body: input.body.trim(),
      video_url: input.video_url?.trim() || null,
      thumbnail_url: input.thumbnail_url?.trim() || null,
      duration_label: input.duration_label?.trim() || null,
      display_order: Number.isFinite(Number(input.display_order)) ? Number(input.display_order) : 0,
      is_published: input.is_published ?? true,
      created_by: input.created_by ? ensureValidUuid(input.created_by) : null,
      created_at: input.created_at || now,
      updated_at: now,
    };

    const config = getSupabaseConfigStatus();
    const supabase = getSupabaseServiceRoleClient() || (await this.getClient());

    if (supabase && process.env.NODE_ENV !== 'test') {
      const dbPayload: Record<string, unknown> = {
        id: normalized.id,
        title: normalized.title,
        content_type: normalized.content_type,
        category: normalized.category,
        summary: normalized.summary,
        body: normalized.body,
        video_url: normalized.video_url,
        thumbnail_url: normalized.thumbnail_url,
        duration_label: normalized.duration_label,
        display_order: normalized.display_order,
        is_published: normalized.is_published,
        updated_at: normalized.updated_at,
      };
      if (normalized.created_by) {
        dbPayload.created_by = normalized.created_by;
      }

      const { data, error } = await supabase
        .from('how_it_works_guides')
        .upsert(dbPayload)
        .select()
        .single();

      if (!error && data) {
        const saved = data as HowItWorksGuide;
        getLocalStore().upsertGuide(saved);
        return { guide: saved, persistedToDb: true };
      }

      if (error && !this.isMissingGuidesRelation(error)) {
        throw new Error(`Failed to save guide: ${error.message}`);
      }
    } else if (config.isConfigured && process.env.NODE_ENV !== 'test') {
      throw new Error('Database connection unavailable while saving guide.');
    }

    getLocalStore().upsertGuide(normalized);
    return { guide: normalized, persistedToDb: false };
  }

  async deleteHowItWorksGuide(id: string): Promise<{ deleted: boolean; persistedToDb: boolean }> {
    const validId = ensureValidUuid(id);
    const supabase = getSupabaseServiceRoleClient() || (await this.getClient());

    if (supabase && process.env.NODE_ENV !== 'test') {
      const { error } = await supabase.from('how_it_works_guides').delete().eq('id', validId);
      if (!error) {
        getLocalStore().deleteGuide(id);
        getLocalStore().deleteGuide(validId);
        return { deleted: true, persistedToDb: true };
      }
      if (!this.isMissingGuidesRelation(error)) {
        throw new Error(`Failed to delete guide: ${error.message}`);
      }
    }

    const removed = getLocalStore().deleteGuide(id) || getLocalStore().deleteGuide(validId);
    return { deleted: removed, persistedToDb: false };
  }
}

export const repository = SupabaseRepository.getInstance();
