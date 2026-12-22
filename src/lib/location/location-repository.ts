import crypto from 'crypto';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { ensureValidUuid } from '@/lib/db/supabase-repository';
import { calculateDistanceKm } from '@/lib/geo/distance';
import { matchesSpaceSearch } from '@/lib/search/search-normalizer';
import { Country, State, City, Locality, ParkingSpace, VehicleType } from '@/types/database';

export interface CityWithStats extends City {
  listingCount: number;
  ownerCount: number;
  propertyCount: number;
  bookingCount: number;
  stateName: string;
  countryName: string;
}

export interface StateWithStats extends State {
  cityCount: number;
  activeCityCount: number;
  listingCount: number;
}

const STATE_CODE_MAP: Record<string, string> = {
  gujarat: 'GJ',
  maharashtra: 'MH',
  delhi: 'DL',
  'delhi ncr': 'DL',
  karnataka: 'KA',
  telangana: 'TS',
  'tamil nadu': 'TN',
  'west bengal': 'WB',
  rajasthan: 'RJ',
  'uttar pradesh': 'UP',
  'madhya pradesh': 'MP',
  kerala: 'KL',
  goa: 'GA',
  punjab: 'PB',
  haryana: 'HR',
};

const CITY_COORDS_MAP: Record<string, { lat: number; lng: number; code: string }> = {
  ahmedabad: { lat: 23.0225, lng: 72.5714, code: 'AMD' },
  surat: { lat: 21.1702, lng: 72.8311, code: 'STV' },
  vadodara: { lat: 22.3072, lng: 73.1812, code: 'BDQ' },
  rajkot: { lat: 22.3039, lng: 70.8022, code: 'RAJ' },
  gandhinagar: { lat: 23.2156, lng: 72.6369, code: 'GDN' },
  mumbai: { lat: 19.076, lng: 72.8777, code: 'BOM' },
  pune: { lat: 18.5204, lng: 73.8567, code: 'PNQ' },
  'delhi ncr': { lat: 28.6139, lng: 77.209, code: 'DEL' },
  bengaluru: { lat: 12.9716, lng: 77.5946, code: 'BLR' },
  hyderabad: { lat: 17.385, lng: 78.4867, code: 'HYD' },
  chennai: { lat: 13.0827, lng: 80.2707, code: 'MAA' },
  kolkata: { lat: 22.5726, lng: 88.3639, code: 'CCU' },
  jaipur: { lat: 26.9124, lng: 75.7873, code: 'JAI' },
  lucknow: { lat: 26.8467, lng: 80.9462, code: 'LKO' },
  indore: { lat: 22.7196, lng: 75.8577, code: 'IDR' },
};

function isMissingRelationError(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || '');
  return (
    err.code === 'PGRST205' ||
    err.code === '42P01' ||
    msg.includes('Could not find the table') ||
    msg.includes('does not exist')
  );
}

export class LocationRepository {
  private static instance: LocationRepository | null = null;
  private citiesCache: { data: CityWithStats[]; expiresAt: number } | null = null;

  public invalidateLocationCache(): void {
    this.citiesCache = null;
  }

  public static getInstance(): LocationRepository {
    if (!LocationRepository.instance) {
      LocationRepository.instance = new LocationRepository();
    }
    return LocationRepository.instance;
  }

  private async getClient() {
    return getSupabaseServiceRoleClient() || (await getSupabaseServerClient());
  }

  // -------------------------------------------------------------
  // 1. COUNTRIES
  // -------------------------------------------------------------
  async getCountries(activeOnly = false): Promise<Country[]> {
    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      try {
        let query = supabase.from('countries').select('*').order('name');
        if (activeOnly) query = query.eq('is_active', true);
        const { data, error } = await query;
        if (!error && data) {
          return data as Country[];
        }
        if (!isMissingRelationError(error)) {
          console.warn('[LocationRepo] getCountries error:', error?.message);
        }
      } catch (e) {
        console.warn('[LocationRepo] getCountries notice:', e);
      }
    }

