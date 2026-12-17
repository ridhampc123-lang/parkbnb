'use client';

import { Suspense, useState, useMemo, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  Search,
  MapPin,
  Filter,
  Car,
  Zap,
  Shield,
  ChevronRight,
  ChevronDown,
  SlidersHorizontal,
  Loader2,
  CheckCircle2,
  Building,
  Navigation,
  Compass,
  X,
  AlertCircle,
  Clock,
  Calendar,
  RefreshCw
} from 'lucide-react';
import { ParkingSpace, VehicleType, Locality, UserRole } from '@/types/database';
import { getPortalHomePath } from '@/lib/auth/rbac';
import { calculateDistanceKm, formatDistanceInfo } from '@/lib/geo/distance';
import { checkBatchAvailabilityAction } from '@/server/actions/booking-actions';
import { matchesSpaceSearch } from '@/lib/search/search-normalizer';
import { useLocationContext } from '@/components/location/location-provider';
import { DEFAULT_PARKING_TIMEZONE, getLocalPartsInTimezone, localDateTimeToUtcIso } from '@/lib/availability/timezone';
import { subscribePortalRealtimeEvents, usePortalRealtimeSync } from '@/lib/realtime/use-portal-sync';

interface ParkingSpaceWithDistance extends ParkingSpace {
  distanceKm?: number;
  distanceText?: string;
  walkingTimeMinutes?: number;
  drivingTimeMinutes?: number;
}

