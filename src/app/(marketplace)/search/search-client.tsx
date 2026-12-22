'use client';

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import dynamic from 'next/dynamic';
import { useSearchParams, useRouter } from 'next/navigation';
import {
  Search,
  MapPin,
  Car,
  Zap,
  Shield,
  ChevronRight,
  ChevronDown,
  SlidersHorizontal,
  Loader2,
  CheckCircle2,
  Navigation,
  X,
  AlertCircle,
  Clock,
  RefreshCw,
  ArrowUpDown,
  Sparkles,
} from 'lucide-react';
import { ParkingSpace, VehicleType, Locality, UserRole } from '@/types/database';
import { getPortalHomePath } from '@/lib/auth/rbac';
import { calculateDistanceKm, formatDistanceInfo } from '@/lib/geo/distance';
import { checkBatchAvailabilityAction } from '@/server/actions/booking-actions';
import { matchesSpaceSearch } from '@/lib/search/search-normalizer';
import { useLocationContext } from '@/components/location/location-provider';
import {
  DEFAULT_PARKING_TIMEZONE,
  getLocalPartsInTimezone,
  localDateTimeToUtcIso,
} from '@/lib/availability/timezone';
import {
  subscribePortalRealtimeEvents,
  usePortalRealtimeSync,
} from '@/lib/realtime/use-portal-sync';
import { INDIAN_CITIES } from '@/lib/constants/cities';

const ParkingLeafletMap = dynamic(
  () => import('@/components/map/parking-leaflet-map').then((m) => m.ParkingLeafletMap),
  {
    ssr: false,
    loading: () => (
      <div className="h-full w-full min-h-[420px] rounded-card bg-surface-muted border border-border flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
        <span>Loading interactive map...</span>
      </div>
    ),
  }
);

interface ParkingSpaceWithDistance extends ParkingSpace {
  distanceKm?: number;
  distanceText?: string;
  walkingTimeMinutes?: number;
  drivingTimeMinutes?: number;
}

const PARKING_TYPE_LABELS: Record<string, string> = {
  covered: 'Covered / Stilt',
  basement: 'Basement',
  multi_level: 'Multi-Level',
  open: 'Open Surface',
};

const VEHICLE_LABELS: Record<string, string> = {
  all: 'All Vehicles',
  car_sedan: 'Sedan',
  car_suv: 'SUV / MUV',
  car_hatchback: 'Hatchback',
  two_wheeler: 'Two-Wheeler',
  ev_four_wheeler: 'EV 4-Wheeler',
};

