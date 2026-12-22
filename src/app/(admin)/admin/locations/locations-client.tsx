'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import {
  MapPin,
  Plus,
  Search,
  Edit3,
  Power,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  Globe,
  Building2,
  Compass,
  X,
  Loader2,
  ShieldAlert,
} from 'lucide-react';
import { Country, Locality } from '@/types/database';
import { CityWithStats, StateWithStats } from '@/lib/location/location-repository';
import {
  adminCreateStateAction,
  adminUpdateStateAction,
  adminCreateCityAction,
  adminUpdateCityAction,
  adminGetCityDependenciesAction,
  adminDeleteCityAction,
  adminCreateLocalityAction,
} from '@/server/actions/location-actions';

interface LocationsClientProps {
  initialCountries: Country[];
  initialStates: StateWithStats[];
  initialCities: CityWithStats[];
  initialLocalities: Locality[];
}

export function LocationsClient({
  initialCountries,
  initialStates,
  initialCities,
  initialLocalities,
}: LocationsClientProps) {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'cities' | 'states' | 'localities'>('cities');
  const [states, setStates] = useState<StateWithStats[]>(initialStates);
  const [cities, setCities] = useState<CityWithStats[]>(initialCities);
  const [localities, setLocalities] = useState<Locality[]>(initialLocalities);

  useEffect(() => {
    setStates(initialStates);
  }, [initialStates]);
  useEffect(() => {
    setCities(initialCities);
  }, [initialCities]);
  useEffect(() => {
    setLocalities(initialLocalities);
  }, [initialLocalities]);
  const [selectedLocalityCityId, setSelectedLocalityCityId] = useState<string>(initialCities[0]?.id || '');
  const [loadingLocalities, setLoadingLocalities] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [stateFilter, setStateFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  // Notifications
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // State Modal
  const [stateModalOpen, setStateModalOpen] = useState(false);
  const [editingState, setEditingState] = useState<StateWithStats | null>(null);
  const [stateName, setStateName] = useState('');
  const [stateCode, setStateCode] = useState('');

  // City Modal
  const [cityModalOpen, setCityModalOpen] = useState(false);
  const [editingCity, setEditingCity] = useState<CityWithStats | null>(null);
  const [cityName, setCityName] = useState('');
  const [cityStateId, setCityStateId] = useState(initialStates[0]?.id || '');
  const [cityCode, setCityCode] = useState('');
  const [cityLat, setCityLat] = useState('23.0225');
  const [cityLng, setCityLng] = useState('72.5714');

  // Locality Modal
  const [localityModalOpen, setLocalityModalOpen] = useState(false);
  const [localityName, setLocalityName] = useState('');
  const [localityPincode, setLocalityPincode] = useState('');

  // Dependency Confirmation Modal (Deactivate or Delete City)
  const [impactModal, setImpactModal] = useState<{
    mode: 'deactivate' | 'delete';
    city: CityWithStats;
    listingCount: number;
    ownerCount: number;
    bookingCount: number;
  } | null>(null);

  const loadLocalitiesForCity = async (cityId: string) => {
    setSelectedLocalityCityId(cityId);
    setLoadingLocalities(true);
    try {
      const res = await fetch(`/api/locations/localities?cityId=${encodeURIComponent(cityId)}&activeOnly=false`);
      const data = await res.json();
      if (data.success) {
        setLocalities(data.localities || []);
      }
    } catch {
      setLocalities([]);
    } finally {
      setLoadingLocalities(false);
    }
  };

  // Filtered Lists
  const filteredCities = cities.filter((c) => {
    if (stateFilter !== 'all' && c.state_id !== stateFilter && c.stateName.toLowerCase() !== stateFilter.toLowerCase()) {
      return false;
    }
    if (statusFilter === 'active' && !c.is_active) return false;
    if (statusFilter === 'inactive' && c.is_active) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      if (
        !c.name.toLowerCase().includes(q) &&
        !c.stateName.toLowerCase().includes(q) &&
        !(c.code || '').toLowerCase().includes(q)
      ) {
        return false;
      }
    }
    return true;
  });

  const filteredStates = states.filter((s) => {
    if (statusFilter === 'active' && !s.is_active) return false;
    if (statusFilter === 'inactive' && s.is_active) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      if (!s.name.toLowerCase().includes(q) && !s.code.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  // State Handlers
  const openAddState = () => {
    setEditingState(null);
    setStateName('');
    setStateCode('');
    setStateModalOpen(true);
  };

  const openEditState = (s: StateWithStats) => {
    setEditingState(s);
    setStateName(s.name);
    setStateCode(s.code);
    setStateModalOpen(true);
  };

  const handleSaveState = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setFeedback(null);

    if (editingState) {
      const res = await adminUpdateStateAction({
        stateId: editingState.id,
        name: stateName,
        code: stateCode,
      });
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else if (res.state) {
        setStates((prev) => prev.map((s) => (s.id === editingState.id ? { ...s, ...res.state! } : s)));
        setFeedback({ type: 'success', message: `State "${res.state.name}" updated.` });
        setStateModalOpen(false);
        router.refresh();
      }
    } else {
      const res = await adminCreateStateAction({
        name: stateName,
        code: stateCode,
        countryId: initialCountries[0]?.id,
      });
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else if (res.state) {
        setStates((prev) => [
          ...prev,
          { ...res.state!, cityCount: 0, activeCityCount: 0, listingCount: 0 },
        ]);
        setFeedback({ type: 'success', message: `State "${res.state.name}" created and activated.` });
        setStateModalOpen(false);
        router.refresh();
      }
    }
    setIsSubmitting(false);
  };

  const handleToggleStateActive = async (st: StateWithStats) => {
    const res = await adminUpdateStateAction({
      stateId: st.id,
      is_active: !st.is_active,
    });
    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else if (res.state) {
      setStates((prev) => prev.map((s) => (s.id === st.id ? { ...s, is_active: res.state!.is_active } : s)));
      setFeedback({
        type: 'success',
        message: `${st.name} is now ${res.state.is_active ? 'Active' : 'Inactive'}.`,
      });
      router.refresh();
    }
  };

  // City Handlers
  const openAddCity = () => {
    setEditingCity(null);
    setCityName('');
    setCityStateId(states.find((s) => s.is_active)?.id || states[0]?.id || '');
    setCityCode('');
    setCityLat('23.0225');
    setCityLng('72.5714');
    setCityModalOpen(true);
  };

  const openEditCity = (c: CityWithStats) => {
    setEditingCity(c);
    setCityName(c.name);
    setCityStateId(c.state_id);
    setCityCode(c.code || '');
    setCityLat(String(c.latitude));
    setCityLng(String(c.longitude));
    setCityModalOpen(true);
  };

  const handleSaveCity = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    setFeedback(null);

    const selectedState = states.find((s) => s.id === cityStateId);

    if (editingCity) {
      const res = await adminUpdateCityAction({
        cityId: editingCity.id,
        name: cityName,
        stateId: cityStateId,
        code: cityCode,
        latitude: Number(cityLat),
        longitude: Number(cityLng),
      });
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else if (res.city) {
        setCities((prev) => prev.map((c) => (c.id === editingCity.id ? { ...c, ...res.city! } : c)));
        setFeedback({ type: 'success', message: `City "${res.city.name}" updated.` });
        setCityModalOpen(false);
        router.refresh();
      }
    } else {
      const res = await adminCreateCityAction({
        stateId: cityStateId,
        stateName: selectedState?.name,
        name: cityName,
        code: cityCode,
        latitude: Number(cityLat),
        longitude: Number(cityLng),
        isActive: true,
      });
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else if (res.city) {
        setCities((prev) => [...prev, res.city!].sort((a, b) => a.name.localeCompare(b.name)));
        setFeedback({
          type: 'success',
          message: `City "${res.city.name}, ${res.city.stateName}" is now live in customer & owner selectors.`,
        });
        setCityModalOpen(false);
        router.refresh();
      }
    }
    setIsSubmitting(false);
  };

  const initiateCityAction = async (city: CityWithStats, mode: 'deactivate' | 'delete') => {
    if (mode === 'deactivate' && !city.is_active) {
      // Directly reactivate without impact warning
      const res = await adminUpdateCityAction({ cityId: city.id, is_active: true });
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else {
        setCities((prev) => prev.map((c) => (c.id === city.id ? { ...c, is_active: true } : c)));
        setFeedback({ type: 'success', message: `"${city.name}" has been reactivated.` });
        router.refresh();
      }
      return;
    }

    const deps = await adminGetCityDependenciesAction(city.id);
    const hasDepsData = 'success' in deps && deps.success;
    setImpactModal({
      mode,
      city,
      listingCount: hasDepsData ? deps.listingCount : city.listingCount,
      ownerCount: hasDepsData ? deps.ownerCount : city.ownerCount,
      bookingCount: hasDepsData ? deps.bookingCount : city.bookingCount,
    });
  };

  const confirmImpactAction = async () => {
    if (!impactModal) return;
    setIsSubmitting(true);

    if (impactModal.mode === 'deactivate') {
      const res = await adminUpdateCityAction({
        cityId: impactModal.city.id,
        is_active: false,
      });
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else {
        setCities((prev) =>
          prev.map((c) => (c.id === impactModal.city.id ? { ...c, is_active: false } : c))
        );
        setFeedback({
          type: 'success',
          message: `"${impactModal.city.name}" deactivated. Listings hidden from new discovery while all ${impactModal.bookingCount} historical bookings are preserved.`,
        });
        router.refresh();
      }
    } else {
      const res = await adminDeleteCityAction(impactModal.city.id);
      if (res.error) {
        setFeedback({ type: 'error', message: res.error });
      } else {
        setCities((prev) => prev.filter((c) => c.id !== impactModal.city.id));
        setFeedback({ type: 'success', message: `City "${impactModal.city.name}" deleted.` });
        router.refresh();
      }
    }

    setImpactModal(null);
    setIsSubmitting(false);
  };

  // Locality Handler
  const handleAddLocality = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLocalityCityId) return;
    setIsSubmitting(true);
    setFeedback(null);

    const res = await adminCreateLocalityAction({
      cityId: selectedLocalityCityId,
      name: localityName,
      postalCode: localityPincode || undefined,
    });

    if (res.error) {
      setFeedback({ type: 'error', message: res.error });
    } else if (res.locality) {
      setLocalities((prev) => [...prev, res.locality!]);
      setFeedback({ type: 'success', message: `Locality "${res.locality.name}" added.` });
      setLocalityName('');
      setLocalityPincode('');
      setLocalityModalOpen(false);
      router.refresh();
    }
    setIsSubmitting(false);
  };

  const activeCitiesCount = cities.filter((c) => c.is_active).length;

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            Centralized Geographic Registry
          </span>
          <h1 className="text-2xl font-black text-white mt-1">States, Cities & Localities</h1>
          <p className="text-xs text-slate-400 mt-1">
            Control active operating corridors, enforce city-level listing boundaries, and configure localities.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-full font-semibold">
            {activeCitiesCount} Active Cities
          </span>
          {activeTab === 'cities' && (
            <button
              onClick={openAddCity}
              className="px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" /> Add City
            </button>
          )}
          {activeTab === 'states' && (
            <button
              onClick={openAddState}
              className="px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" /> Add State
            </button>
          )}
          {activeTab === 'localities' && (
            <button
              onClick={() => setLocalityModalOpen(true)}
              disabled={!selectedLocalityCityId}
              className="px-3.5 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" /> Add Locality
            </button>
          )}
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            )}
            <span>{feedback.message}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
        <button
          onClick={() => setActiveTab('cities')}
          className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors ${
            activeTab === 'cities'
              ? 'bg-purple-600 text-white'
              : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          Cities ({cities.length})
        </button>
        <button
          onClick={() => setActiveTab('states')}
          className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors ${
            activeTab === 'states'
              ? 'bg-purple-600 text-white'
              : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
          }`}
        >
          <Globe className="w-3.5 h-3.5" />
          States ({states.length})
        </button>
        <button
          onClick={() => setActiveTab('localities')}
          className={`px-4 py-2 rounded-lg text-xs font-bold flex items-center gap-2 transition-colors ${
            activeTab === 'localities'
              ? 'bg-purple-600 text-white'
              : 'bg-slate-900 text-slate-400 hover:text-white border border-slate-800'
          }`}
        >
          <Compass className="w-3.5 h-3.5" />
          Localities & Areas
        </button>
      </div>

      {/* Filters (Cities & States) */}
      {activeTab !== 'localities' && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={`Search ${activeTab === 'cities' ? 'city name, code, or state' : 'state name or code'}...`}
              className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeTab === 'cities' && (
              <select
                value={stateFilter}
                onChange={(e) => setStateFilter(e.target.value)}
                className="px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-slate-200 focus:outline-none focus:border-purple-500"
              >
                <option value="all">All States</option>
                {states.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.code})
                  </option>
                ))}
              </select>
            )}

            <div className="flex rounded-lg bg-slate-950 border border-slate-800 p-0.5 text-xs font-semibold">
              {(['all', 'active', 'inactive'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-md capitalize transition-colors ${
                    statusFilter === st ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* CITIES TAB */}
      {activeTab === 'cities' && (
        <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400 bg-slate-950/60">
                  <th className="py-3 px-4 font-semibold">City</th>
                  <th className="py-3 px-4 font-semibold">State</th>
                  <th className="py-3 px-4 font-semibold">Coordinates</th>
                  <th className="py-3 px-4 font-semibold">Listings</th>
                  <th className="py-3 px-4 font-semibold">Owners</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 text-xs">
                {filteredCities.map((city) => (
                  <tr key={city.id} className="hover:bg-slate-800/30 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="font-bold text-white flex items-center gap-2">
                        <MapPin className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                        <span>{city.name}</span>
                        {city.code && (
                          <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                            {city.code}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-slate-300">{city.stateName}</td>
                    <td className="py-3.5 px-4 font-mono text-[11px] text-slate-400">
                      {city.latitude.toFixed(4)}, {city.longitude.toFixed(4)}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="font-bold text-white">{city.listingCount}</span>
                      <span className="text-slate-500 ml-1">spaces</span>
                    </td>
                    <td className="py-3.5 px-4 text-slate-300">{city.ownerCount}</td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
                          city.is_active
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                            : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                        }`}
                      >
                        {city.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                      <button
                        onClick={() => openEditCity(city)}
                        className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
                        title="Edit city"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => initiateCityAction(city, 'deactivate')}
                        className={`p-1.5 rounded-lg border transition-colors ${
                          city.is_active
                            ? 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20'
                            : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                        }`}
                        title={city.is_active ? 'Deactivate city' : 'Activate city'}
                      >
                        <Power className="w-3.5 h-3.5" />
                      </button>
                      <button
                        onClick={() => initiateCityAction(city, 'delete')}
                        className="p-1.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-400 hover:bg-rose-500/20 transition-colors"
                        title="Delete city (if zero dependencies)"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
                {filteredCities.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      No cities match your current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* STATES TAB */}
      {activeTab === 'states' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredStates.map((st) => (
            <div
              key={st.id}
              className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col justify-between gap-4"
            >
              <div className="flex items-start justify-between">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-bold text-white text-sm">{st.name}</h3>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300">
                      {st.code}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1">India</p>
                </div>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                    st.is_active
                      ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                      : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                  }`}
                >
                  {st.is_active ? 'Active' : 'Inactive'}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs bg-slate-950/60 p-2.5 rounded-lg border border-slate-800/80">
                <div>
                  <span className="text-slate-400 block text-[10px]">Cities</span>
                  <span className="font-bold text-white">
                    {st.activeCityCount} / {st.cityCount} active
                  </span>
                </div>
                <div>
                  <span className="text-slate-400 block text-[10px]">Total Listings</span>
                  <span className="font-bold text-white">{st.listingCount}</span>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800/70">
                <button
                  onClick={() => openEditState(st)}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1"
                >
                  <Edit3 className="w-3 h-3" /> Edit
                </button>
                <button
                  onClick={() => handleToggleStateActive(st)}
                  className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1 ${
                    st.is_active
                      ? 'bg-amber-500/10 border-amber-500/30 text-amber-300 hover:bg-amber-500/20'
                      : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20'
                  }`}
                >
                  <Power className="w-3 h-3" /> {st.is_active ? 'Deactivate' : 'Activate'}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* LOCALITIES TAB */}
      {activeTab === 'localities' && (
        <div className="space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">Select City to Inspect & Manage Localities</h3>
              <p className="text-[11px] text-slate-400">
                Localities populate the owner cascading form and customer area autocomplete strictly within this city.
              </p>
            </div>
            <select
              value={selectedLocalityCityId}
              onChange={(e) => loadLocalitiesForCity(e.target.value)}
              className="px-3.5 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white font-semibold focus:outline-none focus:border-purple-500"
            >
              {cities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}, {c.stateName} {c.is_active ? '' : '(Inactive)'}
                </option>
              ))}
            </select>
          </div>

          {loadingLocalities ? (
            <div className="py-12 flex justify-center text-slate-400">
              <Loader2 className="w-6 h-6 animate-spin text-purple-400" />
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {localities.map((loc) => (
                <div
                  key={loc.id}
                  className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex items-center justify-between"
                >
                  <div>
                    <div className="font-bold text-white text-xs">{loc.name}</div>
                    <div className="text-[11px] text-slate-400 mt-0.5">
                      {loc.postal_code ? `PIN: ${loc.postal_code}` : 'Active Locality'}
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                      loc.is_active
                        ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30'
                        : 'bg-rose-500/10 text-rose-400 border-rose-500/30'
                    }`}
                  >
                    {loc.is_active ? 'Active' : 'Inactive'}
                  </span>
                </div>
              ))}
              {localities.length === 0 && (
                <div className="col-span-full py-10 text-center bg-slate-900 border border-slate-800 rounded-xl text-xs text-slate-400">
                  No localities configured for this city yet. Click &quot;Add Locality&quot; above to add areas.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ADD/EDIT STATE MODAL */}
      {stateModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveState}
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">
                {editingState ? 'Edit State' : 'Add New State'}
              </h3>
              <button type="button" onClick={() => setStateModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">State Name</label>
                <input
                  type="text"
                  required
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                  placeholder="e.g. Gujarat"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-purple-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">State Code (2-3 letters)</label>
                <input
                  type="text"
                  required
                  maxLength={5}
                  value={stateCode}
                  onChange={(e) => setStateCode(e.target.value.toUpperCase())}
                  placeholder="e.g. GJ"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:border-purple-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setStateModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 text-xs font-semibold text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5"
              >
                {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{editingState ? 'Save State' : 'Create State'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD/EDIT CITY MODAL */}
      {cityModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveCity}
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">
                {editingCity ? 'Edit City Details' : 'Add Operating City'}
              </h3>
              <button type="button" onClick={() => setCityModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Parent State</label>
                <select
                  required
                  value={cityStateId}
                  onChange={(e) => setCityStateId(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-purple-500"
                >
                  {states.map((s) => (
                    <option key={s.id} value={s.id} disabled={!s.is_active}>
                      {s.name} ({s.code}) {!s.is_active ? '- Inactive' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs font-semibold text-slate-300 mb-1">City Name</label>
                  <input
                    type="text"
                    required
                    value={cityName}
                    onChange={(e) => setCityName(e.target.value)}
                    placeholder="e.g. Surat"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-purple-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">City Code</label>
                  <input
                    type="text"
                    maxLength={5}
                    value={cityCode}
                    onChange={(e) => setCityCode(e.target.value.toUpperCase())}
                    placeholder="STV"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:border-purple-500"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Center Latitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={cityLat}
                    onChange={(e) => setCityLat(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:border-purple-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-300 mb-1">Center Longitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={cityLng}
                    onChange={(e) => setCityLng(e.target.value)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:border-purple-500"
                  />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setCityModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 text-xs font-semibold text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5"
              >
                {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{editingCity ? 'Update City' : 'Create City'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ADD LOCALITY MODAL */}
      {localityModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleAddLocality}
            className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Add Area / Locality</h3>
              <button type="button" onClick={() => setLocalityModalOpen(false)} className="text-slate-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Locality Name</label>
                <input
                  type="text"
                  required
                  value={localityName}
                  onChange={(e) => setLocalityName(e.target.value)}
                  placeholder="e.g. Vesu, SG Highway, Prahlad Nagar"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white focus:outline-none focus:border-purple-500"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-300 mb-1">Primary PIN Code (Optional)</label>
                <input
                  type="text"
                  maxLength={6}
                  value={localityPincode}
                  onChange={(e) => setLocalityPincode(e.target.value)}
                  placeholder="e.g. 395007"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white font-mono focus:outline-none focus:border-purple-500"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setLocalityModalOpen(false)}
                className="px-4 py-2 rounded-lg bg-slate-800 text-xs font-semibold text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white text-xs font-bold flex items-center gap-1.5"
              >
                {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Locality</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* DEPENDENCY WARNING MODAL (DEACTIVATE / DELETE CITY) */}
      {impactModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md p-6 space-y-4 shadow-2xl">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  {impactModal.mode === 'deactivate'
                    ? `Deactivate ${impactModal.city.name}?`
                    : `Delete ${impactModal.city.name}?`}
                </h3>
                <p className="text-xs text-slate-400 mt-1">
                  Review the operational impact before confirming.
                </p>
              </div>
            </div>

            <div className="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-400">Parking Listings Affected:</span>
                <span className="font-bold text-white">{impactModal.listingCount}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Registered Owners:</span>
                <span className="font-bold text-white">{impactModal.ownerCount}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-400">Existing Bookings History:</span>
                <span className="font-bold text-white">{impactModal.bookingCount}</span>
              </div>
            </div>

            {impactModal.mode === 'deactivate' ? (
              <div className="text-xs text-amber-200/90 bg-amber-500/10 border border-amber-500/20 p-3 rounded-lg leading-relaxed">
                Deactivating <strong>{impactModal.city.name}</strong> will immediately hide its listings from customer discovery, prevent new owner listings, and prevent new bookings. All existing bookings and financial ledger records remain intact.
              </div>
            ) : (
              impactModal.listingCount > 0 || impactModal.bookingCount > 0 || impactModal.ownerCount > 0 ? (
                <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 p-3 rounded-lg leading-relaxed">
                  <strong>Deletion Blocked:</strong> This city has historical listings, owners, or bookings. You cannot permanently delete it; deactivate the city instead to preserve platform integrity.
                </div>
              ) : (
                <div className="text-xs text-slate-300 bg-slate-800/50 border border-slate-700 p-3 rounded-lg">
                  This city has zero dependencies and can be safely deleted from the registry.
                </div>
              )
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setImpactModal(null)}
                className="px-4 py-2 rounded-lg bg-slate-800 text-xs font-semibold text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              {!(
                impactModal.mode === 'delete' &&
                (impactModal.listingCount > 0 || impactModal.bookingCount > 0 || impactModal.ownerCount > 0)
              ) && (
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={confirmImpactAction}
                  className={`px-4 py-2 rounded-lg text-xs font-bold text-white flex items-center gap-1.5 ${
                    impactModal.mode === 'delete'
                      ? 'bg-rose-600 hover:bg-rose-500'
                      : 'bg-amber-600 hover:bg-amber-500'
                  }`}
                >
                  {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>
                    {impactModal.mode === 'deactivate' ? 'Confirm Deactivation' : 'Confirm Permanent Delete'}
                  </span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
