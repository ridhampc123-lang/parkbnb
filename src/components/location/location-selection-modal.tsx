'use client';

import { useState, useMemo } from 'react';
import {
  MapPin,
  Search,
  Navigation,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ArrowRight,
  Building2,
} from 'lucide-react';
import { useLocationContext } from './location-provider';

export function LocationSelectionModal() {
  const {
    activeCities,
    loadingCities,
    selectedCity,
    isModalOpen,
    closeModal,
    selectCity,
    detectingLocation,
    locationError,
    detectedLocation,
    pendingCitySwitch,
    confirmCitySwitch,
    dismissCitySwitch,
    detectNearMe,
    modalReason,
  } = useLocationContext();

  const [citySearch, setCitySearch] = useState('');

  const filteredCities = useMemo(() => {
    const q = citySearch.trim().toLowerCase();
    if (!q) return activeCities;
    return activeCities.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.stateName.toLowerCase().includes(q) ||
        (c.code && c.code.toLowerCase().includes(q))
    );
  }, [activeCities, citySearch]);

  if (!isModalOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-in fade-in duration-150"
      role="dialog"
      aria-modal="true"
      aria-labelledby="location-modal-heading"
    >
      <div className="bg-surface border border-border w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="p-5 sm:p-6 border-b border-border flex items-start justify-between gap-4 bg-surface">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-primary mb-1">
              <MapPin className="w-3.5 h-3.5" />
              <span>Select Parking City</span>
            </div>
            <h2 id="location-modal-heading" className="text-xl font-extrabold text-foreground">
              Where do you want to park?
            </h2>
            <p className="text-xs text-muted-foreground mt-1">
              Choose your city to discover available parking spaces near your destination.
            </p>
          </div>
          <button
            type="button"
            onClick={closeModal}
            className="p-1.5 rounded-full hover:bg-surface-muted text-muted-foreground hover:text-foreground transition-colors"
            aria-label="Close location modal"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 space-y-4 overflow-y-auto flex-1">
          {/* Deactivated City Warning */}
          {modalReason && (
            <div className="p-3 rounded-control bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>{modalReason}</span>
            </div>
          )}

          {/* Continue with Currently Selected City */}
          {selectedCity && !pendingCitySwitch && (
            <button
              type="button"
              onClick={closeModal}
              className="w-full p-3.5 rounded-control bg-primary-soft/60 hover:bg-primary-soft border border-primary/30 flex items-center justify-between text-left transition-colors"
            >
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-4 h-4 text-primary shrink-0" />
                <div>
                  <div className="text-xs font-bold text-foreground">
                    Continue in {selectedCity.name}, {selectedCity.stateName}
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Keep your currently selected parking city
                  </div>
                </div>
              </div>
              <ArrowRight className="w-4 h-4 text-primary" />
            </button>
          )}

          {/* Search City & Near Me Controls */}
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-3" />
              <input
                type="text"
                value={citySearch}
                onChange={(e) => setCitySearch(e.target.value)}
                placeholder="Search city or state (e.g. Ahmedabad, Surat, Mumbai)..."
                className="w-full pl-9 pr-3 py-2.5 text-sm bg-surface-muted border border-border rounded-control focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary text-foreground min-h-[44px]"
                autoFocus
              />
            </div>

            <button
              type="button"
              onClick={() => detectNearMe()}
              disabled={detectingLocation}
              className="px-4 py-2.5 rounded-control bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center justify-center gap-2 shrink-0 min-h-[44px] transition-colors disabled:opacity-60"
            >
              {detectingLocation ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Navigation className="w-4 h-4" />
              )}
              <span>{detectingLocation ? 'Detecting GPS...' : 'Near Me'}</span>
            </button>
          </div>

          {/* Pending GPS City Switch Confirmation */}
          {pendingCitySwitch && (
            <div className="p-3.5 rounded-control bg-blue-50 border border-blue-200 space-y-2.5">
              <div className="text-xs text-blue-950 font-semibold">
                Detected location: <strong>{pendingCitySwitch.detected.city}</strong>
                {pendingCitySwitch.detected.locality ? ` (${pendingCitySwitch.detected.locality})` : ''}.
                Switch from {selectedCity?.name} to {pendingCitySwitch.targetCity.name}?
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={confirmCitySwitch}
                  className="px-3 py-1.5 rounded-control bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold"
                >
                  Switch to {pendingCitySwitch.targetCity.name}
                </button>
                <button
                  type="button"
                  onClick={dismissCitySwitch}
                  className="px-3 py-1.5 rounded-control bg-white border border-blue-200 text-blue-900 text-xs font-semibold hover:bg-blue-100"
                >
                  Keep {selectedCity?.name}
                </button>
              </div>
            </div>
          )}

          {/* Location Detection Error or Unsupported City Message */}
          {locationError && (
            <div className="p-3 rounded-control bg-rose-50 border border-rose-200 text-rose-900 text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{locationError}</span>
            </div>
          )}

          {/* Detected Location Pill */}
          {detectedLocation?.isSupportedCity && !pendingCitySwitch && (
            <div className="p-2.5 rounded-control bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                GPS matched: <strong>{detectedLocation.city}</strong>
                {detectedLocation.locality ? `, ${detectedLocation.locality}` : ''}
              </span>
            </div>
          )}

          {/* Available Cities Grid (Database Backed) */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              <span>Available Operating Cities</span>
              <span>{filteredCities.length} active</span>
            </div>

            {loadingCities ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="w-5 h-5 animate-spin text-primary" />
                <span>Loading active cities from registry...</span>
              </div>
            ) : activeCities.length === 0 ? (
              <div className="py-10 px-4 text-center bg-surface-muted rounded-control border border-border">
                <Building2 className="w-8 h-8 text-muted-foreground mx-auto mb-2 opacity-60" />
                <div className="text-sm font-bold text-foreground">No active cities available yet</div>
                <p className="text-xs text-muted-foreground mt-1">
                  Operating cities are managed centrally. Please check back soon.
                </p>
              </div>
            ) : filteredCities.length === 0 ? (
              <div className="py-8 px-4 text-center bg-surface-muted rounded-control border border-border">
                <div className="text-xs font-bold text-foreground">
                  No active city matches &quot;{citySearch}&quot;
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Try searching another city or clear your search filter.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                {filteredCities.map((city) => {
                  const isCurrent = selectedCity?.id === city.id;
                  return (
                    <button
                      key={city.id}
                      type="button"
                      onClick={() => selectCity(city)}
                      className={`p-3 rounded-control border text-left transition-all flex flex-col justify-between gap-1 ${
                        isCurrent
                          ? 'bg-primary-soft border-primary ring-1 ring-primary/30'
                          : 'bg-surface hover:bg-surface-muted border-border hover:border-primary/40'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className={`text-xs font-bold truncate ${isCurrent ? 'text-primary' : 'text-foreground'}`}>
                          {city.name}
                        </span>
                        {isCurrent && <CheckCircle2 className="w-3.5 h-3.5 text-primary shrink-0" />}
                      </div>
                      <div className="flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                        <span className="truncate">{city.stateName}</span>
                        {city.listingCount > 0 && (
                          <span className="font-mono font-semibold text-emerald-700 shrink-0">
                            {city.listingCount} {city.listingCount === 1 ? 'spot' : 'spots'}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
