'use client';

import Link from 'next/link';
import { MapPin, Search, ShieldCheck } from 'lucide-react';
import { useLocationContext } from '@/components/location/location-provider';

interface CustomerContextBarProps {
  firstName: string;
  initialCityName?: string | null;
}

export function CustomerContextBar({ firstName, initialCityName }: CustomerContextBarProps) {
  const { selectedCity, openModal, loadingCities } = useLocationContext();

  // Only show city-specific copy if the user actually selected a city
  const activeCityName = selectedCity?.name ?? (loadingCities ? initialCityName : null) ?? null;
  const searchHref = activeCityName
    ? `/search?city=${encodeURIComponent(activeCityName)}`
    : '/search';

  return (
    <div className="bg-surface rounded-card p-3.5 sm:p-5 border border-border shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
      <div className="flex items-center gap-3">
        <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full bg-primary-soft text-primary font-bold text-sm sm:text-base flex items-center justify-center border border-primary/20 shrink-0">
          {firstName.charAt(0).toUpperCase() || 'U'}
        </div>
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-sm sm:text-lg font-bold text-foreground">
              Welcome, {firstName}
            </h1>
            <span className="inline-flex items-center gap-1 text-[10px] font-semibold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full border border-emerald-200">
              <ShieldCheck className="w-3 h-3 text-emerald-600" />
              Verified
            </span>
          </div>
          <button
            type="button"
            onClick={() => openModal()}
            className="text-[11px] sm:text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 mt-0.5 transition-colors"
          >
            <MapPin className="w-3 h-3 text-primary shrink-0" />
            <span>
              {activeCityName
                ? `${activeCityName} Parking Network`
                : 'Verified Parking Network • All Cities'}
            </span>
            <span className="text-[10px] font-semibold text-primary underline ml-1">
              {activeCityName ? 'Change City' : 'Select City'}
            </span>
          </button>
        </div>
      </div>

      {/* Quick Search Action */}
      <div className="flex items-center gap-2 shrink-0">
        <Link
          href={searchHref}
          className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs transition-colors"
        >
          <Search className="w-3.5 h-3.5" />
          <span>{activeCityName ? `Search ${activeCityName} Parking` : 'Search Parking'}</span>
        </Link>
      </div>
    </div>
  );
}