    const list = getLocalStore().getCountries();
    return activeOnly ? list.filter((c) => c.is_active) : list;
  }

  // -------------------------------------------------------------
  // 2. STATES
  // -------------------------------------------------------------
  async getStates(params?: {
    countryId?: string;
    activeOnly?: boolean;
    includeStats?: boolean;
  }): Promise<StateWithStats[]> {
    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;
    const store = getLocalStore();

    let statesList: State[] = [];
    let citiesList: CityWithStats[] = [];

    if (supabase && !isTest) {
      try {
        let query = supabase.from('states').select('*').order('name');
        if (params?.countryId) query = query.eq('country_id', params.countryId);
        if (params?.activeOnly) query = query.eq('is_active', true);

        const { data, error } = await query;
        if (!error && data) {
          statesList = data as State[];
        } else if (isMissingRelationError(error)) {
          // Synthesize states cleanly from live Supabase cities + store
          const { data: dbCities } = await supabase.from('cities').select('*');
          const defaultCountryId = '11111111-1111-4111-a111-000000000001';
          const stateMap = new Map<string, State>();

          // Include any custom states added in local store
          for (const st of store.getStates()) {
            stateMap.set(st.name.toLowerCase(), st);
          }

          if (dbCities) {
            for (const c of dbCities) {
              const sName = (c.state || 'Gujarat').trim();
              const sKey = sName.toLowerCase();
              const existing = stateMap.get(sKey);
              if (!existing) {
                stateMap.set(sKey, {
                  id: ensureValidUuid(`state-${sKey}`),
                  country_id: defaultCountryId,
                  name: sName,
                  code: STATE_CODE_MAP[sKey] || sName.slice(0, 2).toUpperCase(),
                  is_active: true,
                  created_at: c.created_at,
                  updated_at: c.created_at,
                });
              }
            }
          }

          statesList = Array.from(stateMap.values()).sort((a, b) => a.name.localeCompare(b.name));
          if (params?.activeOnly) {
            statesList = statesList.filter((s) => s.is_active);
          }
        }
      } catch (e) {
        console.warn('[LocationRepo] getStates error:', e);
      }
    } else {
      statesList = store.getStates(params?.countryId);
      if (params?.activeOnly) {
        statesList = statesList.filter((s) => s.is_active);
      }
    }

    if (params?.includeStats) {
      citiesList = await this.getCities({ includeStats: true });
    }

    return statesList.map((st) => {
      const matchingCities = citiesList.filter(
        (c) =>
          c.state_id === st.id ||
          c.stateName.toLowerCase() === st.name.toLowerCase()
      );
      return {
        ...st,
        cityCount: matchingCities.length,
        activeCityCount: matchingCities.filter((c) => c.is_active).length,
        listingCount: matchingCities.reduce((sum, c) => sum + c.listingCount, 0),
      };
    });
  }

  async createState(input: {
    countryId?: string;
    name: string;
    code: string;
    isActive?: boolean;
  }): Promise<{ state?: State; error?: string }> {
    const name = input.name.trim();
    const code = input.code.trim().toUpperCase();
    const countryId = input.countryId || '11111111-1111-4111-a111-000000000001';

    if (name.length < 2) return { error: 'State name must be at least 2 characters.' };
    if (code.length < 2 || code.length > 5) return { error: 'State code must be 2–5 characters (e.g. GJ).' };

    const existing = await this.getStates();
    if (existing.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
      return { error: `State "${name}" already exists.` };
    }

    const newState: State = {
      id: ensureValidUuid(`state-${name.toLowerCase()}`),
      country_id: countryId,
      name,
      code,
      is_active: input.isActive ?? true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      try {
        const { data, error } = await supabase
          .from('states')
          .insert({
            country_id: countryId,
            name,
            code,
            is_active: newState.is_active,
          })
          .select()
          .single();

        if (!error && data) {
          getLocalStore().saveState(data as State);
          this.invalidateLocationCache();
          return { state: data as State };
        }
        if (error && !isMissingRelationError(error)) {
          return { error: error.message };
        }
      } catch (e: any) {
        console.warn('[LocationRepo] createState notice:', e?.message);
      }
    }

    getLocalStore().saveState(newState);
    return { state: newState };
  }

  async updateState(
    id: string,
    updates: { name?: string; code?: string; is_active?: boolean }
  ): Promise<{ state?: State; error?: string }> {
    const existing = (await this.getStates()).find((s) => s.id === id);
    if (!existing) return { error: 'State not found.' };

    if (updates.name) {
      const dup = (await this.getStates()).find(
        (s) => s.id !== id && s.name.toLowerCase() === updates.name!.trim().toLowerCase()
      );
      if (dup) return { error: `State "${updates.name}" already exists.` };
    }

    const updated: State = {
      ...existing,
      name: updates.name ? updates.name.trim() : existing.name,
      code: updates.code ? updates.code.trim().toUpperCase() : existing.code,
      is_active: updates.is_active !== undefined ? updates.is_active : existing.is_active,
      updated_at: new Date().toISOString(),
    };

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      try {
        const { data, error } = await supabase
          .from('states')
          .update({
            name: updated.name,
            code: updated.code,
            is_active: updated.is_active,
            updated_at: updated.updated_at,
          })
          .eq('id', id)
          .select()
          .single();

        if (!error && data) {
          getLocalStore().saveState(data as State);
          this.invalidateLocationCache();
          return { state: data as State };
        }
        if (error && !isMissingRelationError(error)) {
          return { error: error.message };
        }
      } catch (e: any) {
        console.warn('[LocationRepo] updateState notice:', e?.message);
      }
    }

    getLocalStore().saveState(updated);
    return { state: updated };
  }

  // -------------------------------------------------------------
  // 3. CITIES
  // -------------------------------------------------------------
  async getCities(params?: {
    stateId?: string;
    stateName?: string;
    activeOnly?: boolean;
    includeStats?: boolean;
    search?: string;
  }): Promise<CityWithStats[]> {
    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;
    const store = getLocalStore();

    let rawCities: CityWithStats[] = [];

    if (
      !isTest &&
      this.citiesCache &&
      Date.now() < this.citiesCache.expiresAt
    ) {
      rawCities = this.citiesCache.data.map((c) => ({ ...c }));
    } else if (supabase && !isTest) {
      try {
        const [{ data: citiesData, error }, { data: statesData }] = await Promise.all([
          supabase.from('cities').select('*').order('name'),
          supabase.from('states').select('*'),
        ]);
        if (!error && citiesData) {
          const statesById = new Map<string, State>();
          const statesByName = new Map<string, State>();
          if (statesData) {
            for (const s of statesData as State[]) {
              statesById.set(s.id, s);
              statesByName.set(s.name.toLowerCase(), s);
            }
          }

          // Deduplicate by lowercase city name + state just in case
          const seen = new Set<string>();
          for (const row of citiesData as any[]) {
            const cName = (row.name || '').trim();
            const sName = (row.state || statesById.get(row.state_id)?.name || 'Gujarat').trim();
            const dedupeKey = `${cName.toLowerCase()}::${sName.toLowerCase()}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);

            const fallbackMeta = CITY_COORDS_MAP[cName.toLowerCase()];
            const matchedState =
              (row.state_id && statesById.get(row.state_id)) ||
              statesByName.get(sName.toLowerCase()) ||
              store.getStates().find((s) => s.name.toLowerCase() === sName.toLowerCase());

            const resolvedStateId = row.state_id || matchedState?.id || ensureValidUuid(`state-${sName.toLowerCase()}`);

            rawCities.push({
              id: row.id,
              state_id: resolvedStateId,
              country_id: row.country_id || '11111111-1111-4111-a111-000000000001',
              name: cName,
              code: row.code || fallbackMeta?.code || cName.slice(0, 3).toUpperCase(),
              latitude: Number(row.latitude || fallbackMeta?.lat || 23.0225),
              longitude: Number(row.longitude || fallbackMeta?.lng || 72.5714),
              is_active: row.is_active !== false,
              state: matchedState || {
                id: resolvedStateId,
                country_id: '11111111-1111-4111-a111-000000000001',
                name: sName,
                code: STATE_CODE_MAP[sName.toLowerCase()] || sName.slice(0, 2).toUpperCase(),
                is_active: true,
              },
              stateName: sName,
              countryName: row.country || 'India',
              listingCount: 0,
              ownerCount: 0,
              propertyCount: 0,
              bookingCount: 0,
              created_at: row.created_at,
              updated_at: row.updated_at || row.created_at,
            });
          }
          if (rawCities.length > 0) {
            this.citiesCache = { data: rawCities.map((c) => ({ ...c })), expiresAt: Date.now() + 30_000 };
          }
        }
      } catch (e) {
        console.warn('[LocationRepo] getCities error:', e);
      }
    } else {
      const storeCities = store.getCities();
      rawCities = storeCities.map((c) => ({
        ...c,
        stateName: c.state?.name || 'Gujarat',
        countryName: c.country?.name || 'India',
        listingCount: 0,
        ownerCount: 0,
        propertyCount: 0,
        bookingCount: 0,
      }));
    }

    // Filter
    let filtered = rawCities;
    if (params?.activeOnly) {
      filtered = filtered.filter((c) => c.is_active && (c.state ? c.state.is_active : true));
    }
    if (params?.stateId) {
      filtered = filtered.filter((c) => c.state_id === params.stateId);
    }
    if (params?.stateName) {
      filtered = filtered.filter((c) => c.stateName.toLowerCase() === params.stateName!.toLowerCase());
    }
    if (params?.search && params.search.trim()) {
      const q = params.search.trim().toLowerCase();
      filtered = filtered.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.stateName.toLowerCase().includes(q) ||
          (c.code && c.code.toLowerCase().includes(q))
      );
    }

    if (params?.includeStats && filtered.length > 0) {
      await this.attachCityStats(filtered);
    }

    return filtered.sort((a, b) => a.name.localeCompare(b.name));
  }

  private async attachCityStats(cities: CityWithStats[]): Promise<void> {
    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    let allProps: any[] = [];
    let allSpaces: any[] = [];
    let allBookings: any[] = [];

    if (supabase && !isTest) {
      const [propsRes, spacesRes, bookingsRes] = await Promise.all([
        supabase.from('properties').select('id, city_id, city'),
        supabase.from('parking_spaces').select('id, property_id, provider_id, status, is_active'),
        supabase.from('bookings').select('id, space_id'),
      ]);
      allProps = propsRes.data || [];
      allSpaces = spacesRes.data || [];
      allBookings = bookingsRes.data || [];
    } else {
      const store = getLocalStore();
      allProps = store.getAllSpaces().map((s) => s.property).filter(Boolean);
      allSpaces = store.getAllSpaces();
      allBookings = store.getAllBookings();
    }

    for (const city of cities) {
      const matchingProps = allProps.filter(
        (p) =>
          p.city_id === city.id ||
          (p.city && p.city.trim().toLowerCase() === city.name.trim().toLowerCase())
      );
      const propIds = new Set(matchingProps.map((p) => p.id));
      const matchingSpaces = allSpaces.filter((s) => propIds.has(s.property_id));
      const spaceIds = new Set(matchingSpaces.map((s) => s.id));
      const matchingOwners = new Set(matchingSpaces.map((s) => s.provider_id));
      const matchingBookings = allBookings.filter((b) => spaceIds.has(b.space_id));

      city.propertyCount = propIds.size;
      city.listingCount = matchingSpaces.length;
      city.ownerCount = matchingOwners.size;
      city.bookingCount = matchingBookings.length;
    }
  }

  async getCityDependencies(cityId: string): Promise<{
    city?: CityWithStats;
    listingCount: number;
    ownerCount: number;
    propertyCount: number;
    bookingCount: number;
  }> {
    const cities = await this.getCities({ includeStats: true });
    const city = cities.find((c) => c.id === cityId);
    if (!city) {
      return { listingCount: 0, ownerCount: 0, propertyCount: 0, bookingCount: 0 };
    }
    return {
      city,
      listingCount: city.listingCount,
      ownerCount: city.ownerCount,
      propertyCount: city.propertyCount,
      bookingCount: city.bookingCount,
    };
  }

  async createCity(input: {
    stateId?: string;
    stateName?: string;
    name: string;
    code?: string;
    latitude?: number;
    longitude?: number;
    isActive?: boolean;
  }): Promise<{ city?: CityWithStats; error?: string }> {
    const name = input.name.trim();
    if (name.length < 2) return { error: 'City name must be at least 2 characters.' };

    const states = await this.getStates();
    let matchedState = input.stateId
      ? states.find((s) => s.id === input.stateId)
      : input.stateName
      ? states.find((s) => s.name.toLowerCase() === input.stateName!.trim().toLowerCase())
      : undefined;

    if (!matchedState && input.stateName) {
      matchedState = {
        id: ensureValidUuid(`state-${input.stateName.trim().toLowerCase()}`),
        country_id: '11111111-1111-4111-a111-000000000001',
        name: input.stateName.trim(),
        code: STATE_CODE_MAP[input.stateName.trim().toLowerCase()] || input.stateName.trim().slice(0, 2).toUpperCase(),
        is_active: true,
        cityCount: 0,
        activeCityCount: 0,
        listingCount: 0,
      };
    }

    if (!matchedState) {
      return { error: 'Valid state selection is required.' };
    }

    if (!matchedState.is_active) {
      return { error: `State "${matchedState.name}" is inactive. Activate the state before creating cities under it.` };
    }

    const existingCities = await this.getCities();
    const duplicate = existingCities.find(
      (c) =>
        c.name.toLowerCase() === name.toLowerCase() &&
        c.stateName.toLowerCase() === matchedState!.name.toLowerCase()
    );
    if (duplicate) {
      return { error: `City "${name}" already exists in ${matchedState.name}.` };
    }

    const fallback = CITY_COORDS_MAP[name.toLowerCase()];
    const lat = Number(input.latitude ?? fallback?.lat ?? 23.0225);
    const lng = Number(input.longitude ?? fallback?.lng ?? 72.5714);
    const code = (input.code || fallback?.code || name.slice(0, 3)).toUpperCase();
    const isActive = input.isActive ?? true;

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      try {
        const fullPayload: Record<string, unknown> = {
          name,
          state: matchedState.name,
          country: 'India',
          timezone: 'Asia/Kolkata',
          is_active: isActive,
          state_id: matchedState.id,
          country_id: matchedState.country_id,
          code,
          latitude: lat,
          longitude: lng,
        };

        let { data, error } = await supabase.from('cities').insert(fullPayload).select().single();
        if (error && (error.code === 'PGRST204' || String(error.message).includes('column'))) {
          // Retry with legacy columns if location migration DDL hasn't been executed yet
          const legacyPayload = {
            name,
            state: matchedState.name,
            country: 'India',
            timezone: 'Asia/Kolkata',
            is_active: isActive,
          };
          const retry = await supabase.from('cities').insert(legacyPayload).select().single();
          data = retry.data;
          error = retry.error;
        }

        if (error) {
          return { error: error.message };
        }

        const createdCity: CityWithStats = {
          id: data.id,
          state_id: data.state_id || matchedState.id,
          country_id: data.country_id || matchedState.country_id,
          name: data.name,
          code: data.code || code,
          latitude: Number(data.latitude || lat),
          longitude: Number(data.longitude || lng),
          is_active: data.is_active !== false,
          state: matchedState,
          stateName: matchedState.name,
          countryName: 'India',
          listingCount: 0,
          ownerCount: 0,
          propertyCount: 0,
          bookingCount: 0,
          created_at: data.created_at,
        };
        getLocalStore().saveCity(createdCity);
        this.invalidateLocationCache();
        return { city: createdCity };
      } catch (e: any) {
        return { error: e?.message || 'Failed to create city.' };
      }
    }

    const newCity: CityWithStats = {
      id: crypto.randomUUID(),
      state_id: matchedState.id,
      country_id: matchedState.country_id,
      name,
      code,
      latitude: lat,
      longitude: lng,
      is_active: isActive,
      state: matchedState,
      stateName: matchedState.name,
      countryName: 'India',
      listingCount: 0,
      ownerCount: 0,
      propertyCount: 0,
      bookingCount: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    getLocalStore().saveCity(newCity);
    return { city: newCity };
  }

  async updateCity(
    id: string,
    updates: {
      name?: string;
      stateId?: string;
      code?: string;
      latitude?: number;
      longitude?: number;
      is_active?: boolean;
    }
  ): Promise<{ city?: CityWithStats; error?: string }> {
    const cities = await this.getCities({ includeStats: true });
    const existing = cities.find((c) => c.id === id);
    if (!existing) return { error: 'City not found.' };

    const states = await this.getStates();
    const targetState = updates.stateId
      ? states.find((s) => s.id === updates.stateId)
      : existing.state;

    const newName = updates.name ? updates.name.trim() : existing.name;
    const stateName = targetState?.name || existing.stateName;

    const duplicate = cities.find(
      (c) =>
        c.id !== id &&
        c.name.toLowerCase() === newName.toLowerCase() &&
        c.stateName.toLowerCase() === stateName.toLowerCase()
    );
    if (duplicate) {
      return { error: `Another city named "${newName}" already exists in ${stateName}.` };
    }

    const updated: CityWithStats = {
      ...existing,
      name: newName,
      state_id: targetState?.id || existing.state_id,
      stateName,
      state: targetState,
      code: updates.code ? updates.code.trim().toUpperCase() : existing.code,
      latitude: updates.latitude !== undefined ? Number(updates.latitude) : existing.latitude,
      longitude: updates.longitude !== undefined ? Number(updates.longitude) : existing.longitude,
      is_active: updates.is_active !== undefined ? updates.is_active : existing.is_active,
      updated_at: new Date().toISOString(),
    };

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      try {
        const payload: Record<string, unknown> = {
          name: updated.name,
          state: stateName,
          is_active: updated.is_active,
          state_id: updated.state_id,
          code: updated.code,
          latitude: updated.latitude,
          longitude: updated.longitude,
          updated_at: updated.updated_at,
        };

        let { error } = await supabase.from('cities').update(payload).eq('id', id);
        if (error && (error.code === 'PGRST204' || String(error.message).includes('column'))) {
          const retry = await supabase
            .from('cities')
            .update({
              name: updated.name,
              state: stateName,
              is_active: updated.is_active,
            })
            .eq('id', id);
          error = retry.error;
        }
        if (error) return { error: error.message };
      } catch (e: any) {
        return { error: e?.message || 'Database update failed.' };
      }
    }

    getLocalStore().saveCity(updated);
    this.invalidateLocationCache();
    return { city: updated };
  }

  async deleteCity(id: string): Promise<{ success?: boolean; error?: string }> {
    const deps = await this.getCityDependencies(id);
    if (!deps.city) return { error: 'City not found.' };

    if (deps.listingCount > 0 || deps.propertyCount > 0 || deps.bookingCount > 0 || deps.ownerCount > 0) {
      return {
        error: `Cannot delete "${deps.city.name}" because it has ${deps.listingCount} parking listings, ${deps.ownerCount} owners, and ${deps.bookingCount} bookings. Deactivate the city instead to preserve historical records.`,
      };
    }

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      const { error } = await supabase.from('cities').delete().eq('id', id);
      if (error) return { error: error.message };
    }

    getLocalStore().deleteCityById(id);
    this.invalidateLocationCache();
    return { success: true };
  }

  // -------------------------------------------------------------
  // 4. LOCALITIES / AREAS
  // -------------------------------------------------------------
  async getLocalities(params?: {
    cityId?: string;
    cityName?: string;
    activeOnly?: boolean;
    query?: string;
  }): Promise<Locality[]> {
    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;
    const store = getLocalStore();

    let resolvedCityId = params?.cityId;
    if (!resolvedCityId && params?.cityName) {
      const allCities = await this.getCities();
      const matched = allCities.find(
        (c) => c.name.toLowerCase() === params.cityName!.trim().toLowerCase()
      );
      if (matched) resolvedCityId = matched.id;
    }

    let list: Locality[] = [];

    if (supabase && !isTest) {
      try {
        let q = supabase.from('localities').select('*').order('name');
        if (resolvedCityId) q = q.eq('city_id', resolvedCityId);
        if (params?.activeOnly) q = q.eq('is_active', true);

        const { data, error } = await q;
        if (!error && data) {
          list = data as Locality[];
        } else if (isMissingRelationError(error)) {
          // Read from legacy service_areas table
          let saQuery = supabase.from('service_areas').select('*').order('name');
          if (resolvedCityId) saQuery = saQuery.eq('city_id', resolvedCityId);
          if (params?.activeOnly) saQuery = saQuery.eq('is_active', true);

          const { data: saData } = await saQuery;
          if (saData) {
            list = saData.map((row: any) => ({
              id: row.id,
              city_id: row.city_id,
              name: row.name,
              postal_code: Array.isArray(row.postal_codes) ? row.postal_codes[0] : null,
              latitude: Number(row.latitude || 0),
              longitude: Number(row.longitude || 0),
              is_active: row.is_active !== false,
              created_at: row.created_at,
            }));
          }
        }
      } catch (e) {
        console.warn('[LocationRepo] getLocalities error:', e);
      }
    } else {
      list = store.getLocalities(resolvedCityId);
      if (params?.activeOnly) list = list.filter((l) => l.is_active);
    }

    if (params?.query && params.query.trim()) {
      const search = params.query.trim().toLowerCase();
      list = list.filter(
        (l) =>
          l.name.toLowerCase().includes(search) ||
          (l.postal_code && l.postal_code.includes(search))
      );
    }

    return list;
  }

  async createLocality(input: {
    cityId: string;
    name: string;
    postalCode?: string;
    latitude?: number;
    longitude?: number;
    isActive?: boolean;
  }): Promise<{ locality?: Locality; error?: string }> {
    const name = input.name.trim();
    if (name.length < 2) return { error: 'Locality name must be at least 2 characters.' };

    const cities = await this.getCities();
    const parentCity = cities.find((c) => c.id === input.cityId);
    if (!parentCity) return { error: 'Selected city does not exist.' };

    const existing = await this.getLocalities({ cityId: input.cityId });
    if (existing.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
      return { error: `Locality "${name}" already exists in ${parentCity.name}.` };
    }

    const lat = Number(input.latitude ?? parentCity.latitude);
    const lng = Number(input.longitude ?? parentCity.longitude);
    const isActive = input.isActive ?? true;

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    if (supabase && !isTest) {
      try {
        const { data, error } = await supabase
          .from('localities')
          .insert({
            city_id: input.cityId,
            name,
            postal_code: input.postalCode || null,
            latitude: lat,
            longitude: lng,
            is_active: isActive,
          })
          .select()
          .single();

        if (!error && data) {
          getLocalStore().saveLocality(data as Locality);
          return { locality: data as Locality };
        }

        if (isMissingRelationError(error)) {
          // Insert into service_areas table
          const { data: saData, error: saErr } = await supabase
            .from('service_areas')
            .insert({
              city_id: input.cityId,
              name,
              postal_codes: input.postalCode ? [input.postalCode] : ['380001'],
              latitude: lat,
              longitude: lng,
              is_active: isActive,
            })
            .select()
            .single();

          if (saErr) return { error: saErr.message };
          const loc: Locality = {
            id: saData.id,
            city_id: saData.city_id,
            name: saData.name,
            postal_code: saData.postal_codes?.[0] || input.postalCode || null,
            latitude: Number(saData.latitude),
            longitude: Number(saData.longitude),
            is_active: saData.is_active,
            created_at: saData.created_at,
          };
          getLocalStore().saveLocality(loc);
          return { locality: loc };
        }

        if (error) return { error: error.message };
      } catch (e: any) {
        return { error: e?.message || 'Failed to create locality.' };
      }
    }

    const newLoc: Locality = {
      id: crypto.randomUUID(),
      city_id: input.cityId,
      name,
      postal_code: input.postalCode || null,
      latitude: lat,
      longitude: lng,
      is_active: isActive,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    getLocalStore().saveLocality(newLoc);
    return { locality: newLoc };
  }

  // -------------------------------------------------------------
  // 5. LOCATION HIERARCHY VALIDATION (FOR OWNERS)
  // -------------------------------------------------------------
  async validateOwnerLocationHierarchy(input: {
    countryId?: string;
    stateId?: string;
    cityId?: string;
    cityName?: string;
    localityId?: string;
  }): Promise<{
    valid: boolean;
    error?: string;
    countryId: string;
    stateId: string;
    city: CityWithStats;
    locality?: Locality;
  }> {
    const cities = await this.getCities();
    const targetCity = input.cityId
      ? cities.find((c) => c.id === input.cityId)
      : input.cityName
      ? cities.find((c) => c.name.toLowerCase() === input.cityName!.trim().toLowerCase())
      : undefined;

    if (!targetCity) {
      return {
        valid: false,
        error: 'Invalid city selected. Owners can only list spaces in active ParkBnB-supported cities.',
      } as any;
    }

    if (!targetCity.is_active) {
      return {
        valid: false,
        error: `City "${targetCity.name}" is currently inactive or suspended by Admin.`,
      } as any;
    }

    if (input.stateId && targetCity.state_id !== input.stateId) {
      const states = await this.getStates();
      const st = states.find((s) => s.id === input.stateId);
      if (st && st.name.toLowerCase() !== targetCity.stateName.toLowerCase()) {
        return {
          valid: false,
          error: `City "${targetCity.name}" does not belong to state "${st.name}".`,
        } as any;
      }
    }

    if (targetCity.state && !targetCity.state.is_active) {
      return {
        valid: false,
        error: `State "${targetCity.stateName}" is currently inactive.`,
      } as any;
    }

    let matchedLocality: Locality | undefined;
    if (input.localityId && input.localityId !== 'custom') {
      const localities = await this.getLocalities({ cityId: targetCity.id });
      matchedLocality = localities.find((l) => l.id === input.localityId);
      if (!matchedLocality) {
        return {
          valid: false,
          error: `Selected locality does not belong to ${targetCity.name}.`,
        } as any;
      }
      if (!matchedLocality.is_active) {
        return {
          valid: false,
          error: `Selected locality "${matchedLocality.name}" is currently inactive.`,
        } as any;
      }
    }

    return {
      valid: true,
      countryId: targetCity.country_id || '11111111-1111-4111-a111-000000000001',
      stateId: targetCity.state_id,
      city: targetCity,
      locality: matchedLocality,
    };
  }

  // -------------------------------------------------------------
  // 6. STRICT CITY-ISOLATED DATABASE PARKING SEARCH
  // -------------------------------------------------------------
  async searchApprovedSpacesStrict(params: {
    cityId?: string;
    cityName?: string;
    locality?: string;
    vehicleType?: VehicleType;
    lat?: number;
    lng?: number;
    radiusKm?: number;
    limit?: number;
    offset?: number;
  }): Promise<{ spaces: (ParkingSpace & { distanceKm?: number })[]; total: number; city?: CityWithStats }> {
    const activeCities = await this.getCities({ activeOnly: true });

    let resolvedCity: CityWithStats | undefined;
    if (params.cityId) {
      resolvedCity = activeCities.find((c) => c.id === params.cityId);
      if (!resolvedCity) {
        // Check if city exists but is inactive — MUST return zero spaces, never fallback to other cities!
        const allCities = await this.getCities();
        const inactive = allCities.find((c) => c.id === params.cityId);
        if (inactive && !inactive.is_active) {
          return { spaces: [], total: 0, city: inactive };
        }
        return { spaces: [], total: 0 };
      }
    } else if (params.cityName) {
      resolvedCity = activeCities.find(
        (c) => c.name.trim().toLowerCase() === params.cityName!.trim().toLowerCase()
      );
      if (!resolvedCity) {
        return { spaces: [], total: 0 };
      }
    }

    const supabase = await this.getClient();
    const isTest = process.env.NODE_ENV === 'test' || !getSupabaseConfigStatus().isConfigured;

    let candidateSpaces: ParkingSpace[] = [];

    if (supabase && !isTest) {
      try {
        // Use !inner join on properties when city filter is present so Postgres enforces city boundary
        const selectStr = resolvedCity
          ? `*, property:properties!inner (*), photos:parking_space_photos (*)`
          : `*, property:properties (*), photos:parking_space_photos (*)`;

        let query = supabase
          .from('parking_spaces')
          .select(selectStr)
          .eq('status', 'approved')
          .eq('is_active', true);

        if (resolvedCity) {
          // Enforce city isolation at the PostgreSQL level!
          query = query.or(`city_id.eq.${resolvedCity.id},city.ilike.${resolvedCity.name}`, {
            foreignTable: 'properties',
          });
        }

        query = query.order('created_at', { ascending: false });
        const hasCoordFilter =
          typeof params.lat === 'number' &&
          typeof params.lng === 'number' &&
          !isNaN(params.lat) &&
          !isNaN(params.lng);
        if (!hasCoordFilter) {
          const dbLimit = Math.min((params.offset ?? 0) + (params.limit ?? 50) + 50, 300);
          query = query.limit(dbLimit);
        } else {
          query = query.limit(400);
        }

        const { data, error } = await query;
        if (!error && data) {
          candidateSpaces = data as unknown as ParkingSpace[];
        } else if (error) {
          console.warn('[LocationRepo] searchApprovedSpacesStrict query warning:', error.message);
          // Safe fallback query if city_id column doesn't exist yet
          const { data: fbData } = await supabase
            .from('parking_spaces')
            .select(`*, property:properties!inner (*), photos:parking_space_photos (*)`)
            .eq('status', 'approved')
            .eq('is_active', true)
            .ilike('properties.city', resolvedCity ? resolvedCity.name : '%')
            .order('created_at', { ascending: false });
          candidateSpaces = (fbData || []) as unknown as ParkingSpace[];
        }
      } catch (e) {
        console.warn('[LocationRepo] searchApprovedSpacesStrict error:', e);
      }
    } else {
      candidateSpaces = getLocalStore().getApprovedPublicSpaces();
    }

    // Strict active city boundary enforcement
    const activeCityNames = new Set(activeCities.map((c) => c.name.toLowerCase()));
    const activeCityIds = new Set(activeCities.map((c) => c.id));

    let results: (ParkingSpace & { distanceKm?: number })[] = candidateSpaces.filter((s) => {
      const propCityName = (s.property?.city || '').trim().toLowerCase();
      const propCityId = s.property?.city_id;

      // Ensure listing's city itself is active
      if (propCityId && !activeCityIds.has(propCityId)) return false;
      if (!propCityId && propCityName && !activeCityNames.has(propCityName)) return false;

      // Strict city filter
      if (resolvedCity) {
        const matchesId = propCityId ? propCityId === resolvedCity.id : false;
        const matchesName = propCityName === resolvedCity.name.trim().toLowerCase();
        if (!matchesId && !matchesName) return false;
      }

      if (params.vehicleType && s.vehicle_types && !s.vehicle_types.includes(params.vehicleType)) {
        return false;
      }

      if (params.locality && params.locality.trim()) {
        if (!matchesSpaceSearch(s, params.locality)) {
          return false;
        }
      }

      return true;
    });

    // Nearby coordinate radius calculation & sorting
    if (typeof params.lat === 'number' && typeof params.lng === 'number' && !isNaN(params.lat) && !isNaN(params.lng)) {
      const radius = params.radiusKm ?? 25;
      results = results
        .map((s) => {
          const pLat = s.property?.latitude ?? 0;
          const pLng = s.property?.longitude ?? 0;
          const d = calculateDistanceKm(params.lat!, params.lng!, pLat, pLng);
          return { ...s, distanceKm: d };
        })
        .filter((s) => s.distanceKm <= radius)
        .sort((a, b) => (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999));
    }

    const total = results.length;
    const offset = params.offset ?? 0;
    const limit = params.limit ?? 50;
    const paged = results.slice(offset, offset + limit);

    return { spaces: paged, total, city: resolvedCity };
  }
}

export const locationRepo = LocationRepository.getInstance();
