'use client';

import { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import {
  Search,
  MapPin,
  Calendar,
  Clock,
  ArrowRight,
  Car,
  Sparkles,
  Navigation,
  ChevronDown,
  Loader2,
  Building2,
  X,
  ShieldCheck,
  Clock3,
  Lock,
  Zap,
} from 'lucide-react';
import { ParkingSpace, Locality } from '@/types/database';
import { useLocationContext } from '@/components/location/location-provider';
import { subscribePortalRealtimeEvents, usePortalRealtimeSync } from '@/lib/realtime/use-portal-sync';

interface HomeDiscoveryClientProps {
  initialSpaces: ParkingSpace[];
  initialCityName?: string | null;
}

export function HomeDiscoveryClient({ initialSpaces, initialCityName }: HomeDiscoveryClientProps) {
  const router = useRouter();
  usePortalRealtimeSync({ role: 'public', autoRefreshRouter: false });
  const initialMatchedRef = useRef(true);
  const {
    activeCities,
    selectedCity,
    openModal,
    selectCity,
    detectNearMe,
    detectingLocation,
  } = useLocationContext();

  const [destination, setDestination] = useState('');
  const [startDate, setStartDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [startTime, setStartTime] = useState('10:00');

  // Scoped spaces strictly for selectedCity
  const [spaces, setSpaces] = useState<ParkingSpace[]>(initialSpaces);
  const [loadingSpaces, setLoadingSpaces] = useState(false);

  // Locality autocomplete
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [localitySuggestions, setLocalitySuggestions] = useState<Locality[]>([]);
  const [landmarkSuggestions, setLandmarkSuggestions] = useState<
    { label: string; area: string; city: string; state: string }[]
  >([]);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  // Close autocomplete on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Fetch city-strict spaces from backend whenever selectedCity changes (and subscribe to live space/booking updates)
  useEffect(() => {
    if (!selectedCity) return;
    let cancelled = false;
    let activeController: AbortController | null = null;

    async function fetchCitySpaces(showSpinner: boolean) {
      if (!selectedCity) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      if (showSpinner) {
        setSpaces([]); // Never show old city results while loading a different city
        setLoadingSpaces(true);
      }
      try {
        const res = await fetch(
          `/api/parking/search?cityId=${encodeURIComponent(selectedCity.id)}&cityName=${encodeURIComponent(selectedCity.name)}`,
          { cache: 'no-store', signal: controller.signal }
        );
        const data = await res.json();
        if (!cancelled && data.success) {
          setSpaces(data.spaces || []);
        }
      } catch {
        if (!cancelled && !controller.signal.aborted && showSpinner) setSpaces([]);
      } finally {
        if (!cancelled && !controller.signal.aborted && showSpinner) setLoadingSpaces(false);
      }
    }

    const alreadyHydratedSameCity =
      initialMatchedRef.current &&
      initialSpaces.length > 0 &&
      Boolean(initialCityName) &&
      selectedCity.name.trim().toLowerCase() === initialCityName!.trim().toLowerCase();

    if (alreadyHydratedSameCity) {
      initialMatchedRef.current = false;
    } else {
      initialMatchedRef.current = false;
      void fetchCitySpaces(true);
    }

    const unsub = subscribePortalRealtimeEvents(() => {
      void fetchCitySpaces(false);
    }, ['space', 'booking']);

    return () => {
      cancelled = true;
      activeController?.abort();
      unsub();
    };
  }, [selectedCity, initialCityName, initialSpaces.length]);

  // Debounced area/locality autocomplete scoped to selectedCity (only when input active or typed)
  useEffect(() => {
    if (!selectedCity || (!showSuggestions && !destination.trim())) {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/locations/search?cityId=${encodeURIComponent(selectedCity.id)}&q=${encodeURIComponent(destination)}`,
          { cache: 'no-store', signal: controller.signal }
        );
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
  }, [destination, selectedCity, showSuggestions]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCity) {
      openModal('Please select your city first to search parking spaces.');
      return;
    }

    const params = new URLSearchParams();
    params.set('city', selectedCity.name);
    params.set('cityId', selectedCity.id);
    if (destination.trim()) params.set('destination', destination.trim());
    if (startDate) params.set('start_date', startDate);
    if (startTime) params.set('start_time', startTime);

    router.push(`/search?${params.toString()}`);
  };

  const handleNearMeClick = async () => {
    const res = await detectNearMe();
    if (res?.isSupportedCity && res.matchedCity) {
      router.push(
        `/search?city=${encodeURIComponent(res.matchedCity.name)}&cityId=${encodeURIComponent(res.matchedCity.id)}&nearMe=1`
      );
    } else if (!res || !res.isSupportedCity) {
      openModal();
    }
  };

  const displayCityName = selectedCity?.name || initialCityName || null;

  return (
    <>
      {/* Classic Architectural Hero Section with City-Scoped Destination Search */}
      <section className="hero-architectural-bg pt-8 pb-14 sm:pt-14 sm:pb-22 px-4 sm:px-6 lg:px-8 border-b border-border overflow-hidden">
        {/* Soft Architectural Fade Bottom Mask */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-background to-transparent"
        />

        <div className="relative max-w-5xl mx-auto text-center space-y-5 sm:space-y-6">
          <div className="animate-fade-up inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white/90 border border-primary/20 shadow-xs text-primary text-xs font-semibold uppercase tracking-wider backdrop-blur-xs">
            <Sparkles className="w-3.5 h-3.5 text-accent" />
            <span>
              {activeCities.length > 0
                ? `Active across ${activeCities.length} Verified Indian Cities`
                : 'Verified Peer-to-Peer Parking Marketplace'}
            </span>
          </div>

          <h1 className="animate-fade-up stagger-1 text-3xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight text-foreground leading-[1.12]">
            Your parking spot, <br className="hidden sm:inline" />
            <span className="text-primary relative inline-block">
              before you arrive.
              <span
                aria-hidden="true"
                className="absolute -bottom-1.5 left-0 right-0 h-1 bg-accent/80 rounded-full"
              />
            </span>
          </h1>

          <p className="animate-fade-up stagger-2 max-w-2xl mx-auto text-sm sm:text-lg text-muted-foreground leading-relaxed">
            Find and reserve verified parking in{' '}
            <strong className="text-foreground">
              {selectedCity ? `${selectedCity.name}, ${selectedCity.stateName}` : 'your city'}
            </strong>
            . Guaranteed bay access, transparent pricing, zero street cruising.
          </p>

          {/* Subtle Classic Trust Bar */}
          <div className="animate-fade-up stagger-2 flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[11px] sm:text-xs font-semibold text-muted-foreground pt-1">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-primary" />
              <span>100% Property & NOC Verified</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Clock3 className="w-3.5 h-3.5 text-accent" />
              <span>10-Min Atomic Hold Lock</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Lock className="w-3.5 h-3.5 text-primary" />
              <span>Zero Personal Phone Sharing</span>
            </span>
          </div>

          {/* Prominent Quick Book vs Schedule Parking Switcher */}
          <div className="animate-fade-up stagger-3 max-w-4xl mx-auto mt-6 sm:mt-8 bg-gradient-to-r from-emerald-950 via-primary to-emerald-900 text-white rounded-card p-4 sm:p-5 shadow-lg border border-emerald-700/40 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-left">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-[10px] font-extrabold uppercase tracking-wider text-amber-300">
                <Zap className="w-3.5 h-3.5" />
                <span>Need Parking Right Now?</span>
              </div>
              <h2 className="text-base sm:text-lg font-extrabold text-white">
                Quick Book — Find &amp; Reserve Nearby Parking in Seconds
              </h2>
              <p className="text-xs text-emerald-100/90">
                Live GPS 1–5 km discovery • Prorated instant pricing • 5-min hold guarantee
              </p>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <Link
                href={
                  selectedCity
                    ? `/quick-book?city=${encodeURIComponent(selectedCity.name)}&cityId=${encodeURIComponent(selectedCity.id)}`
                    : '/quick-book'
                }
                className="px-4 py-2.5 bg-white text-primary hover:bg-emerald-50 text-xs font-extrabold rounded-control shadow-sm transition-colors flex items-center gap-1.5"
              >
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                <span>Quick Book Now</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          {/* Search Module (Schedule Parking) */}
          <div className="animate-fade-up stagger-3 max-w-4xl mx-auto mt-4 bg-white/95 backdrop-blur-md p-4 sm:p-6 rounded-card shadow-[0_18px_45px_-14px_rgba(15,61,52,0.16)] border border-border/90 text-left space-y-3.5 transition-shadow duration-300 hover:shadow-[0_22px_50px_-14px_rgba(15,61,52,0.20)]">
            {/* Active City Bar inside Search Card */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-border/60">
              <div className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground font-medium">Searching in:</span>
                <button
                  type="button"
                  onClick={() => openModal()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-primary-soft text-primary font-bold hover:bg-primary/20 transition-colors"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  <span>
                    {selectedCity
                      ? `${selectedCity.name}, ${selectedCity.stateName}`
                      : 'Choose City'}
                  </span>
                  <ChevronDown className="w-3 h-3" />
                </button>
              </div>

              <button
                type="button"
                onClick={handleNearMeClick}
                disabled={detectingLocation}
                className="text-xs font-bold text-blue-700 hover:text-blue-800 flex items-center gap-1.5"
              >
                {detectingLocation ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Navigation className="w-3.5 h-3.5" />
                )}
                <span>{detectingLocation ? 'Detecting location...' : 'Use Near Me (GPS)'}</span>
              </button>
            </div>

            <form onSubmit={handleSearchSubmit} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {/* Locality / Area / Landmark Autocomplete */}
              <div className="lg:col-span-2 relative" ref={searchBoxRef}>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Area, Locality or Landmark {selectedCity ? `in ${selectedCity.name}` : ''}
                </label>
                <div className="relative">
                  <MapPin className="w-4 h-4 text-primary absolute left-3 top-3.5" />
                  <input
                    type="text"
                    value={destination}
                    onFocus={() => setShowSuggestions(true)}
                    onChange={(e) => {
                      setDestination(e.target.value);
                      setShowSuggestions(true);
                    }}
                    placeholder={
                      selectedCity
                        ? `Search area or landmark in ${selectedCity.name}...`
                        : 'Select city first, then enter locality...'
                    }
                    className="w-full pl-9 pr-8 py-2.5 text-sm bg-surface-muted border border-border rounded-control focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary min-h-[44px]"
                  />
                  {destination && (
                    <button
                      type="button"
                      onClick={() => setDestination('')}
                      className="absolute right-2.5 top-3.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {/* Scoped Autocomplete Dropdown */}
                {showSuggestions && selectedCity && (localitySuggestions.length > 0 || landmarkSuggestions.length > 0) && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-surface border border-border rounded-card shadow-xl z-40 max-h-64 overflow-y-auto divide-y divide-border/50">
                    {localitySuggestions.map((loc) => (
                      <button
                        key={loc.id}
                        type="button"
                        onClick={() => {
                          setDestination(loc.name);
                          setShowSuggestions(false);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-surface-muted flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
                          <span className="font-semibold text-foreground">{loc.name}</span>
                        </div>
                        <span className="text-[10px] text-muted-foreground">
                          {selectedCity.name}, {selectedCity.stateName}
                        </span>
                      </button>
                    ))}
                    {landmarkSuggestions.map((s, idx) => (
                      <button
                        key={`${s.label}-${idx}`}
                        type="button"
                        onClick={() => {
                          setDestination(s.label);
                          setShowSuggestions(false);
                        }}
                        className="w-full px-3.5 py-2.5 text-left hover:bg-surface-muted flex items-center justify-between text-xs"
                      >
                        <div className="flex items-center gap-2">
                          <Search className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                          <span className="font-medium text-foreground">{s.label}</span>
                        </div>
                        <span className="text-[10px] text-muted-foreground">
                          {s.area}, {s.city}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Date */}
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Arrival Date
                </label>
                <div className="relative">
                  <Calendar className="w-4 h-4 text-muted-foreground absolute left-3 top-3.5" />
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full pl-9 pr-3 py-2.5 text-sm bg-surface-muted border border-border rounded-control focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary text-foreground min-h-[44px]"
                  />
                </div>
              </div>

              {/* Time */}
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Arrival Time
                </label>
                <div className="relative">
                  <Clock className="w-4 h-4 text-muted-foreground absolute left-3 top-3.5" />
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full pl-9 pr-3 py-2.5 text-sm bg-surface-muted border border-border rounded-control focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary text-foreground min-h-[44px]"
                  />
                </div>
              </div>

              {/* Submit CTA */}
              <div className="flex items-end">
                <button
                  type="submit"
                  className="w-full min-h-[44px] flex items-center justify-center gap-2 bg-primary hover:bg-primary-hover text-white text-sm font-bold rounded-control shadow-sm hover:shadow transition-all duration-200 active:scale-[0.98]"
                >
                  <Search className="w-4 h-4" />
                  <span>Find Parking</span>
                </button>
              </div>
            </form>

            {/* Database-Backed Active City Quick Chips */}
            <div className="mt-3 pt-3 border-t border-border/60 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">Active Cities:</span>
              {activeCities.slice(0, 8).map((city) => {
                const isSelected = selectedCity?.id === city.id;
                return (
                  <button
                    key={city.id}
                    type="button"
                    onClick={() => {
                      selectCity(city, { updateUrl: false });
                      router.push(
                        `/search?city=${encodeURIComponent(city.name)}&cityId=${encodeURIComponent(city.id)}`
                      );
                    }}
                    className={`px-2.5 py-1.5 rounded-control transition-colors font-medium min-h-[34px] flex items-center gap-1 ${
                      isSelected
                        ? 'bg-primary text-white font-bold'
                        : 'bg-surface-muted hover:bg-primary-soft hover:text-primary'
                    }`}
                  >
                    <span>{city.name}</span>
                  </button>
                );
              })}
              {activeCities.length > 8 && (
                <button
                  type="button"
                  onClick={() => openModal()}
                  className="px-3 py-1.5 rounded-control min-h-[34px] inline-flex items-center gap-1 bg-primary-soft text-primary border border-primary/25 hover:bg-primary hover:text-white hover:border-primary font-semibold transition-colors cursor-pointer"
                >
                  +{activeCities.length - 8} more
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* City-Scoped Verified Inventory Showcase */}
      <section className="py-16 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto w-full">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between mb-8 gap-4">
          <div>
            <div className="text-xs font-semibold text-primary uppercase tracking-wider">
              Live & Verified Spaces
            </div>
            <h2 className="text-2xl sm:text-3xl font-bold text-foreground mt-1">
              {displayCityName ? `Available parking in ${displayCityName}` : 'Select a city to explore parking'}
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              Only verified listings within {displayCityName || 'your chosen city'} are displayed.
            </p>
          </div>
          <Link
            href={
              selectedCity
                ? `/search?city=${encodeURIComponent(selectedCity.name)}&cityId=${encodeURIComponent(selectedCity.id)}`
                : '/search'
            }
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary hover:text-primary-hover transition-colors"
          >
            <span>View all spaces on map</span>
            <ArrowRight className="w-4 h-4" />
          </Link>
        </div>

        {loadingSpaces ? (
          <div className="py-16 flex flex-col items-center justify-center gap-3 text-muted-foreground">
            <Loader2 className="w-8 h-8 animate-spin text-primary" />
            <span className="text-sm font-medium">
              Loading verified parking spaces in {displayCityName}...
            </span>
          </div>
        ) : spaces.length === 0 ? (
          <div className="bg-surface rounded-card border border-border p-10 text-center space-y-3">
            <Building2 className="w-10 h-10 text-muted-foreground mx-auto opacity-60" />
            <h3 className="text-lg font-bold text-foreground">
              {displayCityName
                ? `No parking spaces available in ${displayCityName} yet.`
                : 'No parking spaces available in this city yet.'}
            </h3>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              We strictly separate city inventories so you never see irrelevant spaces from other cities. Switch to another active city or check back soon!
            </p>
            <button
              type="button"
              onClick={() => openModal()}
              className="mt-2 px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control transition-colors"
            >
              Change Operating City
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {spaces.map((space, idx) => (
              <div
                key={space.id}
                className="group card-elevated bg-surface rounded-card border border-border overflow-hidden flex flex-col"
              >
                {/* Image Preview */}
                <div className="relative h-48 bg-surface-muted overflow-hidden">
                  {space.photos && space.photos[0] ? (
                    <Image
                      src={space.photos[0].storage_path}
                      alt={space.title}
                      fill
                      sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
                      priority={idx < 2}
                      loading={idx < 2 ? 'eager' : 'lazy'}
                      unoptimized={
                        space.photos[0].storage_path.startsWith('data:') ||
                        space.photos[0].storage_path.startsWith('blob:')
                      }
                      className="object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                      <Car className="w-12 h-12 stroke-[1.5]" />
                    </div>
                  )}
                  <div className="absolute top-3 left-3 bg-white/95 backdrop-blur px-2.5 py-1 rounded-control text-xs font-bold text-foreground shadow-sm border border-border/40">
                    ₹{space.hourly_rate} / hr
                  </div>
                  {space.has_ev_charging && (
                    <div className="absolute top-3 right-3 bg-emerald-600 text-white px-2 py-0.5 rounded-control text-[11px] font-semibold flex items-center gap-1 shadow-sm">
                      ⚡ EV Charging
                    </div>
                  )}
                </div>

                {/* Content */}
                <div className="p-5 flex-1 flex flex-col justify-between space-y-4">
                  <div>
                    <div className="text-xs font-medium text-primary flex items-center gap-1 mb-1">
                      <MapPin className="w-3.5 h-3.5" />
                      <span>
                        {space.property?.area}, {space.property?.city}
                      </span>
                    </div>
                    <h3 className="text-base font-bold text-foreground group-hover:text-primary transition-colors line-clamp-1">
                      {space.title}
                    </h3>
                    <p className="text-xs text-muted-foreground mt-1 line-clamp-2">
                      {space.description}
                    </p>
                  </div>

                  <div className="pt-3 border-t border-border/80 flex items-center justify-between text-xs">
                    <span className="text-muted-foreground capitalize font-medium">
                      {space.parking_type} • {space.identifier}
                    </span>
                    <Link
                      href={`/parking/${space.id}${selectedCity ? `?city=${encodeURIComponent(selectedCity.name)}` : ''}`}
                      className="px-3 py-1.5 bg-primary-soft text-primary font-semibold rounded-control hover:bg-primary hover:text-white transition-colors"
                    >
                      Reserve Spot
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
