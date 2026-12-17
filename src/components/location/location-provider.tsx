'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, Suspense } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { CityWithStats } from '@/lib/location/location-repository';
import { ReverseGeocodeResult } from '@/lib/location/geocoding';

export interface DetectedLocationInfo {
  lat: number;
  lng: number;
  city: string;
  state?: string;
  locality?: string;
  matchedCity?: CityWithStats;
  isSupportedCity: boolean;
}

interface LocationContextValue {
  activeCities: CityWithStats[];
  loadingCities: boolean;
  selectedCity: CityWithStats | null;
  isModalOpen: boolean;
  openModal: (reason?: string) => void;
  closeModal: () => void;
  selectCity: (city: CityWithStats, opts?: { updateUrl?: boolean }) => Promise<void>;
  refreshCities: () => Promise<CityWithStats[]>;
  // Near Me / Geolocation
  detectingLocation: boolean;
  locationError: string | null;
  clearLocationError: () => void;
  detectedLocation: DetectedLocationInfo | null;
  pendingCitySwitch: { detected: DetectedLocationInfo; targetCity: CityWithStats } | null;
  confirmCitySwitch: () => Promise<void>;
  dismissCitySwitch: () => void;
  detectNearMe: () => Promise<ReverseGeocodeResult | null>;
  modalReason: string | null;
}

const LocationContext = createContext<LocationContextValue | undefined>(undefined);

const STORAGE_KEY = 'parkbnb_selected_city_v2';
const CITIES_SESSION_CACHE_KEY = 'parkbnb_active_cities_cache_v1';
const CITIES_CACHE_TTL_MS = 60_000;

function LocationUrlParamSync({
  onUrlParamsChange,
}: {
  onUrlParamsChange: (city: string | null, cityId: string | null) => void;
}) {
  const searchParams = useSearchParams();
  const city = searchParams?.get('city') ?? null;
  const cityId = searchParams?.get('cityId') ?? null;

  useEffect(() => {
    onUrlParamsChange(city, cityId);
  }, [city, cityId, onUrlParamsChange]);

  return null;
}