export function SearchClient({
  initialSpaces,
  initialCityName = '',
  initialCityId = '',
  viewerRole = null,
}: {
  initialSpaces: ParkingSpace[];
  initialCityName?: string;
  initialCityId?: string;
  viewerRole?: UserRole | null;
}) {
  const router = useRouter();
  const isNonCustomerSignedIn = Boolean(viewerRole && viewerRole !== 'customer');
  const searchParams = useSearchParams();
  usePortalRealtimeSync({ role: 'public', autoRefreshRouter: false });
  const {
    activeCities,
    selectedCity,
    selectCity,
    openModal,
    detectNearMe,
    detectingLocation,
    detectedLocation,
    locationError: globalLocationError,
    clearLocationError,
  } = useLocationContext();

  const [spaces, setSpaces] = useState<ParkingSpace[]>(initialSpaces);
  const [isCityLoading, setIsCityLoading] = useState(false);
  const [isLiveSyncing, setIsLiveSyncing] = useState(false);
  const [lastSyncedTime, setLastSyncedTime] = useState<string>('Just now');

  const initialDestination = searchParams.get('destination') || '';
  const initialCity = searchParams.get('city') || initialCityName || selectedCity?.name || '';

  const todayStr = useMemo(
    () => getLocalPartsInTimezone(Date.now(), DEFAULT_PARKING_TIMEZONE).dateStr,
    []
  );
  const initialStartDate = searchParams.get('start_date') || todayStr;
  const initialStartTime = searchParams.get('start_time') || '10:00';
  const paramEndDate = searchParams.get('end_date');
  const initialEndDate =
    paramEndDate && paramEndDate >= initialStartDate ? paramEndDate : initialStartDate;
  const initialEndTime = searchParams.get('end_time') || '14:00';

  const [destination, setDestination] = useState(initialDestination);
  const [cityFilter, setCityFilter] = useState<string>(initialCity);
  const [activeCityId, setActiveCityId] = useState<string>(
    searchParams.get('cityId') || initialCityId || selectedCity?.id || ''
  );
  const prevCityRef = useRef<string>(activeCityId || initialCity);

  // Scoped Area / Locality Autocomplete
  const [showAreaSuggestions, setShowAreaSuggestions] = useState(false);
  const [localitySuggestions, setLocalitySuggestions] = useState<Locality[]>([]);
  const [landmarkSuggestions, setLandmarkSuggestions] = useState<
    { label: string; area: string; city: string; state: string }[]
  >([]);
  const areaInputRef = useRef<HTMLDivElement>(null);

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 15;

  // Keep local activeCityId & cityFilter aligned with global LocationProvider
  useEffect(() => {
    if (!selectedCity) return;
    const changed =
      (activeCityId && activeCityId !== selectedCity.id) ||
      (!activeCityId && cityFilter && cityFilter.toLowerCase() !== selectedCity.name.toLowerCase());

    setActiveCityId(selectedCity.id);
    setCityFilter(selectedCity.name);

    if (changed) {
      // Clear incompatible locality filter & old-city results immediately when switching city
      setDestination('');
      setCurrentPage(1);
    }
  }, [selectedCity, activeCityId, cityFilter]);

  // Close autocomplete dropdown on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (areaInputRef.current && !areaInputRef.current.contains(e.target as Node)) {
        setShowAreaSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  // Backend fetch strictly scoped to activeCityId / cityFilter whenever active city changes
  const fetchCitySpaces = useCallback(
    async (targetCityId: string, targetCityName: string, showFullLoader = false) => {
      if (!targetCityId && !targetCityName) return;
      if (showFullLoader) {
        setSpaces([]);
        setIsCityLoading(true);
      }
      try {
        const qs = new URLSearchParams();
        if (targetCityId) qs.set('cityId', targetCityId);
        if (targetCityName) qs.set('cityName', targetCityName);

        const res = await fetch(`/api/parking/search?${qs.toString()}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache' },
        });
        if (res.ok) {
          const data = await res.json();
          if (data.success && Array.isArray(data.spaces)) {
            setSpaces(data.spaces);
            const now = new Date();
            setLastSyncedTime(`${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`);
          }
        }
      } catch {
        if (showFullLoader) setSpaces([]);
      } finally {
        if (showFullLoader) setIsCityLoading(false);
      }
    },
    []
  );

  // Trigger clean city reload whenever active city changes
  useEffect(() => {
    const cityKey = activeCityId || cityFilter;
    if (!cityKey) return;
    if (prevCityRef.current !== cityKey) {
      prevCityRef.current = cityKey;
      fetchCitySpaces(activeCityId, cityFilter, true);
    }
  }, [activeCityId, cityFilter, fetchCitySpaces]);

  // Debounced area autocomplete strictly inside active city (only when dropdown active or typed)
  useEffect(() => {
    if ((!activeCityId && !cityFilter) || (!showAreaSuggestions && !destination.trim())) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const qs = new URLSearchParams();
        if (activeCityId) qs.set('cityId', activeCityId);
        else if (cityFilter) qs.set('cityName', cityFilter);
        qs.set('q', destination);
        const res = await fetch(`/api/locations/search?${qs.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const data = await res.json();
        if (!controller.signal.aborted && data.success) {
          setLocalitySuggestions(data.localities || []);
          setLandmarkSuggestions(data.suggestions || []);
        }
      } catch {
        // Ignore aborted or transient errors
      }
    }, 220);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [destination, activeCityId, cityFilter, showAreaSuggestions]);

  // Live space revalidation: automatically syncs newly approved spaces strictly within active city
  const liveSyncInFlightRef = useRef(false);
  const lastLiveSyncAtRef = useRef(0);

  const refreshLiveSpaces = useCallback(
    async (isManual = false) => {
      if (liveSyncInFlightRef.current) return;
      if (!isManual && Date.now() - lastLiveSyncAtRef.current < 4000) return;
      liveSyncInFlightRef.current = true;
      if (isManual) setIsLiveSyncing(true);
      try {
        const qs = new URLSearchParams();
        if (activeCityId) qs.set('cityId', activeCityId);
        if (cityFilter) qs.set('cityName', cityFilter);

        const res = await fetch(`/api/spaces/live?${qs.toString()}`, {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache' },
        });
        if (res.ok) {
          const data = await res.json();
          if (data.success && Array.isArray(data.spaces)) {
            setSpaces(data.spaces);
            lastLiveSyncAtRef.current = Date.now();
            const now = new Date();
            setLastSyncedTime(`${now.getHours()}:${String(now.getMinutes()).padStart(2, '0')}`);
          }
        }
      } catch {
        // Keep existing spaces silently if offline
      } finally {
        liveSyncInFlightRef.current = false;
        if (isManual) setIsLiveSyncing(false);
      }
    },
    [activeCityId, cityFilter]
  );

  // Sync on tab focus, visibility change, realtime events, and backup poll (45s)
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshLiveSpaces();
      }
    };
    const handleFocus = () => {
      refreshLiveSpaces();
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleVisibility);

    const unsubscribeRealtime = subscribePortalRealtimeEvents(
      () => {
        refreshLiveSpaces(true);
      },
      ['space', 'booking']
    );

    const interval = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshLiveSpaces();
      }
    }, 45_000);

    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleVisibility);
      unsubscribeRealtime();
      clearInterval(interval);
    };
  }, [refreshLiveSpaces]);
  const [vehicleFilter, setVehicleFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [evOnly, setEvOnly] = useState(false);
  const [maxPrice, setMaxPrice] = useState<number>(200);
  const [sortBy, setSortBy] = useState<'price_asc' | 'price_desc' | 'distance_asc'>('price_asc');
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);

  // Time & Slot Availability State
  const [startDate, setStartDate] = useState(initialStartDate);
  const [startTime, setStartTime] = useState(initialStartTime);
  const [endDate, setEndDate] = useState(initialEndDate);
  const [endTime, setEndTime] = useState(initialEndTime);
  const [hideOccupied, setHideOccupied] = useState(false);
  const [availabilityMap, setAvailabilityMap] = useState<Record<string, boolean>>({});
  const [checkingAvailability, setCheckingAvailability] = useState(false);
  const [availabilityTick, setAvailabilityTick] = useState(0);

  // Customer live GPS Location State
  const [customerCoords, setCustomerCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [maxRadiusKm, setMaxRadiusKm] = useState<number | null>(null);

  // Mobile App Controls
  const [mobileTab, setMobileTab] = useState<'list' | 'map'>('list');
  const [isFilterSheetOpen, setIsFilterSheetOpen] = useState(false);

  // Real-time batch check of parking space availability
  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      setAvailabilityTick((t) => t + 1);
    }, ['space', 'booking', 'cancellation']);
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function checkAvailability() {
      if (!startDate || !startTime || !endDate || !endTime) return;
      const startIso = localDateTimeToUtcIso(startDate, startTime, DEFAULT_PARKING_TIMEZONE);
      const endIso = localDateTimeToUtcIso(endDate, endTime, DEFAULT_PARKING_TIMEZONE);
      const sMs = new Date(startIso).getTime();
      const eMs = new Date(endIso).getTime();
      if (isNaN(sMs) || isNaN(eMs) || eMs <= sMs) {
        if (!cancelled) setAvailabilityMap({});
        return;
      }

      const spaceIds = spaces.map((s) => s.id);
      if (spaceIds.length === 0) return;

      setCheckingAvailability(true);
      try {
        const res = await checkBatchAvailabilityAction({
          spaceIds,
          startTime: startIso,
          endTime: endIso,
          vehicleType: vehicleFilter !== 'all' ? (vehicleFilter as VehicleType) : undefined,
        });
        if (!cancelled && res.availabilityMap) {
          setAvailabilityMap(res.availabilityMap);
        }
      } catch {
        // Silently ignore network check glitches
      } finally {
        if (!cancelled) {
          setCheckingAvailability(false);
        }
      }
    }

    const timer = setTimeout(() => {
      checkAvailability();
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [spaces, startDate, startTime, endDate, endTime, vehicleFilter, availabilityTick]);

  const occupiedCount = useMemo(() => {
    return Object.values(availabilityMap).filter((v) => v === false).length;
  }, [availabilityMap]);

  // Active Filter Count for mobile badge
  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (cityFilter !== 'all') count++;
    if (vehicleFilter !== 'all') count++;
    if (typeFilter !== 'all') count++;
    if (evOnly) count++;
    if (maxPrice < 200) count++;
    if (sortBy !== 'price_asc' && sortBy !== 'distance_asc') count++;
    if (hideOccupied) count++;
    return count;
  }, [cityFilter, vehicleFilter, typeFilter, evOnly, maxPrice, sortBy, hideOccupied]);

  // Active City configuration from live DB activeCities
  const activeCityConfig = useMemo(
    () =>
      activeCities.find(
        (c) =>
          c.id === activeCityId ||
          c.name.toLowerCase() === cityFilter.toLowerCase()
      ) || selectedCity,
    [activeCities, activeCityId, cityFilter, selectedCity]
  );

  // Real Near Me Location Detection (GPS + Reverse Geocode + Active City Boundary)
  const handleDetectLocation = async () => {
    setLocationLoading(true);
    setLocationError(null);
    clearLocationError();
    try {
      const geoRes = await detectNearMe();
      if (geoRes?.success && geoRes.isSupportedCity && geoRes.matchedCity) {
        setCustomerCoords({ lat: geoRes.latitude, lng: geoRes.longitude });
        setSortBy('distance_asc');
        setCityFilter(geoRes.matchedCity.name);
        setActiveCityId(geoRes.matchedCity.id);
        setCurrentPage(1);

        // Fetch backend nearby spaces strictly within matched city
        const nearbyRes = await fetch(
          `/api/parking/nearby?lat=${geoRes.latitude}&lng=${geoRes.longitude}&cityId=${encodeURIComponent(geoRes.matchedCity.id)}&radiusKm=${maxRadiusKm ?? 25}`,
          { cache: 'no-store' }
        );
        const nearbyJson = await nearbyRes.json();
        if (nearbyJson.success && Array.isArray(nearbyJson.spaces)) {
          setSpaces(nearbyJson.spaces);
        }
      } else if (geoRes && !geoRes.isSupportedCity) {
        setLocationError(
          `Detected ${geoRes.city || 'your location'}, which is not active on ParkBnB yet. Please select an available city.`
        );
      }
    } finally {
      setLocationLoading(false);
    }
  };

  const handleClearLocation = () => {
    setCustomerCoords(null);
    setMaxRadiusKm(null);
    clearLocationError();
    if (sortBy === 'distance_asc') {
      setSortBy('price_asc');
    }
  };

  const handleCitySelectionChange = async (cityIdOrName: string) => {
    if (!cityIdOrName || cityIdOrName === 'all') {
      openModal();
      return;
    }
    const target = activeCities.find(
      (c) => c.id === cityIdOrName || c.name.toLowerCase() === cityIdOrName.toLowerCase()
    );
    if (target) {
      setSpaces([]);
      setIsCityLoading(true);
      setDestination('');
      setCustomerCoords(null);
      setMaxRadiusKm(null);
      setCurrentPage(1);
      await selectCity(target);
      setIsCityLoading(false);
    }
  };

  // Filter and sort verified listings strictly within active city boundary
  const filteredSpaces: ParkingSpaceWithDistance[] = useMemo(() => {
    const list: ParkingSpaceWithDistance[] = spaces.map((space) => {
      if (!customerCoords) {
        return space;
      }
      const lat = space.property?.latitude ?? 0;
      const lng = space.property?.longitude ?? 0;
      const d = calculateDistanceKm(customerCoords.lat, customerCoords.lng, lat, lng);
      const info = formatDistanceInfo(d);
      return {
        ...space,
        distanceKm: d,
        distanceText: info.distanceText,
        walkingTimeMinutes: info.walkingTimeMinutes,
        drivingTimeMinutes: info.drivingTimeMinutes,
      };
    });

    return list
      .filter((space) => {
        // Strict City Isolation (no substring matching, no cross-city leakage)
        if (activeCityConfig) {
          const pCityName = (space.property?.city || '').trim().toLowerCase();
          const pCityId = space.property?.city_id;
          const matchesId = pCityId ? pCityId === activeCityConfig.id : false;
          const matchesName = pCityName === activeCityConfig.name.trim().toLowerCase();
          if (!matchesId && !matchesName) {
            return false;
          }
        } else if (cityFilter && cityFilter !== 'all') {
          const pCityName = (space.property?.city || '').trim().toLowerCase();
          if (pCityName !== cityFilter.trim().toLowerCase()) {
            return false;
          }
        }

        // Distance Radius filter
        if (customerCoords && maxRadiusKm !== null && space.distanceKm !== undefined) {
          if (space.distanceKm > maxRadiusKm) return false;
        }

        // Destination match with intelligent acronym / compact / multi-token normalizer
        if (destination.trim()) {
          if (!matchesSpaceSearch(space, destination)) {
            return false;
          }
        }

        // Vehicle type filter
        if (vehicleFilter !== 'all') {
          if (!space.vehicle_types?.includes(vehicleFilter as VehicleType)) return false;
        }

        // Parking type filter
        if (typeFilter !== 'all' && space.parking_type !== typeFilter) {
          return false;
        }

        // EV Filter
        if (evOnly && !space.has_ev_charging) {
          return false;
        }

        // Price filter
        if (space.hourly_rate > maxPrice) {
          return false;
        }

        // Exclude owner-closed or admin-restricted listings from public search discovery
        if (space.availability_status === 'closed' || space.admin_availability_override === 'force_closed') {
          return false;
        }

        // Hide occupied spaces if user toggled "Hide Booked"
        if (hideOccupied && availabilityMap[space.id] === false) {
          return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'distance_asc') {
          return (a.distanceKm ?? 9999) - (b.distanceKm ?? 9999);
        }
        if (sortBy === 'price_asc') return a.hourly_rate - b.hourly_rate;
        return b.hourly_rate - a.hourly_rate;
      });
  }, [
    spaces,
    activeCityConfig,
    cityFilter,
    destination,
    vehicleFilter,
    typeFilter,
    evOnly,
    maxPrice,
    sortBy,
    customerCoords,
    maxRadiusKm,
    hideOccupied,
    availabilityMap,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredSpaces.length / pageSize));
  const paginatedSpaces = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredSpaces.slice(start, start + pageSize);
  }, [filteredSpaces, currentPage]);

  const buildSpaceDetailHref = (spaceId: string) =>
    `/parking/${spaceId}?start_date=${startDate}&start_time=${startTime}&end_date=${endDate}&end_time=${endTime}${
      activeCityConfig
        ? `&city=${encodeURIComponent(activeCityConfig.name)}&cityId=${encodeURIComponent(activeCityConfig.id)}`
        : ''
    }`;

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-background">
      {/* Top Search & Filter Bar */}
      <div className="bg-surface border-b border-border sticky top-16 z-30 px-4 sm:px-6 lg:px-8 py-3 shadow-xs space-y-2.5">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between gap-3">
          {/* Search Input (with Scoped Autocomplete), City Pill, GPS & Mobile Filter Trigger */}
          <div className="flex items-center gap-2 w-full md:w-auto flex-1 max-w-2xl">
            {/* Active City Selector Trigger */}
            <button
              type="button"
              onClick={() => openModal()}
              className="px-3 py-2 text-xs font-bold rounded-control bg-primary-soft text-primary border border-primary/30 hover:bg-primary/20 flex items-center gap-1.5 shrink-0 min-h-[44px] md:min-h-0"
              title="Change city"
            >
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span className="max-w-[110px] truncate">
                {activeCityConfig ? activeCityConfig.name : 'Select City'}
              </span>
              <ChevronDown className="w-3 h-3 shrink-0" />
            </button>

            <div className="relative flex-1" ref={areaInputRef}>
              <Search className="w-4 h-4 text-primary absolute left-3 top-3" />
              <input
                type="text"
                value={destination}
                onFocus={() => setShowAreaSuggestions(true)}
                onChange={(e) => {
                  setDestination(e.target.value);
                  setShowAreaSuggestions(true);
                  setCurrentPage(1);
                }}
                placeholder={
                  activeCityConfig
                    ? `Search locality, landmark or PIN in ${activeCityConfig.name}...`
                    : 'Search locality or landmark...'
                }
                className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-surface-muted border border-border rounded-control focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary text-foreground min-h-[44px] md:min-h-0"
              />
              {destination && (
                <button
                  type="button"
                  onClick={() => {
                    setDestination('');
                    setCurrentPage(1);
                  }}
                  title="Clear area filter to search entire city"
                  className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              )}

              {/* Autocomplete Suggestions strictly inside Active City */}
              {showAreaSuggestions &&
                activeCityConfig &&
                (localitySuggestions.length > 0 || landmarkSuggestions.length > 0) && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-surface border border-border rounded-card shadow-xl z-50 max-h-64 overflow-y-auto divide-y divide-border/50">
                    {localitySuggestions.map((loc) => (
                      <button
                        key={loc.id}
                        type="button"
                        onClick={() => {
                          setDestination(loc.name);
                          setShowAreaSuggestions(false);
                          setCurrentPage(1);
                        }}
                        className="w-full px-3.5 py-2 text-left hover:bg-surface-muted flex items-center justify-between text-xs"
                      >
                        <span className="font-semibold text-foreground flex items-center gap-1.5">
                          <MapPin className="w-3.5 h-3.5 text-primary" />
                          {loc.name}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {activeCityConfig.name}, {activeCityConfig.stateName}
                        </span>
                      </button>
                    ))}
                    {landmarkSuggestions.map((s, idx) => (
                      <button
                        key={`${s.label}-${idx}`}
                        type="button"
                        onClick={() => {
                          setDestination(s.label);
                          setShowAreaSuggestions(false);
                          setCurrentPage(1);
                        }}
                        className="w-full px-3.5 py-2 text-left hover:bg-surface-muted flex items-center justify-between text-xs"
                      >
                        <span className="font-medium text-foreground">{s.label}</span>
                        <span className="text-[10px] text-muted-foreground">
                          {s.area}, {s.city}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
            </div>

            {/* GPS Near Me CTA */}
            <button
              type="button"
              onClick={handleDetectLocation}
              disabled={locationLoading || detectingLocation}
              className={`px-3 py-2 text-xs font-bold rounded-control flex items-center gap-1.5 transition-all shadow-xs shrink-0 min-h-[44px] md:min-h-0 ${
                customerCoords
                  ? 'bg-blue-600 hover:bg-blue-500 text-white shadow-blue-500/20'
                  : 'bg-primary-soft hover:bg-primary/20 text-primary border border-primary/30'
              }`}
              title="Detect your live GPS coordinates to show nearest parking spaces"
            >
              {locationLoading || detectingLocation ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Navigation className={`w-3.5 h-3.5 ${customerCoords ? 'fill-white' : ''}`} />
              )}
              <span className="hidden xs:inline">{customerCoords ? 'GPS Active' : 'Near Me'}</span>
            </button>

            {/* Mobile Filter Sheet Trigger Button */}
            <button
              type="button"
              onClick={() => setIsFilterSheetOpen(true)}
              className="md:hidden px-3 py-2 text-xs font-bold rounded-control flex items-center gap-1.5 transition-all bg-surface-muted border border-border text-foreground hover:bg-border shrink-0 min-h-[44px]"
              aria-label="Open filter settings"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-primary" />
              <span>Filter</span>
              {activeFilterCount > 0 && (
                <span className="w-4 h-4 rounded-full bg-primary text-white text-[10px] flex items-center justify-center font-mono">
                  {activeFilterCount}
                </span>
              )}
            </button>
          </div>

          {/* Desktop Filters Row (Hidden on mobile, mobile uses bottom sheet) */}
          <div className="hidden md:flex flex-wrap items-center gap-2 w-full md:w-auto">
            {/* Active DB Cities Dropdown */}
            <select
              value={activeCityConfig?.id || ''}
              onChange={(e) => handleCitySelectionChange(e.target.value)}
              className="text-xs py-2 px-3 bg-surface-muted border border-border rounded-control focus:outline-none text-foreground font-bold"
            >
              <option value="" disabled>Select City</option>
              {activeCities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.stateName})
                </option>
              ))}
            </select>

            {/* Vehicle Type */}
            <select
              value={vehicleFilter}
              onChange={(e) => setVehicleFilter(e.target.value)}
              className="text-xs py-2 px-3 bg-surface-muted border border-border rounded-control focus:outline-none text-foreground font-medium"
            >
              <option value="all">All Vehicles</option>
              <option value="car_sedan">Sedan</option>
              <option value="car_suv">SUV / MUV</option>
              <option value="car_hatchback">Hatchback</option>
              <option value="two_wheeler">Two-Wheeler</option>
              <option value="ev_four_wheeler">EV Car</option>
            </select>

            {/* Parking Type */}
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="text-xs py-2 px-3 bg-surface-muted border border-border rounded-control focus:outline-none text-foreground font-medium"
            >
              <option value="all">All Structures</option>
              <option value="covered">Covered / Stilt</option>
              <option value="basement">Basement</option>
              <option value="multi_level">Multi-Level</option>
              <option value="open">Open Surface</option>
            </select>

            {/* EV Only Toggle */}
            <button
              onClick={() => setEvOnly(!evOnly)}
              className={`text-xs py-1.5 px-3 rounded-control border flex items-center gap-1.5 font-medium transition-colors ${
                evOnly
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-300 font-bold'
                  : 'bg-surface-muted text-muted-foreground border-border hover:bg-border'
              }`}
            >
              <Zap className={`w-3.5 h-3.5 ${evOnly ? 'text-emerald-600 fill-emerald-600' : ''}`} />
              <span>EV Ready</span>
            </button>

            {/* Price Cap Filter */}
            <div className="flex items-center gap-1.5 bg-surface-muted border border-border rounded-control px-2.5 py-1 text-xs">
              <span className="text-[11px] text-muted-foreground">Max:</span>
              <span className="font-mono font-bold text-foreground">₹{maxPrice}</span>
              <input
                type="range"
                min="30"
                max="250"
                step="10"
                value={maxPrice}
                onChange={(e) => setMaxPrice(Number(e.target.value))}
                className="w-16 accent-primary cursor-pointer"
              />
            </div>

            {/* Sort Selector with "Nearest to Me" */}
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as any)}
              className="text-xs py-2 px-2.5 bg-surface-muted border border-border rounded-control focus:outline-none text-foreground font-semibold"
            >
              {customerCoords && <option value="distance_asc">📍 Nearest First</option>}
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
            </select>
          </div>
        </div>

        {/* Live GPS Active Notification Strip */}
        {customerCoords && (
          <div className="max-w-7xl mx-auto bg-blue-50 border border-blue-200 text-blue-900 text-xs px-3.5 py-2 rounded-control flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 animate-in fade-in duration-200">
            <div className="flex items-center gap-2">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-blue-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-blue-600"></span>
              </span>
              <span className="font-bold">
                Showing parking spaces near your GPS location ({customerCoords.lat.toFixed(3)}°N, {customerCoords.lng.toFixed(3)}°E)
              </span>
            </div>

            <div className="flex items-center gap-2 self-end sm:self-auto">
              <span className="text-[11px] text-blue-700 font-medium">Radius:</span>
              <select
                value={maxRadiusKm !== null ? maxRadiusKm.toString() : 'all'}
                onChange={(e) => setMaxRadiusKm(e.target.value === 'all' ? null : Number(e.target.value))}
                className="text-xs bg-white border border-blue-300 rounded px-2 py-0.5 text-blue-950 font-semibold focus:outline-none"
              >
                <option value="all">Any Distance</option>
                <option value="2">Within 2 km</option>
                <option value="5">Within 5 km</option>
                <option value="10">Within 10 km</option>
                <option value="25">Within 25 km</option>
              </select>

              <button
                type="button"
                onClick={handleClearLocation}
                className="inline-flex items-center gap-1 text-[11px] text-blue-700 hover:text-blue-950 font-bold hover:underline ml-1"
              >
                <X className="w-3 h-3" /> Clear GPS
              </button>
            </div>
          </div>
        )}

        {/* Location Error Notice */}
        {(locationError || globalLocationError) && (
          <div className="max-w-7xl mx-auto bg-amber-50 border border-amber-200 text-amber-900 text-xs px-3.5 py-1.5 rounded-control flex items-center justify-between">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                {locationError || globalLocationError}
                {detectedLocation && !detectedLocation.isSupportedCity && (
                  <button
                    type="button"
                    onClick={() => openModal()}
                    className="ml-2 underline font-bold text-primary"
                  >
                    Choose an active city
                  </button>
                )}
              </span>
            </div>
            <button
              onClick={() => {
                setLocationError(null);
                clearLocationError();
              }}
              className="text-amber-800 hover:text-amber-950 font-bold text-xs"
            >
              ✕
            </button>
          </div>
        )}

        {/* Database-Backed Active City Quick-Pills */}
        <div className="max-w-7xl mx-auto flex items-center gap-1.5 overflow-x-auto pb-1 pt-0.5 no-scrollbar">
          <span className="text-[10px] text-muted-foreground uppercase font-bold tracking-wider shrink-0 mr-1 flex items-center gap-1">
            <Compass className="w-3 h-3 text-primary" /> Cities:
          </span>
          {activeCities.map((c) => {
            const isSelected = activeCityConfig?.id === c.id || cityFilter.toLowerCase() === c.name.toLowerCase();

            return (
              <button
                key={c.id}
                onClick={() => handleCitySelectionChange(c.id)}
                className={`text-[11px] px-2.5 py-0.5 rounded-full shrink-0 border transition-colors flex items-center gap-1 ${
                  isSelected
                    ? 'bg-primary text-white border-primary font-bold'
                    : 'bg-surface text-muted-foreground border-border hover:bg-surface-muted'
                }`}
              >
                <span>{c.name}</span>
                {c.listingCount > 0 && (
                  <span
                    className={`text-[9px] px-1.5 rounded-full ${
                      isSelected ? 'bg-white/20 text-white' : 'bg-surface-muted text-muted-foreground'
                    }`}
                  >
                    {c.listingCount}
                  </span>
                )}
              </button>
            );
          })}

          {/* Real-time Live Sync Indicator & Trigger */}
          <button
            type="button"
            onClick={() => refreshLiveSpaces(true)}
            disabled={isLiveSyncing}
            title="Auto-synced with live database. Click to check for newly approved spaces instantly."
            className="ml-auto text-[11px] px-2.5 py-0.5 rounded-full shrink-0 border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition-colors flex items-center gap-1.5 font-semibold"
          >
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
            </span>
            <span>Live</span>
            <RefreshCw className={`w-3 h-3 text-emerald-700 ${isLiveSyncing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {/* Real-Time Parking Time Range & Availability Controls */}
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-border/60 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-bold text-foreground flex items-center gap-1.5 uppercase tracking-wide">
              <Clock className="w-3.5 h-3.5 text-primary" /> Booking Hours:
            </span>

            {/* Arrival */}
            <div className="flex items-center gap-1 bg-surface-muted border border-border rounded-control px-2 py-1">
              <span className="text-[10px] text-muted-foreground uppercase font-semibold">Arrival:</span>
              <input
                type="date"
                value={startDate}
                min={todayStr}
                onChange={(e) => {
                  const nextStart = e.target.value;
                  setStartDate(nextStart);
                  if (nextStart && (!endDate || nextStart > endDate)) {
                    setEndDate(nextStart);
                  }
                }}
                className="bg-transparent text-xs text-foreground focus:outline-none cursor-pointer"
              />
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="bg-transparent text-xs text-foreground focus:outline-none cursor-pointer"
              />
            </div>

            {/* Departure */}
            <div className="flex items-center gap-1 bg-surface-muted border border-border rounded-control px-2 py-1">
              <span className="text-[10px] text-muted-foreground uppercase font-semibold">Exit:</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="bg-transparent text-xs text-foreground focus:outline-none cursor-pointer"
              />
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="bg-transparent text-xs text-foreground focus:outline-none cursor-pointer"
              />
            </div>

            {/* Checking loader */}
            {checkingAvailability && (
              <span className="text-[11px] text-muted-foreground flex items-center gap-1">
                <Loader2 className="w-3 h-3 animate-spin text-primary" /> Checking slot availability...
              </span>
            )}
          </div>

          {/* Hide Occupied spots toggle */}
          {occupiedCount > 0 && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setHideOccupied(!hideOccupied)}
                className={`px-2.5 py-1 rounded-control text-xs font-semibold border flex items-center gap-1.5 transition-colors ${
                  hideOccupied
                    ? 'bg-red-50 text-red-700 border-red-300 font-bold'
                    : 'bg-surface-muted text-foreground border-border hover:bg-border'
                }`}
              >
                <span>{hideOccupied ? '✓ Hiding Occupied Spots' : `Filter Out Booked (${occupiedCount})`}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Main Split Layout: Results List + Interactive Pan-India Map Preview */}
      <div className="flex-1 max-w-7xl mx-auto w-full grid grid-cols-1 lg:grid-cols-12 gap-0 overflow-hidden relative">
        {/* Left: Listings Column (7 cols on desktop, full on mobile when List view selected) */}
        <div
          className={`lg:col-span-7 p-3 sm:p-6 overflow-y-auto space-y-4 pb-28 md:pb-6 ${
            mobileTab === 'map' ? 'hidden lg:block' : 'block'
          }`}
        >
          {isNonCustomerSignedIn && (
            <div className="p-3.5 rounded-card bg-amber-50 border-2 border-amber-300 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 shadow-xs">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong className="block font-extrabold">
                    {viewerRole === 'provider'
                      ? 'Signed in as Parking Owner (Host) — Read-Only View'
                      : 'Staff / Admin Account — Read-Only View'}
                  </strong>
                  <span className="text-[11px] text-amber-900">
                    {viewerRole === 'provider'
                      ? 'Parking Owners cannot book parking spaces. Sign in with a Driver / Customer account to book.'
                      : 'Staff / Admin accounts cannot book parking from the Driver panel.'}
                  </span>
                </div>
              </div>
              <Link
                href={getPortalHomePath(viewerRole)}
                className="px-3 py-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shrink-0 text-center"
              >
                Open {viewerRole === 'provider' ? 'Host Portal' : 'Admin Console'} &rarr;
              </Link>
            </div>
          )}

          <div className="flex items-center justify-between text-xs text-muted-foreground pb-1">
            <span className="flex items-center gap-1.5">
              <Shield className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>
                Showing <strong className="text-foreground">{filteredSpaces.length}</strong> spots{' '}
                {customerCoords
                  ? `near you${activeCityConfig ? ` in ${activeCityConfig.name}` : ''}`
                  : activeCityConfig
                    ? `in ${activeCityConfig.name}, ${activeCityConfig.stateName}`
                    : cityFilter
                      ? `in ${cityFilter}`
                      : 'in selected city'}
              </span>
            </span>
            <div className="flex items-center gap-3">
              {destination && (
                <button
                  onClick={() => {
                    setDestination('');
                    setCurrentPage(1);
                  }}
                  className="text-primary hover:underline font-semibold"
                >
                  Clear area &quot;{destination}&quot;
                </button>
              )}
              {(vehicleFilter !== 'all' || typeFilter !== 'all' || evOnly || customerCoords || maxPrice < 200) && (
                <button
                  onClick={() => {
                    setVehicleFilter('all');
                    setTypeFilter('all');
                    setEvOnly(false);
                    setMaxPrice(200);
                    setCustomerCoords(null);
                    setMaxRadiusKm(null);
                    setSortBy('price_asc');
                    setCurrentPage(1);
                  }}
                  className="text-muted-foreground hover:text-foreground underline font-medium"
                >
                  Reset filters
                </button>
              )}
            </div>
          </div>

          {isCityLoading ? (
            <div className="bg-surface rounded-card p-12 border border-border text-center space-y-3">
              <Loader2 className="w-8 h-8 animate-spin text-primary mx-auto" />
              <div className="text-sm font-bold text-foreground">
                Loading parking spaces in {activeCityConfig?.name || cityFilter}...
              </div>
              <p className="text-xs text-muted-foreground">
                Fetching verified live inventory from database.
              </p>
            </div>
          ) : filteredSpaces.length === 0 ? (
            <div className="bg-surface rounded-card p-10 border border-border text-center space-y-3">
              <div className="p-3 bg-surface-muted text-muted-foreground rounded-full w-fit mx-auto">
                <Car className="w-8 h-8 stroke-1" />
              </div>
              <h3 className="text-base font-bold text-foreground">
                {destination
                  ? `No spaces found in "${destination}" (${activeCityConfig?.name || cityFilter})`
                  : 'No parking spaces available in this city yet.'}
              </h3>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                {customerCoords
                  ? 'No spots found within your selected GPS distance radius in this city. Try expanding the radius.'
                  : destination
                    ? `Try clearing the area filter to see all verified spots across ${activeCityConfig?.name || 'this city'}, or switch to another active city.`
                    : `No listings are currently published in ${activeCityConfig?.name || 'this city'}. ParkBnB never mixes listings from other cities.`}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {destination && (
                  <button
                    onClick={() => {
                      setDestination('');
                      setCurrentPage(1);
                    }}
                    className="px-4 py-2.5 bg-primary text-white text-xs font-semibold rounded-control shadow transition-colors min-h-[44px]"
                  >
                    Search Entire {activeCityConfig?.name || 'City'}
                  </button>
                )}
                <button
                  onClick={() => openModal()}
                  className="px-4 py-2.5 bg-surface-muted hover:bg-border border border-border text-foreground text-xs font-semibold rounded-control transition-colors min-h-[44px]"
                >
                  Change City
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 sm:space-y-4">
              {paginatedSpaces.map((space, idx) => {
                const isSelected = selectedSpaceId === space.id;
                const photoSrc =
                  space.photos?.[0]?.storage_path ||
                  'https://images.unsplash.com/photo-1506521781263-d8422e82f27a?auto=format&fit=crop&w=800&q=80';
                return (
                  <div
                    key={space.id}
                    onMouseEnter={() => setSelectedSpaceId(space.id)}
                    className={`card-elevated bg-surface rounded-card border overflow-hidden flex flex-col sm:flex-row ${
                      isSelected ? 'border-primary ring-2 ring-primary/20' : 'border-border'
                    }`}
                  >
                    {/* Thumbnail */}
                    <div className="w-full sm:w-48 h-48 sm:h-auto bg-surface-muted relative shrink-0">
                      <Image
                        src={photoSrc}
                        alt={space.title}
                        fill
                        sizes="(max-width: 640px) 100vw, 192px"
                        priority={idx < 2}
                        loading={idx < 2 ? 'eager' : 'lazy'}
                        unoptimized={photoSrc.startsWith('data:') || photoSrc.startsWith('blob:')}
                        className="object-cover"
                      />
                      <div className="absolute top-2.5 left-2.5 bg-black/85 backdrop-blur-xs text-white px-2.5 py-1 rounded-control text-xs font-bold font-mono shadow-xs">
                        ₹{space.hourly_rate}/hr
                      </div>

                      {/* Distance Pill over image if GPS is active */}
                      {space.distanceKm !== undefined && (
                        <div className="absolute bottom-2.5 left-2.5 bg-blue-600/95 backdrop-blur-xs text-white px-2.5 py-0.5 rounded-control text-[11px] font-bold font-mono shadow flex items-center gap-1">
                          <Navigation className="w-3 h-3 fill-white" />
                          <span>{space.distanceText}</span>
                        </div>
                      )}
                    </div>

                    {/* Details */}
                    <div className="p-4 sm:p-5 flex-1 flex flex-col justify-between space-y-3">
                      <div>
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-primary mb-1">
                          <MapPin className="w-3.5 h-3.5 shrink-0" />
                          <span className="line-clamp-1">
                            {space.property?.area}, {space.property?.city || 'India'}
                          </span>
                          <span className="text-muted-foreground capitalize shrink-0">• {space.parking_type}</span>
                        </div>
                        <h3 className="text-sm sm:text-base font-bold text-foreground hover:text-primary transition-colors">
                          <Link href={buildSpaceDetailHref(space.id)}>{space.title}</Link>
                        </h3>
                        <p className="text-xs text-muted-foreground line-clamp-2 mt-1">
                          {space.description}
                        </p>
                      </div>

                      {/* Badges & Actions */}
                      <div className="pt-3 border-t border-border flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {/* Live Slot Conflict / Availability Badge */}
                          {availabilityMap[space.id] === false ? (
                            <span className="text-[10px] font-bold uppercase bg-red-100 text-red-800 border border-red-300 px-2 py-0.5 rounded-full flex items-center gap-1">
                              <AlertCircle className="w-3 h-3 text-red-600" /> Booked for selected hours
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full flex items-center gap-1 border border-emerald-200">
                              <CheckCircle2 className="w-3 h-3" /> Available
                            </span>
                          )}

                          {/* Distance Badge with walking estimate */}
                          {space.distanceKm !== undefined && (
                            <span className="text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full flex items-center gap-1 font-mono">
                              <Navigation className="w-2.5 h-2.5 text-blue-600" />
                              <span>{space.distanceText}</span>
                              <span className="text-blue-500 font-sans font-normal hidden xs:inline">
                                (~{space.walkingTimeMinutes}m)
                              </span>
                            </span>
                          )}

                          {space.has_ev_charging && (
                            <span className="text-[10px] font-semibold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full flex items-center gap-1">
                              <Zap className="w-3 h-3" /> EV
                            </span>
                          )}
                          <span className="text-[10px] text-muted-foreground font-medium bg-surface-muted px-2 py-0.5 rounded-full font-mono">
                            {space.identifier}
                          </span>
                        </div>

                        <Link
                          href={buildSpaceDetailHref(space.id)}
                          className={`px-4 py-2 text-xs font-bold rounded-control shadow transition-colors flex items-center gap-1 shrink-0 min-h-[44px] ${
                            availabilityMap[space.id] === false
                              ? 'bg-amber-600/90 hover:bg-amber-700 text-white'
                              : 'bg-primary hover:bg-primary-hover text-white'
                          }`}
                        >
                          <span>
                            {isNonCustomerSignedIn
                              ? 'View Details'
                              : availabilityMap[space.id] === false
                                ? 'Occupied (View)'
                                : 'Book'}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Pagination Controls (Preserves City & Filters) */}
              {totalPages > 1 && (
                <div className="pt-4 flex items-center justify-between border-t border-border text-xs">
                  <span className="text-muted-foreground">
                    Page <strong className="text-foreground">{currentPage}</strong> of {totalPages} ({filteredSpaces.length} spots)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                      className="px-3 py-1.5 rounded-control border border-border bg-surface hover:bg-surface-muted font-semibold disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={currentPage >= totalPages}
                      onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                      className="px-3 py-1.5 rounded-control border border-border bg-surface hover:bg-surface-muted font-semibold disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right: Interactive Mobility Map Preview (5 cols on desktop, full screen on mobile when Map selected) */}
        <div
          className={`lg:col-span-5 border-l border-border bg-slate-100 p-2 sm:p-4 relative min-h-[calc(100vh-140px)] lg:min-h-0 ${
            mobileTab === 'list' ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="h-full w-full rounded-card overflow-hidden bg-slate-200 border border-border relative flex flex-col items-center justify-center min-h-[500px]">
            {/* Visual India Map Grid */}
            <div className="absolute inset-0 bg-[radial-gradient(#cbd5e1_1px,transparent_1px)] [background-size:16px_16px] opacity-70"></div>

            {/* Map Header Overlay */}
            <div className="absolute top-3 left-3 right-3 bg-white/95 backdrop-blur px-3 py-2 rounded-control border border-border shadow-xs flex items-center justify-between text-xs z-30">
              <span className="font-semibold text-foreground flex items-center gap-1.5 truncate">
                <MapPin className="w-4 h-4 text-primary shrink-0" />
                <span className="truncate">
                  {customerCoords
                    ? 'Nearest Parkings to Your GPS'
                    : activeCityConfig
                      ? `${activeCityConfig.name} Mobility Hub`
                      : 'Pan-India Parking Grid'}
                </span>
              </span>
              <span className="text-[11px] text-muted-foreground font-mono shrink-0 ml-2">
                {customerCoords
                  ? `${Number(customerCoords.lat || 0).toFixed(2)}°N, ${Number(customerCoords.lng || 0).toFixed(2)}°E`
                  : activeCityConfig &&
                      typeof activeCityConfig.latitude === 'number' &&
                      activeCityConfig.latitude !== 0
                    ? `${activeCityConfig.latitude.toFixed(2)}° N`
                    : `${filteredSpaces.length} Spots`}
              </span>
            </div>

            {/* Customer Location Pin Marker (if GPS is active) */}
            {customerCoords && (
              <div
                style={{ left: '50%', top: '50%' }}
                className="absolute transform -translate-x-1/2 -translate-y-1/2 z-30 pointer-events-none"
              >
                <div className="relative flex items-center justify-center">
                  <span className="w-10 h-10 rounded-full bg-blue-500/25 animate-ping absolute"></span>
                  <div className="px-2.5 py-1 rounded-full bg-blue-600 text-white text-[10px] font-bold shadow-xl flex items-center gap-1 border-2 border-white">
                    <Navigation className="w-3 h-3 fill-white" />
                    <span>You are here</span>
                  </div>
                </div>
              </div>
            )}

            {/* Interactive Pin Markers */}
            <div className="relative w-full h-full flex items-center justify-center">
              {filteredSpaces.map((space, idx) => {
                const isSelected = selectedSpaceId === space.id;
                const leftPos = `${18 + ((idx * 23) % 64)}%`;
                const topPos = `${22 + ((idx * 29) % 56)}%`;

                return (
                  <div
                    key={space.id}
                    onClick={() => setSelectedSpaceId(space.id)}
                    style={{ left: leftPos, top: topPos }}
                    className={`absolute transform -translate-x-1/2 -translate-y-1/2 cursor-pointer transition-all duration-200 group z-20`}
                  >
                    <div
                      className={`px-2.5 py-1.5 rounded-full text-xs font-bold shadow-md flex items-center gap-1 transition-transform min-h-[36px] ${
                        availabilityMap[space.id] === false
                          ? 'bg-red-700 text-white'
                          : isSelected
                            ? 'bg-slate-900 text-white scale-110 ring-2 ring-primary'
                            : 'bg-primary text-white hover:scale-105'
                      }`}
                    >
                      <MapPin className="w-3 h-3 text-accent" />
                      <span>₹{space.hourly_rate}</span>
                      {availabilityMap[space.id] === false && <span className="text-[9px] font-normal opacity-90">(Booked)</span>}
                    </div>

                    {/* Hover/Tap Card */}
                    <div
                      className={`${
                        isSelected ? 'block' : 'hidden group-hover:block'
                      } absolute bottom-full left-1/2 transform -translate-x-1/2 mb-2 w-56 bg-white p-3 rounded-card shadow-xl border border-border text-[11px] z-40`}
                    >
                      <div className="font-bold text-foreground line-clamp-1">{space.title}</div>
                      <div className="text-muted-foreground text-[10px]">
                        {space.property?.area}, {space.property?.city}
                      </div>
                      {availabilityMap[space.id] === false && (
                        <div className="text-red-600 font-bold text-[10px] mt-0.5">
                          ⚠️ Reserved for selected hours
                        </div>
                      )}
                      {space.distanceText && (
                        <div className="text-blue-600 font-bold font-mono text-[10px] mt-0.5">
                          📍 {space.distanceText} away (~{space.walkingTimeMinutes}m walk)
                        </div>
                      )}
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-border">
                        <span className="text-primary font-bold">₹{space.hourly_rate} / hr</span>
                        <Link
                          href={buildSpaceDetailHref(space.id)}
                          className={`px-2.5 py-1 text-white text-[10px] font-bold rounded-control ${
                            availabilityMap[space.id] === false
                              ? 'bg-amber-600 hover:bg-amber-700'
                              : 'bg-primary hover:bg-primary-hover'
                          }`}
                        >
                          {isNonCustomerSignedIn
                            ? 'View Details'
                            : availabilityMap[space.id] === false
                              ? 'Occupied (View)'
                              : 'Book Slot'}
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Map Disclaimer */}
            <div className="absolute bottom-3 left-3 right-3 bg-white/95 backdrop-blur p-2.5 rounded-control border border-border text-[11px] text-muted-foreground text-center z-30">
              Exact residential gate pins and clearance access codes are revealed upon confirmed booking to protect host privacy.
            </div>
          </div>
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* MOBILE FLOATING PILL: LIST VS MAP TOGGLE                      */}
      {/* ------------------------------------------------------------- */}
      <div className="lg:hidden fixed bottom-20 left-1/2 -translate-x-1/2 z-30 shadow-xl pointer-events-auto">
        <div className="flex items-center bg-surface/95 backdrop-blur-md border border-border rounded-full p-1 shadow-md">
          <button
            type="button"
            onClick={() => setMobileTab('list')}
            className={`px-4 py-2 text-xs font-bold rounded-full flex items-center gap-1.5 transition-colors min-h-[38px] ${
              mobileTab === 'list'
                ? 'bg-primary text-white shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Car className="w-3.5 h-3.5" />
            <span>List ({filteredSpaces.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setMobileTab('map')}
            className={`px-4 py-2 text-xs font-bold rounded-full flex items-center gap-1.5 transition-colors min-h-[38px] ${
              mobileTab === 'map'
                ? 'bg-primary text-white shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <MapPin className="w-3.5 h-3.5" />
            <span>Map</span>
          </button>
        </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* MOBILE FILTER BOTTOM SHEET DRAWER                             */}
      {/* ------------------------------------------------------------- */}
      {isFilterSheetOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center md:hidden">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs transition-opacity"
            onClick={() => setIsFilterSheetOpen(false)}
          />

          {/* Bottom Sheet Drawer */}
          <div className="relative w-full max-h-[85vh] bg-surface rounded-t-2xl z-50 flex flex-col border-t border-border shadow-2xl overflow-hidden pb-safe animate-in slide-in-from-bottom duration-200">
            {/* Drag Pill */}
            <div className="w-12 h-1 bg-border rounded-full mx-auto my-2.5 shrink-0" />

            {/* Header */}
            <div className="px-5 py-3 border-b border-border flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-bold text-foreground">Filter & Sort Spaces</h3>
                {activeFilterCount > 0 && (
                  <span className="text-[10px] font-mono font-bold bg-primary-soft text-primary px-1.5 py-0.5 rounded-full">
                    {activeFilterCount} active
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setCityFilter('all');
                    setVehicleFilter('all');
                    setTypeFilter('all');
                    setEvOnly(false);
                    setMaxPrice(200);
                    setSortBy('price_asc');
                  }}
                  className="text-xs text-primary font-semibold hover:underline"
                >
                  Reset All
                </button>
                <button
                  type="button"
                  onClick={() => setIsFilterSheetOpen(false)}
                  className="w-8 h-8 rounded-full bg-surface-muted flex items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Scrollable Filter Options */}
            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              {/* Parking Hours & Slot Conflict Filter */}
              <div className="space-y-2 p-3 bg-surface-muted rounded-control border border-border">
                <label className="block text-xs font-bold text-foreground flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-primary" /> Parking Hours & Availability
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[10px] text-muted-foreground block mb-0.5">Arrival</span>
                    <input
                      type="date"
                      value={startDate}
                      min={todayStr}
                      onChange={(e) => {
                        const nextStart = e.target.value;
                        setStartDate(nextStart);
                        if (nextStart && (!endDate || nextStart > endDate)) {
                          setEndDate(nextStart);
                        }
                      }}
                      className="w-full text-xs p-1.5 bg-surface border border-border rounded"
                    />
                    <input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="w-full text-xs p-1.5 bg-surface border border-border rounded mt-1"
                    />
                  </div>
                  <div>
                    <span className="text-[10px] text-muted-foreground block mb-0.5">Departure</span>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      className="w-full text-xs p-1.5 bg-surface border border-border rounded"
                    />
                    <input
                      type="time"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="w-full text-xs p-1.5 bg-surface border border-border rounded mt-1"
                    />
                  </div>
                </div>

                {occupiedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setHideOccupied(!hideOccupied)}
                    className={`w-full py-2 px-3 text-xs font-semibold rounded border mt-2 flex items-center justify-center gap-1.5 ${
                      hideOccupied
                        ? 'bg-red-50 text-red-700 border-red-300 font-bold'
                        : 'bg-surface text-foreground border-border'
                    }`}
                  >
                    <span>{hideOccupied ? '✓ Hiding Occupied Spots' : `Filter Out Booked (${occupiedCount})`}</span>
                  </button>
                )}
              </div>

              {/* City Selection (Database Active Cities) */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">Active City</label>
                <div className="flex flex-wrap gap-1.5">
                  {activeCities.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => handleCitySelectionChange(c.id)}
                      className={`px-3 py-1.5 rounded-full border font-medium min-h-[36px] ${
                        activeCityConfig?.id === c.id || cityFilter.toLowerCase() === c.name.toLowerCase()
                          ? 'bg-primary text-white border-primary font-bold'
                          : 'bg-surface-muted text-muted-foreground border-border'
                      }`}
                    >
                      {c.name}
                    </button>
                  ))}
                </div>
              </div>

              {/* Vehicle Type */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">Vehicle Category</label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'all', label: 'All Vehicles' },
                    { id: 'car_sedan', label: 'Sedan' },
                    { id: 'car_suv', label: 'SUV / MUV' },
                    { id: 'car_hatchback', label: 'Hatchback' },
                    { id: 'two_wheeler', label: 'Two-Wheeler' },
                    { id: 'ev_four_wheeler', label: 'EV 4-Wheeler' },
                  ].map((v) => (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setVehicleFilter(v.id)}
                      className={`p-2.5 rounded-control border text-left font-medium min-h-[44px] transition-colors ${
                        vehicleFilter === v.id
                          ? 'bg-primary-soft text-primary border-primary font-bold'
                          : 'bg-surface-muted text-foreground border-border'
                      }`}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Parking Structure */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">Structure Type</label>
                <div className="grid grid-cols-2 gap-2">
                  {[
                    { id: 'all', label: 'All Structures' },
                    { id: 'covered', label: 'Covered / Stilt' },
                    { id: 'basement', label: 'Basement' },
                    { id: 'multi_level', label: 'Multi-Level' },
                    { id: 'open', label: 'Open Surface' },
                  ].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setTypeFilter(s.id)}
                      className={`p-2.5 rounded-control border text-left font-medium min-h-[44px] transition-colors ${
                        typeFilter === s.id
                          ? 'bg-primary-soft text-primary border-primary font-bold'
                          : 'bg-surface-muted text-foreground border-border'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* EV Charging & Amenities */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">EV Charging Facility</label>
                <button
                  type="button"
                  onClick={() => setEvOnly(!evOnly)}
                  className={`w-full p-3 rounded-control border flex items-center justify-between min-h-[44px] transition-colors ${
                    evOnly
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300 font-bold'
                      : 'bg-surface-muted text-foreground border-border'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Zap className={`w-4 h-4 ${evOnly ? 'text-emerald-600 fill-emerald-600' : 'text-muted-foreground'}`} />
                    <span>Electric Vehicle (EV) Charger On-Site</span>
                  </div>
                  <div
                    className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                      evOnly ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-border'
                    }`}
                  >
                    {evOnly && <CheckCircle2 className="w-3.5 h-3.5" />}
                  </div>
                </button>
              </div>

              {/* Maximum Hourly Price Slider */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-foreground">Max Hourly Price</label>
                  <span className="font-mono font-bold text-sm text-primary">₹{maxPrice}/hr</span>
                </div>
                <input
                  type="range"
                  min="30"
                  max="250"
                  step="10"
                  value={maxPrice}
                  onChange={(e) => setMaxPrice(Number(e.target.value))}
                  className="w-full accent-primary h-2 cursor-pointer"
                />
                <div className="flex justify-between text-[11px] text-muted-foreground font-mono">
                  <span>₹30/hr</span>
                  <span>₹100/hr</span>
                  <span>₹200/hr</span>
                  <span>₹250/hr</span>
                </div>
              </div>

              {/* Sort Order */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">Sort Results By</label>
                <div className="space-y-1.5">
                  {customerCoords && (
                    <button
                      type="button"
                      onClick={() => setSortBy('distance_asc')}
                      className={`w-full p-2.5 rounded-control border text-left font-medium min-h-[44px] flex items-center justify-between ${
                        sortBy === 'distance_asc'
                          ? 'bg-primary-soft text-primary border-primary font-bold'
                          : 'bg-surface-muted text-foreground border-border'
                      }`}
                    >
                      <span>📍 Nearest to GPS First</span>
                      {sortBy === 'distance_asc' && <CheckCircle2 className="w-4 h-4" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSortBy('price_asc')}
                    className={`w-full p-2.5 rounded-control border text-left font-medium min-h-[44px] flex items-center justify-between ${
                      sortBy === 'price_asc'
                        ? 'bg-primary-soft text-primary border-primary font-bold'
                        : 'bg-surface-muted text-foreground border-border'
                    }`}
                  >
                    <span>Price: Low to High</span>
                    {sortBy === 'price_asc' && <CheckCircle2 className="w-4 h-4" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => setSortBy('price_desc')}
                    className={`w-full p-2.5 rounded-control border text-left font-medium min-h-[44px] flex items-center justify-between ${
                      sortBy === 'price_desc'
                        ? 'bg-primary-soft text-primary border-primary font-bold'
                        : 'bg-surface-muted text-foreground border-border'
                    }`}
                  >
                    <span>Price: High to Low</span>
                    {sortBy === 'price_desc' && <CheckCircle2 className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            </div>

            {/* Bottom Apply Action */}
            <div className="p-4 border-t border-border bg-surface shrink-0">
              <button
                type="button"
                onClick={() => setIsFilterSheetOpen(false)}
                className="w-full py-3 bg-primary hover:bg-primary-hover text-white text-sm font-bold rounded-control shadow transition-colors flex items-center justify-center gap-2 min-h-[48px]"
              >
                <span>Show {filteredSpaces.length} Available Spaces</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