function formatShortDate(dateStr: string, todayStr: string): string {
  if (!dateStr) return '';
  if (dateStr === todayStr) return 'Today';
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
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
  const areaInputRef = useRef<HTMLFormElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const resultsTopRef = useRef<HTMLDivElement>(null);

  // Popovers & Drawers
  const [isHoursOpen, setIsHoursOpen] = useState(false);
  const [isFilterSheetOpen, setIsFilterSheetOpen] = useState(false);
  const hoursPopoverRef = useRef<HTMLDivElement>(null);

  // Pagination
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 15;

  // Filters & Sorting
  const [vehicleFilter, setVehicleFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [evOnly, setEvOnly] = useState(false);
  const [maxPrice, setMaxPrice] = useState<number>(250);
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

  // Keep local activeCityId & cityFilter aligned with global LocationProvider
  useEffect(() => {
    if (!selectedCity) return;
    const changed =
      (activeCityId && activeCityId !== selectedCity.id) ||
      (!activeCityId && cityFilter && cityFilter.toLowerCase() !== selectedCity.name.toLowerCase());

    setActiveCityId(selectedCity.id);
    setCityFilter(selectedCity.name);

    if (changed) {
      setDestination('');
      setCurrentPage(1);
    }
  }, [selectedCity, activeCityId, cityFilter]);

  // Close popovers on outside click
  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (areaInputRef.current && !areaInputRef.current.contains(e.target as Node)) {
        setShowAreaSuggestions(false);
      }
      if (hoursPopoverRef.current && !hoursPopoverRef.current.contains(e.target as Node)) {
        setIsHoursOpen(false);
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

  useEffect(() => {
    const cityKey = activeCityId || cityFilter;
    if (!cityKey) return;
    if (prevCityRef.current !== cityKey) {
      prevCityRef.current = cityKey;
      fetchCitySpaces(activeCityId, cityFilter, true);
    }
  }, [activeCityId, cityFilter, fetchCitySpaces]);

  // Debounced area autocomplete strictly inside active city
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
    }, 200);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [destination, activeCityId, cityFilter, showAreaSuggestions]);

  // Live space revalidation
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

  // Active Filter Count (excluding city which is always shown in the search bar)
  const activeFilterCount = useMemo(() => {
    let count = 0;
    if (vehicleFilter !== 'all') count++;
    if (typeFilter !== 'all') count++;
    if (evOnly) count++;
    if (maxPrice < 250) count++;
    if (hideOccupied) count++;
    if (sortBy === 'price_desc') count++;
    return count;
  }, [vehicleFilter, typeFilter, evOnly, maxPrice, hideOccupied, sortBy]);

  const activeCityConfig = useMemo(
    () =>
      activeCities.find(
        (c) =>
          c.id === activeCityId ||
          c.name.toLowerCase() === cityFilter.toLowerCase()
      ) || selectedCity,
    [activeCities, activeCityId, cityFilter, selectedCity]
  );

  // Quick duration preset helper
  const applyDurationPreset = (hours: number) => {
    const [hh, mm] = startTime.split(':').map(Number);
    if (Number.isNaN(hh) || Number.isNaN(mm)) return;
    const base = new Date(`${startDate}T${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:00`);
    if (Number.isNaN(base.getTime())) return;
    const next = new Date(base.getTime() + hours * 60 * 60 * 1000);
    const yyyy = next.getFullYear();
    const mon = String(next.getMonth() + 1).padStart(2, '0');
    const dd = String(next.getDate()).padStart(2, '0');
    const endH = String(next.getHours()).padStart(2, '0');
    const endM = String(next.getMinutes()).padStart(2, '0');
    setEndDate(`${yyyy}-${mon}-${dd}`);
    setEndTime(`${endH}:${endM}`);
  };

  // Real Near Me Location Detection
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

  const resetAllFilters = () => {
    setVehicleFilter('all');
    setTypeFilter('all');
    setEvOnly(false);
    setMaxPrice(250);
    setHideOccupied(false);
    setCustomerCoords(null);
    setMaxRadiusKm(null);
    setSortBy('price_asc');
    setCurrentPage(1);
  };

  const handleSearchSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setShowAreaSuggestions(false);
    setCurrentPage(1);
    searchInputRef.current?.blur();
    resultsTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  // Filter and sort verified listings strictly within active city boundary
  const filteredSpaces: ParkingSpaceWithDistance[] = useMemo(() => {
    const list: ParkingSpaceWithDistance[] = spaces.map((space) => {
      if (!customerCoords) return space;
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
        if (activeCityConfig) {
          const pCityName = (space.property?.city || '').trim().toLowerCase();
          const pCityId = space.property?.city_id;
          const matchesId = pCityId ? pCityId === activeCityConfig.id : false;
          const matchesName = pCityName === activeCityConfig.name.trim().toLowerCase();
          if (!matchesId && !matchesName) return false;
        } else if (cityFilter && cityFilter !== 'all') {
          const pCityName = (space.property?.city || '').trim().toLowerCase();
          if (pCityName !== cityFilter.trim().toLowerCase()) return false;
        }

        if (customerCoords && maxRadiusKm !== null && space.distanceKm !== undefined) {
          if (space.distanceKm > maxRadiusKm) return false;
        }

        if (destination.trim()) {
          if (!matchesSpaceSearch(space, destination)) return false;
        }

        if (vehicleFilter !== 'all') {
          if (!space.vehicle_types?.includes(vehicleFilter as VehicleType)) return false;
        }

        if (typeFilter !== 'all' && space.parking_type !== typeFilter) return false;

        if (evOnly && !space.has_ev_charging) return false;

        if (space.hourly_rate > maxPrice) return false;

        if (
          space.availability_status === 'closed' ||
          space.admin_availability_override === 'force_closed'
        ) {
          return false;
        }

        if (hideOccupied && availabilityMap[space.id] === false) return false;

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

  const hoursSummaryLabel = `${formatShortDate(startDate, todayStr)}, ${startTime} – ${
    endDate !== startDate ? `${formatShortDate(endDate, todayStr)} ` : ''
  }${endTime}`;

  return (
    <div className="flex-1 flex flex-col min-h-screen bg-background">
      {/* ============================================================= */}
      {/* SLEEK STICKY SEARCH & QUICK-FILTER HEADER                     */}
      {/* ============================================================= */}
      <div className="bg-surface/95 backdrop-blur-md border-b border-border sticky top-16 z-30 shadow-[0_2px_12px_rgba(15,23,42,0.04)]">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 lg:px-8 py-2.5 sm:py-3 space-y-2">
          {/* Primary Row: Unified Search Bar + Action Buttons (Zero Clipping) */}
          <div className="flex items-center gap-2 w-full min-w-0">
            {/* Unified Search Pill */}
            <form
              onSubmit={handleSearchSubmit}
              ref={areaInputRef}
              className="relative flex-1 min-w-0 flex items-center bg-surface-muted border border-border rounded-xl p-1 gap-1 focus-within:bg-surface focus-within:ring-2 focus-within:ring-primary/20 focus-within:border-primary transition-all"
            >
              {/* City Selector */}
              <button
                type="button"
                onClick={() => openModal()}
                className="px-2.5 py-2 text-xs font-bold rounded-lg bg-surface hover:bg-primary-soft text-primary border border-border/80 flex items-center gap-1 shrink-0 transition-colors min-h-[38px]"
                title="Change city"
              >
                <MapPin className="w-3.5 h-3.5 shrink-0" />
                <span className="max-w-[76px] sm:max-w-[120px] truncate">
                  {activeCityConfig ? activeCityConfig.name : 'City'}
                </span>
                <ChevronDown className="w-3 h-3 shrink-0 opacity-70" />
              </button>

              {/* Search Input */}
              <div className="relative flex-1 min-w-0 flex items-center">
                <input
                  ref={searchInputRef}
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
                      ? `Area, landmark or PIN in ${activeCityConfig.name}...`
                      : 'Search area or landmark...'
                  }
                  className="w-full min-w-0 bg-transparent pl-2 pr-7 py-1.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                {destination && (
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('');
                      setCurrentPage(1);
                      searchInputRef.current?.focus();
                    }}
                    title="Clear search"
                    className="absolute right-1 p-1 rounded-full text-muted-foreground hover:text-foreground hover:bg-border/50 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Dedicated Search Submit Button */}
              <button
                type="submit"
                aria-label="Search parking"
                className="px-3 sm:px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-lg flex items-center gap-1.5 shrink-0 transition-colors shadow-xs min-h-[38px]"
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Search</span>
              </button>

              {/* Scoped Autocomplete Dropdown */}
              {showAreaSuggestions &&
                activeCityConfig &&
                (localitySuggestions.length > 0 || landmarkSuggestions.length > 0) && (
                  <div className="absolute left-0 right-0 top-full mt-1.5 bg-surface border border-border rounded-xl shadow-xl z-50 max-h-64 overflow-y-auto divide-y divide-border/50">
                    {localitySuggestions.map((loc) => (
                      <button
                        key={loc.id}
                        type="button"
                        onClick={() => {
                          setDestination(loc.name);
                          setShowAreaSuggestions(false);
                          setCurrentPage(1);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-surface-muted flex items-center justify-between text-xs transition-colors"
                      >
                        <span className="font-semibold text-foreground flex items-center gap-2">
                          <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
                          <span>{loc.name}</span>
                        </span>
                        <span className="text-[11px] text-muted-foreground shrink-0 ml-2">
                          {activeCityConfig.name}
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
                        className="w-full px-3.5 py-2.5 text-left hover:bg-surface-muted flex items-center justify-between text-xs transition-colors"
                      >
                        <span className="font-medium text-foreground truncate">{s.label}</span>
                        <span className="text-[11px] text-muted-foreground shrink-0 ml-2">
                          {s.area}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
            </form>

            {/* Near Me GPS Button */}
            <button
              type="button"
              onClick={handleDetectLocation}
              disabled={locationLoading || detectingLocation}
              title="Find nearest parking using GPS"
              aria-label="Find parking near me"
              className={`px-2.5 sm:px-3.5 py-2 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all shrink-0 min-h-[44px] border ${
                customerCoords
                  ? 'bg-blue-600 hover:bg-blue-700 text-white border-blue-600 shadow-xs'
                  : 'bg-surface hover:bg-primary-soft text-primary border-border hover:border-primary/40'
              }`}
            >
              {locationLoading || detectingLocation ? (
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              ) : (
                <Navigation className={`w-4 h-4 shrink-0 ${customerCoords ? 'fill-white' : ''}`} />
              )}
              <span className="hidden md:inline whitespace-nowrap">
                {customerCoords ? 'GPS Active' : 'Near Me'}
              </span>
            </button>

            {/* Unified Filters Button (Mobile & Desktop — never clipped) */}
            <button
              type="button"
              onClick={() => setIsFilterSheetOpen(true)}
              aria-label="Open all filters"
              className={`px-2.5 sm:px-3.5 py-2 text-xs font-bold rounded-xl flex items-center gap-1.5 transition-all shrink-0 min-h-[44px] border ${
                activeFilterCount > 0
                  ? 'bg-primary-soft text-primary border-primary/40'
                  : 'bg-surface hover:bg-surface-muted text-foreground border-border'
              }`}
            >
              <SlidersHorizontal className="w-4 h-4 text-primary shrink-0" />
              <span className="hidden sm:inline whitespace-nowrap">Filters</span>
              {activeFilterCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-white text-[10px] flex items-center justify-center font-mono font-bold">
                  {activeFilterCount}
                </span>
              )}
            </button>
          </div>

          {/* Secondary Row: Fast 1-Tap Quick Chips + Hours Popover + Live Status */}
          <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto scrollbar-none pb-0.5">
            {/* Booking Hours Popover Trigger */}
            <div className="relative shrink-0" ref={hoursPopoverRef}>
              <button
                type="button"
                onClick={() => setIsHoursOpen((o) => !o)}
                className={`px-2.5 py-1.5 rounded-full text-xs font-semibold border flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                  isHoursOpen
                    ? 'bg-primary text-white border-primary'
                    : 'bg-surface-muted hover:bg-border/60 text-foreground border-border'
                }`}
              >
                <Clock className={`w-3.5 h-3.5 ${isHoursOpen ? 'text-white' : 'text-primary'}`} />
                <span>{hoursSummaryLabel}</span>
                {checkingAvailability ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <ChevronDown className="w-3 h-3 opacity-70" />
                )}
              </button>

              {/* Hours Dropdown Popover */}
              {isHoursOpen && (
                <div className="fixed sm:absolute left-3 right-3 sm:left-0 sm:right-auto top-36 sm:top-full sm:mt-2 w-auto sm:w-80 bg-surface border border-border rounded-2xl shadow-2xl p-4 z-50 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-primary" /> Select Parking Hours
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsHoursOpen(false)}
                      className="text-muted-foreground hover:text-foreground p-1"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* 1-Tap Duration Presets */}
                  <div className="grid grid-cols-4 gap-1.5">
                    {[
                      { label: '2 hrs', hrs: 2 },
                      { label: '4 hrs', hrs: 4 },
                      { label: '8 hrs', hrs: 8 },
                      { label: '24 hrs', hrs: 24 },
                    ].map((preset) => (
                      <button
                        key={preset.hrs}
                        type="button"
                        onClick={() => applyDurationPreset(preset.hrs)}
                        className="py-1.5 text-[11px] font-bold rounded-lg bg-surface-muted hover:bg-primary-soft hover:text-primary border border-border transition-colors"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="space-y-1">
                      <span className="text-[10px] font-bold uppercase text-muted-foreground">
                        Arrival
                      </span>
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
                        className="w-full p-1.5 text-xs bg-surface-muted border border-border rounded-lg text-foreground"
                      />
                      <input
                        type="time"
                        value={startTime}
                        onChange={(e) => setStartTime(e.target.value)}
                        className="w-full p-1.5 text-xs bg-surface-muted border border-border rounded-lg text-foreground"
                      />
                    </div>
                    <div className="space-y-1">
                      <span className="text-[10px] font-bold uppercase text-muted-foreground">
                        Exit
                      </span>
                      <input
                        type="date"
                        value={endDate}
                        min={startDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className="w-full p-1.5 text-xs bg-surface-muted border border-border rounded-lg text-foreground"
                      />
                      <input
                        type="time"
                        value={endTime}
                        onChange={(e) => setEndTime(e.target.value)}
                        className="w-full p-1.5 text-xs bg-surface-muted border border-border rounded-lg text-foreground"
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setIsHoursOpen(false)}
                    className="w-full py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-lg transition-colors"
                  >
                    Apply Hours
                  </button>
                </div>
              )}
            </div>

            {/* Available Only Chip */}
            <button
              type="button"
              onClick={() => {
                setHideOccupied((v) => !v);
                setCurrentPage(1);
              }}
              className={`px-2.5 py-1.5 rounded-full text-xs font-semibold border flex items-center gap-1 shrink-0 transition-colors whitespace-nowrap ${
                hideOccupied
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-surface hover:bg-surface-muted text-foreground border-border'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Available Only</span>
              {occupiedCount > 0 && !hideOccupied && (
                <span className="text-[10px] text-muted-foreground">(-{occupiedCount})</span>
              )}
            </button>

            {/* EV Ready Chip */}
            <button
              type="button"
              onClick={() => {
                setEvOnly((v) => !v);
                setCurrentPage(1);
              }}
              className={`px-2.5 py-1.5 rounded-full text-xs font-semibold border flex items-center gap-1 shrink-0 transition-colors whitespace-nowrap ${
                evOnly
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-surface hover:bg-surface-muted text-foreground border-border'
              }`}
            >
              <Zap className={`w-3.5 h-3.5 ${evOnly ? 'fill-white' : 'text-emerald-600'}`} />
              <span>EV Ready</span>
            </button>

            {/* Covered Parking Chip */}
            <button
              type="button"
              onClick={() => {
                setTypeFilter((t) => (t === 'covered' ? 'all' : 'covered'));
                setCurrentPage(1);
              }}
              className={`px-2.5 py-1.5 rounded-full text-xs font-semibold border flex items-center gap-1 shrink-0 transition-colors whitespace-nowrap ${
                typeFilter === 'covered'
                  ? 'bg-primary text-white border-primary'
                  : 'bg-surface hover:bg-surface-muted text-foreground border-border'
              }`}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>Covered</span>
            </button>

            {/* Budget Under ₹60 Chip */}
            <button
              type="button"
              onClick={() => {
                setMaxPrice((p) => (p === 60 ? 250 : 60));
                setCurrentPage(1);
              }}
              className={`px-2.5 py-1.5 rounded-full text-xs font-semibold border shrink-0 transition-colors whitespace-nowrap ${
                maxPrice === 60
                  ? 'bg-primary text-white border-primary'
                  : 'bg-surface hover:bg-surface-muted text-foreground border-border'
              }`}
            >
              Under ₹60/hr
            </button>

            {/* Quick Sort Toggle */}
            <button
              type="button"
              onClick={() => {
                setSortBy((prev) => {
                  if (prev === 'price_asc') return 'price_desc';
                  if (prev === 'price_desc' && customerCoords) return 'distance_asc';
                  return 'price_asc';
                });
              }}
              className="px-2.5 py-1.5 rounded-full text-xs font-semibold border bg-surface hover:bg-surface-muted text-foreground border-border flex items-center gap-1 shrink-0 transition-colors whitespace-nowrap"
              title="Toggle sort order"
            >
              <ArrowUpDown className="w-3 h-3 text-primary" />
              <span>
                {sortBy === 'distance_asc'
                  ? 'Nearest'
                  : sortBy === 'price_asc'
                    ? 'Price: Low'
                    : 'Price: High'}
              </span>
            </button>

            {/* Live Sync Indicator */}
            <button
              type="button"
              onClick={() => refreshLiveSpaces(true)}
              disabled={isLiveSyncing}
              title="Synced with live database. Click to refresh."
              className="ml-auto px-2.5 py-1.5 rounded-full shrink-0 border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 transition-colors flex items-center gap-1.5 text-[11px] font-bold whitespace-nowrap"
            >
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
              </span>
              <span>Live</span>
              <RefreshCw className={`w-3 h-3 ${isLiveSyncing ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {/* Active GPS Banner (compact) */}
          {customerCoords && (
            <div className="bg-blue-50 border border-blue-200 text-blue-900 text-xs px-3 py-1.5 rounded-xl flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                <Navigation className="w-3.5 h-3.5 text-blue-600 fill-blue-600 shrink-0" />
                <span>Sorted by distance from your GPS</span>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={maxRadiusKm !== null ? maxRadiusKm.toString() : 'all'}
                  onChange={(e) =>
                    setMaxRadiusKm(e.target.value === 'all' ? null : Number(e.target.value))
                  }
                  className="text-xs bg-white border border-blue-300 rounded-lg px-2 py-0.5 text-blue-950 font-semibold focus:outline-none"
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
                  className="inline-flex items-center gap-1 text-blue-700 hover:text-blue-950 font-bold hover:underline"
                >
                  <X className="w-3 h-3" /> Clear
                </button>
              </div>
            </div>
          )}

          {/* Location Error Banner */}
          {(locationError || globalLocationError) && (
            <div className="bg-amber-50 border border-amber-200 text-amber-900 text-xs px-3 py-1.5 rounded-xl flex items-center justify-between gap-2">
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
                type="button"
                onClick={() => {
                  setLocationError(null);
                  clearLocationError();
                }}
                className="text-amber-800 hover:text-amber-950 font-bold p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* ============================================================= */}
      {/* MAIN SPLIT VIEW: RESULTS LIST (LEFT) + STICKY MAP (RIGHT)     */}
      {/* ============================================================= */}
      <div
        ref={resultsTopRef}
        className="flex-1 max-w-7xl mx-auto w-full grid grid-cols-1 lg:grid-cols-12 gap-0 relative"
      >
        {/* Left: Results Column */}
        <div
          className={`lg:col-span-7 px-3 sm:px-6 py-4 space-y-3.5 pb-28 lg:pb-8 ${
            mobileTab === 'map' ? 'hidden lg:block' : 'block'
          }`}
        >
          {isNonCustomerSignedIn && (
            <div className="p-3.5 rounded-card bg-amber-50 border border-amber-300 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong className="block font-bold">
                    {viewerRole === 'provider'
                      ? 'Signed in as Parking Owner (Host) — Read-Only View'
                      : 'Staff / Admin Account — Read-Only View'}
                  </strong>
                  <span className="text-[11px] text-amber-900">
                    {viewerRole === 'provider'
                      ? 'Parking Owners cannot book parking spaces. Sign in with a Driver account to book.'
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

          {/* Results Summary Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-1.5 text-muted-foreground">
              <Shield className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
              <span>
                <strong className="text-foreground font-bold">{filteredSpaces.length}</strong>{' '}
                verified {filteredSpaces.length === 1 ? 'spot' : 'spots'}{' '}
                {activeCityConfig ? `in ${activeCityConfig.name}` : cityFilter ? `in ${cityFilter}` : ''}
              </span>
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              {destination && (
                <button
                  type="button"
                  onClick={() => {
                    setDestination('');
                    setCurrentPage(1);
                  }}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary-soft text-primary font-semibold hover:bg-primary/20 transition-colors"
                >
                  <span>&quot;{destination}&quot;</span>
                  <X className="w-3 h-3" />
                </button>
              )}
              {(activeFilterCount > 0 || customerCoords) && (
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-muted-foreground hover:text-foreground underline font-medium"
                >
                  Reset filters
                </button>
              )}
            </div>
          </div>

          {/* Listing Cards */}
          {isCityLoading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((n) => (
                <div
                  key={n}
                  className="h-40 rounded-card bg-surface border border-border animate-pulse"
                />
              ))}
            </div>
          ) : filteredSpaces.length === 0 ? (
            <div className="bg-surface rounded-card p-8 sm:p-10 border border-border text-center space-y-3">
              <div className="p-3 bg-surface-muted text-muted-foreground rounded-full w-fit mx-auto">
                <Car className="w-8 h-8 stroke-1" />
              </div>
              <h3 className="text-base font-bold text-foreground">
                {destination
                  ? `No spots found for "${destination}" in ${activeCityConfig?.name || cityFilter}`
                  : 'No matching parking spots found'}
              </h3>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                {customerCoords
                  ? 'Try expanding your GPS distance radius or clearing active filters.'
                  : destination
                    ? `Try clearing the area search to browse all verified spots in ${activeCityConfig?.name || 'this city'}.`
                    : 'Try adjusting your filters or switching to another active city.'}
              </p>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {destination && (
                  <button
                    type="button"
                    onClick={() => {
                      setDestination('');
                      setCurrentPage(1);
                    }}
                    className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control transition-colors min-h-[40px]"
                  >
                    Search Entire {activeCityConfig?.name || 'City'}
                  </button>
                )}
                {activeFilterCount > 0 && (
                  <button
                    type="button"
                    onClick={resetAllFilters}
                    className="px-4 py-2 bg-surface-muted hover:bg-border border border-border text-foreground text-xs font-semibold rounded-control transition-colors min-h-[40px]"
                  >
                    Reset Filters
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openModal()}
                  className="px-4 py-2 bg-surface-muted hover:bg-border border border-border text-foreground text-xs font-semibold rounded-control transition-colors min-h-[40px]"
                >
                  Change City
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {paginatedSpaces.map((space, idx) => {
                const isSelected = selectedSpaceId === space.id;
                const isOccupied = availabilityMap[space.id] === false;
                const photoSrc =
                  space.photos?.[0]?.storage_path ||
                  'https://images.unsplash.com/photo-1506521781263-d8422e82f27a?auto=format&fit=crop&w=800&q=80';

                return (
                  <div
                    key={space.id}
                    onMouseEnter={() => setSelectedSpaceId(space.id)}
                    className={`group bg-surface rounded-card border overflow-hidden flex flex-col sm:flex-row transition-all duration-200 hover:shadow-md ${
                      isSelected
                        ? 'border-primary ring-2 ring-primary/20 shadow-sm'
                        : 'border-border'
                    }`}
                  >
                    {/* Thumbnail */}
                    <Link
                      href={buildSpaceDetailHref(space.id)}
                      className="w-full sm:w-44 md:w-48 h-44 sm:h-auto bg-surface-muted relative shrink-0 overflow-hidden block"
                    >
                      <Image
                        src={photoSrc}
                        alt={space.title}
                        fill
                        sizes="(max-width: 640px) 100vw, 192px"
                        priority={idx < 2}
                        loading={idx < 2 ? 'eager' : 'lazy'}
                        unoptimized={photoSrc.startsWith('data:') || photoSrc.startsWith('blob:')}
                        className="object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                      <div className="absolute top-2.5 left-2.5 bg-slate-950/85 backdrop-blur-xs text-white px-2.5 py-1 rounded-lg text-xs font-bold font-mono shadow-xs">
                        ₹{space.hourly_rate}/hr
                      </div>

                      {space.distanceKm !== undefined && (
                        <div className="absolute bottom-2.5 left-2.5 bg-blue-600/95 backdrop-blur-xs text-white px-2 py-0.5 rounded-lg text-[11px] font-bold font-mono shadow flex items-center gap-1">
                          <Navigation className="w-3 h-3 fill-white" />
                          <span>{space.distanceText}</span>
                        </div>
                      )}
                    </Link>

                    {/* Card Body */}
                    <div className="p-3.5 sm:p-4 flex-1 flex flex-col justify-between gap-3 min-w-0">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1 text-xs font-semibold text-primary min-w-0">
                            <MapPin className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">
                              {space.property?.area || space.property?.city || 'India'}
                            </span>
                          </div>
                          <span className="text-[11px] font-medium text-muted-foreground shrink-0 capitalize">
                            {PARKING_TYPE_LABELS[space.parking_type] || space.parking_type}
                          </span>
                        </div>

                        <h3 className="text-sm sm:text-base font-bold text-foreground group-hover:text-primary transition-colors line-clamp-1">
                          <Link href={buildSpaceDetailHref(space.id)}>{space.title}</Link>
                        </h3>

                        {space.description && (
                          <p className="text-xs text-muted-foreground line-clamp-2">
                            {space.description}
                          </p>
                        )}
                      </div>

                      {/* Badges & CTA */}
                      <div className="pt-2.5 border-t border-border/70 flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {isOccupied ? (
                            <span className="text-[10px] font-bold bg-red-50 text-red-700 border border-red-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                              <AlertCircle className="w-3 h-3" /> Booked
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" /> Available
                            </span>
                          )}

                          {space.distanceKm !== undefined && (
                            <span className="text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-200 px-2 py-0.5 rounded-full font-mono">
                              ~{space.walkingTimeMinutes}m walk
                            </span>
                          )}

                          {space.has_ev_charging && (
                            <span className="text-[10px] font-semibold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full flex items-center gap-0.5">
                              <Zap className="w-3 h-3" /> EV
                            </span>
                          )}

                          <span className="text-[10px] text-muted-foreground bg-surface-muted px-2 py-0.5 rounded-full font-mono">
                            {space.identifier}
                          </span>
                        </div>

                        <Link
                          href={buildSpaceDetailHref(space.id)}
                          className={`px-3.5 py-2 text-xs font-bold rounded-control transition-colors flex items-center gap-1 shrink-0 min-h-[38px] ${
                            isOccupied
                              ? 'bg-amber-600 hover:bg-amber-700 text-white'
                              : 'bg-primary hover:bg-primary-hover text-white shadow-xs'
                          }`}
                        >
                          <span>
                            {isNonCustomerSignedIn
                              ? 'View Details'
                              : isOccupied
                                ? 'View Hours'
                                : 'Book Now'}
                          </span>
                          <ChevronRight className="w-3.5 h-3.5" />
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Pagination */}
              {totalPages > 1 && (
                <div className="pt-3 flex items-center justify-between border-t border-border text-xs">
                  <span className="text-muted-foreground">
                    Page <strong className="text-foreground">{currentPage}</strong> of {totalPages}{' '}
                    ({filteredSpaces.length} spots)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => {
                        setCurrentPage((p) => Math.max(1, p - 1));
                        resultsTopRef.current?.scrollIntoView({ behavior: 'smooth' });
                      }}
                      className="px-3 py-1.5 rounded-control border border-border bg-surface hover:bg-surface-muted font-semibold disabled:opacity-40"
                    >
                      Previous
                    </button>
                    <button
                      type="button"
                      disabled={currentPage >= totalPages}
                      onClick={() => {
                        setCurrentPage((p) => Math.min(totalPages, p + 1));
                        resultsTopRef.current?.scrollIntoView({ behavior: 'smooth' });
                      }}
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

        {/* Right: Sticky OpenStreetMap (Desktop) / Full View (Mobile Map Tab) */}
        <div
          className={`lg:col-span-5 lg:border-l border-border bg-slate-100 p-2 sm:p-3 lg:sticky lg:top-[168px] lg:h-[calc(100vh-168px)] min-h-[calc(100vh-180px)] ${
            mobileTab === 'list' ? 'hidden lg:block' : 'block'
          }`}
        >
          <ParkingLeafletMap
            spaces={filteredSpaces}
            availabilityMap={availabilityMap}
            selectedSpaceId={selectedSpaceId}
            onSelectSpace={setSelectedSpaceId}
            customerCoords={customerCoords}
            fallbackCenter={(() => {
              if (customerCoords) return customerCoords;
              if (
                activeCityConfig &&
                typeof activeCityConfig.latitude === 'number' &&
                activeCityConfig.latitude !== 0 &&
                typeof activeCityConfig.longitude === 'number' &&
                activeCityConfig.longitude !== 0
              ) {
                return { lat: activeCityConfig.latitude, lng: activeCityConfig.longitude };
              }
              const matchedCity = INDIAN_CITIES.find(
                (c) => c.name.toLowerCase() === (cityFilter || '').trim().toLowerCase()
              );
              return matchedCity
                ? { lat: matchedCity.lat, lng: matchedCity.lng }
                : { lat: 23.0225, lng: 72.5714 };
            })()}
            buildDetailHref={buildSpaceDetailHref}
            isNonCustomerSignedIn={isNonCustomerSignedIn}
            onNavigate={(href) => router.push(href)}
            visible={mobileTab === 'map'}
            headerTitle={
              customerCoords
                ? 'Nearest Parkings to Your GPS'
                : activeCityConfig
                  ? `${activeCityConfig.name} Live Parking Map`
                  : 'Pan-India Live Parking Map'
            }
            headerBadge={
              customerCoords
                ? `${Number(customerCoords.lat || 0).toFixed(2)}°N, ${Number(customerCoords.lng || 0).toFixed(2)}°E`
                : `${filteredSpaces.length} Spot${filteredSpaces.length === 1 ? '' : 's'}`
            }
          />
        </div>
      </div>

      {/* ============================================================= */}
      {/* MOBILE FLOATING LIST / MAP TOGGLE                             */}
      {/* ============================================================= */}
      <div className="lg:hidden fixed bottom-20 left-1/2 -translate-x-1/2 z-30 shadow-xl pointer-events-auto">
        <div className="flex items-center bg-surface/95 backdrop-blur-md border border-border rounded-full p-1 shadow-lg">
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

      {/* ============================================================= */}
      {/* RESPONSIVE ALL-FILTERS MODAL / MOBILE BOTTOM SHEET            */}
      {/* ============================================================= */}
      {isFilterSheetOpen && (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center md:p-4">
          {/* Backdrop */}
          <div
            className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs transition-opacity"
            onClick={() => setIsFilterSheetOpen(false)}
          />

          {/* Sheet / Modal Panel */}
          <div className="relative w-full md:max-w-lg max-h-[88vh] bg-surface rounded-t-2xl md:rounded-2xl z-50 flex flex-col border border-border shadow-2xl overflow-hidden pb-safe md:pb-0">
            <div className="w-12 h-1 bg-border rounded-full mx-auto my-2.5 shrink-0 md:hidden" />

            {/* Header */}
            <div className="px-5 py-3.5 border-b border-border flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-primary" />
                <h3 className="text-sm font-bold text-foreground">Filters & Sorting</h3>
                {activeFilterCount > 0 && (
                  <span className="text-[10px] font-mono font-bold bg-primary-soft text-primary px-2 py-0.5 rounded-full">
                    {activeFilterCount} active
                  </span>
                )}
              </div>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="text-xs text-primary font-semibold hover:underline"
                >
                  Reset All
                </button>
                <button
                  type="button"
                  onClick={() => setIsFilterSheetOpen(false)}
                  aria-label="Close filters"
                  className="w-8 h-8 rounded-full bg-surface-muted flex items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Scrollable Body */}
            <div className="p-5 overflow-y-auto space-y-5 text-xs">
              {/* Active City */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">
                  Active City
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {activeCities.map((c) => {
                    const isSelected =
                      activeCityConfig?.id === c.id ||
                      cityFilter.toLowerCase() === c.name.toLowerCase();
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => handleCitySelectionChange(c.id)}
                        className={`px-3 py-1.5 rounded-full border font-medium min-h-[34px] flex items-center gap-1 transition-colors ${
                          isSelected
                            ? 'bg-primary text-white border-primary font-bold'
                            : 'bg-surface-muted text-muted-foreground border-border hover:text-foreground'
                        }`}
                      >
                        <span>{c.name}</span>
                        {c.listingCount > 0 && (
                          <span
                            className={`text-[10px] px-1.5 rounded-full ${
                              isSelected ? 'bg-white/20 text-white' : 'bg-surface text-muted-foreground'
                            }`}
                          >
                            {c.listingCount}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Vehicle Category */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">
                  Vehicle Category
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {Object.entries(VEHICLE_LABELS).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setVehicleFilter(id);
                        setCurrentPage(1);
                      }}
                      className={`p-2.5 rounded-control border text-left font-medium min-h-[40px] transition-colors ${
                        vehicleFilter === id
                          ? 'bg-primary-soft text-primary border-primary font-bold'
                          : 'bg-surface-muted text-foreground border-border hover:bg-border/40'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Structure Type */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">
                  Structure Type
                </label>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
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
                      onClick={() => {
                        setTypeFilter(s.id);
                        setCurrentPage(1);
                      }}
                      className={`p-2.5 rounded-control border text-left font-medium min-h-[40px] transition-colors ${
                        typeFilter === s.id
                          ? 'bg-primary-soft text-primary border-primary font-bold'
                          : 'bg-surface-muted text-foreground border-border hover:bg-border/40'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* EV & Availability Toggles */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-foreground">
                  Amenities & Availability
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setEvOnly((v) => !v);
                    setCurrentPage(1);
                  }}
                  className={`w-full p-3 rounded-control border flex items-center justify-between min-h-[44px] transition-colors ${
                    evOnly
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300 font-bold'
                      : 'bg-surface-muted text-foreground border-border'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Zap
                      className={`w-4 h-4 ${
                        evOnly ? 'text-emerald-600 fill-emerald-600' : 'text-muted-foreground'
                      }`}
                    />
                    <span>EV Charger On-Site</span>
                  </div>
                  <div
                    className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                      evOnly ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-border'
                    }`}
                  >
                    {evOnly && <CheckCircle2 className="w-3.5 h-3.5" />}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setHideOccupied((v) => !v);
                    setCurrentPage(1);
                  }}
                  className={`w-full p-3 rounded-control border flex items-center justify-between min-h-[44px] transition-colors ${
                    hideOccupied
                      ? 'bg-emerald-50 text-emerald-800 border-emerald-300 font-bold'
                      : 'bg-surface-muted text-foreground border-border'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Sparkles
                      className={`w-4 h-4 ${
                        hideOccupied ? 'text-emerald-600' : 'text-muted-foreground'
                      }`}
                    />
                    <span>
                      Hide Booked Spots for Selected Hours
                      {occupiedCount > 0 ? ` (${occupiedCount} booked)` : ''}
                    </span>
                  </div>
                  <div
                    className={`w-5 h-5 rounded-full border flex items-center justify-center ${
                      hideOccupied ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-border'
                    }`}
                  >
                    {hideOccupied && <CheckCircle2 className="w-3.5 h-3.5" />}
                  </div>
                </button>
              </div>

              {/* Max Price Slider */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-bold text-foreground">
                    Max Hourly Price
                  </label>
                  <span className="font-mono font-bold text-sm text-primary">
                    {maxPrice >= 250 ? 'Any' : `Up to ₹${maxPrice}/hr`}
                  </span>
                </div>
                <input
                  type="range"
                  min="30"
                  max="250"
                  step="10"
                  value={maxPrice}
                  onChange={(e) => {
                    setMaxPrice(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="w-full accent-primary h-2 cursor-pointer"
                />
                <div className="flex justify-between text-[11px] text-muted-foreground font-mono">
                  <span>₹30/hr</span>
                  <span>₹100/hr</span>
                  <span>₹180/hr</span>
                  <span>₹250+</span>
                </div>
              </div>

              {/* Sort Order */}
              <div>
                <label className="block text-xs font-bold text-foreground mb-2">
                  Sort Results By
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {customerCoords && (
                    <button
                      type="button"
                      onClick={() => setSortBy('distance_asc')}
                      className={`p-2.5 rounded-control border text-left font-medium min-h-[42px] flex items-center justify-between ${
                        sortBy === 'distance_asc'
                          ? 'bg-primary-soft text-primary border-primary font-bold'
                          : 'bg-surface-muted text-foreground border-border'
                      }`}
                    >
                      <span>Nearest to GPS</span>
                      {sortBy === 'distance_asc' && <CheckCircle2 className="w-4 h-4" />}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setSortBy('price_asc')}
                    className={`p-2.5 rounded-control border text-left font-medium min-h-[42px] flex items-center justify-between ${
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
                    className={`p-2.5 rounded-control border text-left font-medium min-h-[42px] flex items-center justify-between ${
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

            {/* Footer CTA */}
            <div className="p-4 border-t border-border bg-surface shrink-0">
              <button
                type="button"
                onClick={() => setIsFilterSheetOpen(false)}
                className="w-full py-3 bg-primary hover:bg-primary-hover text-white text-sm font-bold rounded-control shadow transition-colors flex items-center justify-center gap-2 min-h-[46px]"
              >
                <span>Show {filteredSpaces.length} Parking Spaces</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