export function LocationProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [urlParams, setUrlParams] = useState<{ city: string | null; cityId: string | null }>({
    city: null,
    cityId: null,
  });

  const handleUrlParamsChange = useCallback((city: string | null, cityId: string | null) => {
    setUrlParams((prev) => (prev.city === city && prev.cityId === cityId ? prev : { city, cityId }));
  }, []);

  const [activeCities, setActiveCities] = useState<CityWithStats[]>([]);
  const [loadingCities, setLoadingCities] = useState(true);
  const [selectedCity, setSelectedCity] = useState<CityWithStats | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalReason, setModalReason] = useState<string | null>(null);
  const [hasInitialized, setHasInitialized] = useState(false);

  // Near Me state
  const [detectingLocation, setDetectingLocation] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [detectedLocation, setDetectedLocation] = useState<DetectedLocationInfo | null>(null);
  const [pendingCitySwitch, setPendingCitySwitch] = useState<{
    detected: DetectedLocationInfo;
    targetCity: CityWithStats;
  } | null>(null);

  const isCustomerDiscoveryRoute = Boolean(
    pathname &&
      !pathname.startsWith('/admin') &&
      !pathname.startsWith('/host') &&
      !pathname.startsWith('/account') &&
      !pathname.startsWith('/login') &&
      !pathname.startsWith('/register') &&
      !pathname.startsWith('/staff')
  );

  const persistCityPreference = useCallback(async (city: CityWithStats) => {
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            id: city.id,
            name: city.name,
            state_id: city.state_id,
            stateName: city.stateName,
            latitude: city.latitude,
            longitude: city.longitude,
          })
        );
      }
    } catch {
      // Ignore storage errors
    }

    try {
      await fetch('/api/locations/preference', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cityId: city.id, cityName: city.name }),
      });
    } catch {
      // Non-blocking preference sync
    }
  }, []);

  const refreshCities = useCallback(async (withStats = false) => {
    try {
      const qs = withStats ? 'activeOnly=true&includeStats=true' : 'activeOnly=true';
      const res = await fetch(`/api/locations/cities?${qs}`, {
        cache: withStats ? 'no-store' : 'default',
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.cities)) {
        setActiveCities(data.cities);
        if (!withStats && typeof window !== 'undefined') {
          try {
            sessionStorage.setItem(
              CITIES_SESSION_CACHE_KEY,
              JSON.stringify({ ts: Date.now(), cities: data.cities })
            );
          } catch {
            // Ignore storage quota errors
          }
        }
        return data.cities as CityWithStats[];
      }
    } catch {
      // Keep existing
    }
    return [] as CityWithStats[];
  }, []);

  // Initialize cities and restore selected city preference cleanly
  useEffect(() => {
    let cancelled = false;

    // Instant localStorage hydration before network completes (prevents city chip delay on slow connections)
    if (typeof window !== 'undefined') {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed?.id && parsed?.name) {
            setSelectedCity(
              (prev) =>
                prev ||
                ({
                  id: String(parsed.id),
                  name: String(parsed.name),
                  state_id: String(parsed.state_id || ''),
                  stateName: String(parsed.stateName || ''),
                  countryName: 'India',
                  latitude:
                    typeof parsed.latitude === 'number' && Number.isFinite(parsed.latitude)
                      ? parsed.latitude
                      : 0,
                  longitude:
                    typeof parsed.longitude === 'number' && Number.isFinite(parsed.longitude)
                      ? parsed.longitude
                      : 0,
                  is_active: true,
                  listingCount: 0,
                  ownerCount: 0,
                  propertyCount: 0,
                  bookingCount: 0,
                  created_at: '',
                  updated_at: '',
                } as CityWithStats)
            );
          }
        }
      } catch {
        // Ignore malformed localStorage
      }
    }

    // Do not block Host, Admin, or Auth portals with eager public city-stats API fetches
    if (!isCustomerDiscoveryRoute) {
      setLoadingCities(false);
      setHasInitialized(true);
      return;
    }

    async function init() {
      setLoadingCities(true);
      try {
        let cachedCities: CityWithStats[] | null = null;
        if (typeof window !== 'undefined') {
          try {
            const rawCache = sessionStorage.getItem(CITIES_SESSION_CACHE_KEY);
            if (rawCache) {
              const parsedCache = JSON.parse(rawCache);
              if (
                parsedCache &&
                typeof parsedCache.ts === 'number' &&
                Date.now() - parsedCache.ts < CITIES_CACHE_TTL_MS &&
                Array.isArray(parsedCache.cities)
              ) {
                cachedCities = parsedCache.cities as CityWithStats[];
                setActiveCities(cachedCities);
                setLoadingCities(false);
              }
            }
          } catch {
            // Ignore malformed cache
          }
        }

        const [citiesJson, prefJson] = await Promise.all([
          cachedCities
            ? Promise.resolve({ success: true, cities: cachedCities })
            : fetch('/api/locations/cities?activeOnly=true').then((r) => r.json()),
          fetch('/api/locations/preference', { cache: 'no-store' }).then((r) => r.json()),
        ]);
        if (cancelled) return;

        const loadedCities: CityWithStats[] = citiesJson.success ? citiesJson.cities || [] : [];
        if (!cachedCities && typeof window !== 'undefined' && loadedCities.length > 0) {
          try {
            sessionStorage.setItem(
              CITIES_SESSION_CACHE_KEY,
              JSON.stringify({ ts: Date.now(), cities: loadedCities })
            );
          } catch {
            // Ignore
          }
        }
        setActiveCities(loadedCities);

        // 1. URL query param takes precedence on /search
        const currentParams =
          typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
        const urlCity = urlParams.city || currentParams?.get('city');
        const urlCityId = urlParams.cityId || currentParams?.get('cityId');
        let resolved: CityWithStats | null = null;

        if (urlCityId && urlCityId !== 'all') {
          resolved = loadedCities.find((c) => c.id === urlCityId) || null;
        } else if (urlCity && urlCity !== 'all') {
          resolved = loadedCities.find((c) => c.name.toLowerCase() === urlCity.trim().toLowerCase()) || null;
        }

        // 2. Server cookie / profile preference
        if (!resolved && prefJson.success && prefJson.selectedCity) {
          resolved = loadedCities.find((c) => c.id === prefJson.selectedCity.id) || null;
        }

        // 3. LocalStorage guest preference fallback
        let hadInvalidLocalCity = false;
        if (!resolved && typeof window !== 'undefined') {
          try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
              const parsed = JSON.parse(raw);
              resolved =
                loadedCities.find(
                  (c) =>
                    c.id === parsed.id ||
                    (parsed.name && c.name.toLowerCase() === String(parsed.name).toLowerCase())
                ) || null;
              if (!resolved && (parsed.id || parsed.name)) {
                hadInvalidLocalCity = true;
                localStorage.removeItem(STORAGE_KEY);
              }
            }
          } catch {
            // Ignore malformed localStorage
          }
        }

        if (resolved) {
          setSelectedCity(resolved);
        } else if (
          isCustomerDiscoveryRoute &&
          !hasInitialized &&
          !pathname?.startsWith('/quick-book') &&
          !pathname?.startsWith('/parking/')
        ) {
          // Prompt customer on first visit OR if previously saved city became inactive
          if (prefJson.wasDeactivated || hadInvalidLocalCity) {
            setModalReason('Your previously selected city is currently unavailable. Please choose another active city.');
          }
          setIsModalOpen(true);
        }
      } catch (e) {
        console.warn('[LocationProvider] Initialization notice:', e);
      } finally {
        if (!cancelled) {
          setLoadingCities(false);
          setHasInitialized(true);
        }
      }
    }

    init();
    return () => {
      cancelled = true;
    };
    // Run once on mount + sync when URL explicitly sets city
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep selectedCity synced if user navigates with ?city= or browser back/forward
  useEffect(() => {
    if (!hasInitialized || activeCities.length === 0) return;
    const urlCity = urlParams.city;
    const urlCityId = urlParams.cityId;
    if (urlCityId && urlCityId !== 'all') {
      const match = activeCities.find((c) => c.id === urlCityId);
      if (match && match.id !== selectedCity?.id) {
        setSelectedCity(match);
        persistCityPreference(match);
      }
    } else if (urlCity && urlCity !== 'all') {
      const match = activeCities.find((c) => c.name.toLowerCase() === urlCity.trim().toLowerCase());
      if (match && match.id !== selectedCity?.id) {
        setSelectedCity(match);
        persistCityPreference(match);
      }
    }
  }, [urlParams.city, urlParams.cityId, activeCities, hasInitialized, selectedCity?.id, persistCityPreference]);

  const selectCity = useCallback(
    async (city: CityWithStats, opts?: { updateUrl?: boolean }) => {
      setSelectedCity(city);
      setModalReason(null);
      setIsModalOpen(false);
      setPendingCitySwitch(null);
      setLocationError(null);
      await persistCityPreference(city);

      if (opts?.updateUrl !== false && pathname?.startsWith('/search')) {
        const params = new URLSearchParams(
          typeof window !== 'undefined' ? window.location.search : ''
        );
        params.set('city', city.name);
        params.set('cityId', city.id);
        // Reset incompatible locality/destination filter when changing cities
        if (selectedCity && selectedCity.id !== city.id) {
          params.delete('destination');
          params.delete('locality');
        }
        router.push(`/search?${params.toString()}`);
      }
    },
    [pathname, router, selectedCity, persistCityPreference]
  );

  const openModal = useCallback((reason?: string) => {
    setModalReason(reason || null);
    setLocationError(null);
    setIsModalOpen(true);
    if (activeCities.length === 0) {
      void refreshCities(false);
    }
  }, [activeCities.length, refreshCities]);

  const closeModal = useCallback(() => {
    setIsModalOpen(false);
    setModalReason(null);
  }, []);

  const detectNearMe = useCallback(async (): Promise<ReverseGeocodeResult | null> => {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      setLocationError('Geolocation is not supported by your browser. Please select your city manually.');
      return null;
    }

    setDetectingLocation(true);
    setLocationError(null);

    try {
      const position = await new Promise<GeolocationPosition>((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 12000,
          maximumAge: 30000,
        });
      });

      const lat = position.coords.latitude;
      const lng = position.coords.longitude;

      const res = await fetch('/api/locations/reverse-geocode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lat, lng }),
      });

      const data: ReverseGeocodeResult = await res.json();
      if (!res.ok || !data.success) {
        setLocationError(
          data.error || 'Could not resolve your GPS coordinates to a city. Please choose your city manually.'
        );
        return null;
      }

      const matched = data.matchedCity
        ? activeCities.find((c) => c.id === data.matchedCity!.id) || (data.matchedCity as CityWithStats)
        : undefined;

      const info: DetectedLocationInfo = {
        lat,
        lng,
        city: data.city || matched?.name || 'Unknown City',
        state: data.state,
        locality: data.locality,
        matchedCity: matched,
        isSupportedCity: Boolean(data.isSupportedCity && matched),
      };

      setDetectedLocation(info);

      if (!info.isSupportedCity || !matched) {
        setLocationError(
          `We detected your location in ${info.city}${info.state ? `, ${info.state}` : ''}, which is not live on ParkBnB yet. Please choose an available city below.`
        );
        return data;
      }

      // If user already chose another city manually, ask before overwriting!
      if (selectedCity && selectedCity.id !== matched.id) {
        setPendingCitySwitch({ detected: info, targetCity: matched });
      } else {
        await selectCity(matched);
      }

      return data;
    } catch (err: any) {
      let msg = 'Unable to detect your location. Please select your city manually.';
      if (err?.code === 1) {
        msg = 'Location permission was denied. Please enable GPS permission in your browser or choose a city manually below.';
      } else if (err?.code === 2) {
        msg = 'GPS location unavailable right now. Please choose your city manually.';
      } else if (err?.code === 3) {
        msg = 'Location detection timed out. Please try again or pick a city manually.';
      }
      setLocationError(msg);
      return null;
    } finally {
      setDetectingLocation(false);
    }
  }, [activeCities, selectedCity, selectCity]);

  const confirmCitySwitch = useCallback(async () => {
    if (!pendingCitySwitch) return;
    await selectCity(pendingCitySwitch.targetCity);
  }, [pendingCitySwitch, selectCity]);

  const dismissCitySwitch = useCallback(() => {
    setPendingCitySwitch(null);
  }, []);

  const clearLocationError = useCallback(() => setLocationError(null), []);

  const contextValue = useMemo<LocationContextValue>(
    () => ({
      activeCities,
      loadingCities,
      selectedCity,
      isModalOpen,
      openModal,
      closeModal,
      selectCity,
      refreshCities,
      detectingLocation,
      locationError,
      clearLocationError,
      detectedLocation,
      pendingCitySwitch,
      confirmCitySwitch,
      dismissCitySwitch,
      detectNearMe,
      modalReason,
    }),
    [
      activeCities,
      loadingCities,
      selectedCity,
      isModalOpen,
      openModal,
      closeModal,
      selectCity,
      refreshCities,
      detectingLocation,
      locationError,
      clearLocationError,
      detectedLocation,
      pendingCitySwitch,
      confirmCitySwitch,
      dismissCitySwitch,
      detectNearMe,
      modalReason,
    ]
  );

  return (
    <LocationContext.Provider value={contextValue}>
      <Suspense fallback={null}>
        <LocationUrlParamSync onUrlParamsChange={handleUrlParamsChange} />
      </Suspense>
      {children}
    </LocationContext.Provider>
  );
}

export function useLocationContext() {
  const ctx = useContext(LocationContext);
  if (!ctx) {
    throw new Error('useLocationContext must be used inside LocationProvider');
  }
  return ctx;
}
