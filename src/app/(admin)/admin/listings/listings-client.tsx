'use client';

import { useState, useMemo, useEffect } from 'react';
import Link from 'next/link';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import { useRouter } from 'next/navigation';
import { toggleSpaceActiveAction, updateSpacePricingAction } from '@/server/actions/admin-actions';
import {
  getSpaceAvailabilityDetailsAction,
  adminAvailabilityOverrideAction,
} from '@/server/actions/availability-actions';
import {
  Car,
  Search,
  MapPin,
  Zap,
  ExternalLink,
  Power,
  ShieldCheck,
  AlertTriangle,
  IndianRupee,
  Edit3,
  X,
  CheckCircle2,
  Filter,
  Calendar,
  ShieldAlert,
  Loader2
} from 'lucide-react';
import {
  ParkingSpace,
  WeeklyScheduleRule,
  AvailabilityBlock,
  AvailabilityAuditLog,
  Booking,
  BookingHold,
} from '@/types/database';
import { matchesSpaceSearch } from '@/lib/search/search-normalizer';
import {
  formatSpaceEnumLabel,
  PARKING_TYPE_LABELS,
  sortSpacePhotos,
} from '@/lib/constants/space-labels';

export function ListingsClient({
  initialSpaces,
  ownerMeta = {},
}: {
  initialSpaces: ParkingSpace[];
  ownerMeta?: Record<
    string,
    {
      name: string;
      email: string;
      phone: string;
      ownerPublicId: string;
      commissionRate: number;
    }
  >;
}) {
  const router = useRouter();
  const [spaces, setSpaces] = useState<ParkingSpace[]>(initialSpaces);
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [editPriceSpace, setEditPriceSpace] = useState<ParkingSpace | null>(null);
  const [hourlyRateInput, setHourlyRateInput] = useState<number>(40);
  const [dailyRateInput, setDailyRateInput] = useState<number>(300);
  const [isUpdating, setIsUpdating] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Admin Availability Inspector & Force-Close State
  const [availSpace, setAvailSpace] = useState<ParkingSpace | null>(null);
  const [availLoading, setAvailLoading] = useState(false);
  const [availDetails, setAvailDetails] = useState<{
    weeklyRules: WeeklyScheduleRule[];
    blocks: AvailabilityBlock[];
    auditLogs: AvailabilityAuditLog[];
    bookings: Booking[];
    activeHolds: BookingHold[];
  } | null>(null);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideBusy, setOverrideBusy] = useState(false);

  async function openAvailabilityInspector(space: ParkingSpace) {
    setAvailSpace(space);
    setAvailLoading(true);
    setAvailDetails(null);
    setOverrideReason('');
    const res = await getSpaceAvailabilityDetailsAction(space.id);
    setAvailLoading(false);
    if (!res.error) {
      setAvailDetails({
        weeklyRules: res.weeklyRules || [],
        blocks: res.blocks || [],
        auditLogs: res.auditLogs || [],
        bookings: res.bookings || [],
        activeHolds: res.activeHolds || [],
      });
    }
  }

  async function handleAdminOverride(targetStatus: 'force_closed' | 'none') {
    if (!availSpace) return;
    if (!overrideReason.trim() || overrideReason.trim().length < 3) {
      alert('Please enter an administrative audit reason (minimum 3 characters).');
      return;
    }

    setOverrideBusy(true);
    const res = await adminAvailabilityOverrideAction({
      spaceId: availSpace.id,
      overrideStatus: targetStatus,
      reason: overrideReason.trim(),
    });
    setOverrideBusy(false);

    if (res.error) {
      alert(res.error);
      return;
    }

    if (res.space) {
      setSpaces((prev) => prev.map((s) => (s.id === availSpace.id ? { ...s, ...res.space! } : s)));
      setAvailSpace((prev) => (prev ? { ...prev, ...res.space! } : null));
    }
    setFeedback(
      targetStatus === 'force_closed'
        ? `Emergency availability restriction applied to "${availSpace.title}".`
        : `Availability restriction cleared for "${availSpace.title}".`
    );
    await openAvailabilityInspector(res.space || availSpace);
    router.refresh();
  }

  async function handleToggleActive(id: string) {
    const result = await toggleSpaceActiveAction(id);
    if (result.success) {
      setSpaces(prev => prev.map(s => s.id === id ? {
        ...s,
        is_active: result.is_active,
        status: (result as any).status || (result.is_active ? 'approved' : s.status)
      } : s));
      router.refresh();
      setFeedback(`Space status updated: ${result.is_active ? 'Approved & Live' : 'Suspended'}.`);
    } else {
      alert(result.error || 'Action failed');
    }
  }

  async function handleSavePrice() {
    if (!editPriceSpace) return;
    setIsUpdating(true);
    setFeedback(null);

    const res = await updateSpacePricingAction({
      spaceId: editPriceSpace.id,
      hourlyRate: hourlyRateInput,
      dailyRate: dailyRateInput,
    });

    setIsUpdating(false);

    if (res.success) {
      setSpaces(prev =>
        prev.map(s =>
          s.id === editPriceSpace.id
            ? { ...s, hourly_rate: hourlyRateInput, daily_rate: dailyRateInput }
            : s
        )
      );
      router.refresh();
      setFeedback(`Price updated for ${editPriceSpace.title}.`);
      setEditPriceSpace(null);
    } else {
      alert(res.error || 'Failed to update pricing');
    }
  }

  const pendingStatuses = new Set(['submitted', 'under_review', 'more_info_needed']);

  const filtered = spaces.filter((s) => {
    if (statusFilter === 'pending') {
      if (!pendingStatuses.has(s.status)) return false;
    } else if (statusFilter !== 'all' && s.status !== statusFilter) {
      return false;
    }
    if (query.trim()) {
      const owner = ownerMeta[s.provider_id];
      const q = query.trim().toLowerCase();
      const matchesOwner =
        owner?.name?.toLowerCase().includes(q) ||
        owner?.email?.toLowerCase().includes(q) ||
        owner?.phone?.includes(q);
      if (
        !matchesSpaceSearch(s, query) &&
        !s.identifier?.toLowerCase().includes(q) &&
        !s.space_public_id?.toLowerCase().includes(q) &&
        !matchesOwner
      ) {
        return false;
      }
    }
    return true;
  });

  useEffect(() => {
    setPage(1);
  }, [query, statusFilter]);

  const paginatedSpaces = useMemo(
    () => paginateItems(filtered, page, pageSize),
    [filtered, page, pageSize]
  );

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            Live Inventory Management
          </span>
          <h1 className="text-2xl font-black text-white mt-1">All Parking Spaces &amp; Detail Console</h1>
          <p className="text-xs text-slate-400 mt-1">
            Click any parking space box to inspect full driver/owner bookings, availability schedules, pricing, and commission breakdowns.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 rounded-full font-semibold">
            {spaces.filter(s => s.is_active && s.status === 'approved').length} Active Listings Live
          </span>
        </div>
      </div>

      {feedback && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-semibold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>{feedback}</span>
          </div>
          <button onClick={() => setFeedback(null)} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Filters Bar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
            <Search className="w-4 h-4" />
          </div>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by spot title, area (e.g. Prahlad Nagar, SBR), or identifier..."
            className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500 transition-colors"
          />
        </div>

        <div className="flex items-center gap-2">
          <Filter className="w-3.5 h-3.5 text-slate-500" />
          <div className="flex rounded-lg bg-slate-950 border border-slate-800 p-0.5 text-xs font-semibold">
            <button
              onClick={() => setStatusFilter('all')}
              className={`px-3 py-1 rounded-md transition-colors ${
                statusFilter === 'all' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              All ({spaces.length})
            </button>
            <button
              onClick={() => setStatusFilter('approved')}
              className={`px-3 py-1 rounded-md transition-colors ${
                statusFilter === 'approved' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Approved ({spaces.filter(s => s.status === 'approved').length})
            </button>
            <button
              onClick={() => setStatusFilter('pending')}
              className={`px-3 py-1 rounded-md transition-colors ${
                statusFilter === 'pending' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Pending ({spaces.filter(s => pendingStatuses.has(s.status)).length})
            </button>
            <button
              onClick={() => setStatusFilter('rejected')}
              className={`px-3 py-1 rounded-md transition-colors ${
                statusFilter === 'rejected' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Rejected ({spaces.filter(s => s.status === 'rejected').length})
            </button>
          </div>
        </div>
      </div>

      {/* Grid of Listings */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {paginatedSpaces.items.map((space) => {
          const isSuspended = !space.is_active;
          const owner = ownerMeta[space.provider_id];
          const primaryPhoto = sortSpacePhotos(space.photos)[0];

          return (
            <div
              key={space.id}
              onClick={() => router.push(`/admin/listings/${space.id}`)}
              className={`cursor-pointer bg-slate-900 border rounded-2xl p-5 space-y-4 transition-all flex flex-col justify-between hover:border-purple-500/60 hover:shadow-lg ${
                isSuspended ? 'border-rose-950/60 bg-slate-900/40 opacity-85' : 'border-slate-800'
              }`}
            >
              <div className="space-y-3">
                {/* Status & Identifier Header */}
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[11px] text-slate-400 bg-slate-950 px-2.5 py-1 rounded-lg border border-slate-800 font-bold">
                    {space.space_public_id || space.identifier}
                  </span>

                  <div className="flex items-center gap-2">
                    {space.status === 'approved' ? (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                        <ShieldCheck className="w-3 h-3" />
                        Approved
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-400 border border-amber-500/20">
                        <AlertTriangle className="w-3 h-3" />
                        {space.status}
                      </span>
                    )}

                    <span className={`inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                      space.is_active
                        ? 'bg-blue-500/10 text-blue-400 border border-blue-500/20'
                        : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                    }`}>
                      {space.is_active ? 'Live' : 'Suspended'}
                    </span>
                  </div>
                </div>

                {/* Cover Thumbnail */}
                {primaryPhoto && (
                  <div className="relative h-28 w-full rounded-xl overflow-hidden border border-slate-800 bg-slate-950">
                    <img
                      src={primaryPhoto.storage_path}
                      alt={space.title}
                      className="w-full h-full object-cover"
                    />
                    <span className="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded bg-black/70 text-[10px] font-mono text-slate-200">
                      {(space.photos || []).length} photo{(space.photos || []).length === 1 ? '' : 's'}
                    </span>
                  </div>
                )}

                {/* Title, Building, Landmark & Location */}
                <div>
                  <h3 className="text-sm font-bold text-white line-clamp-1">{space.title}</h3>
                  {space.property?.title && (
                    <p className="text-[11px] font-semibold text-purple-300 truncate mt-0.5">
                      {space.property.title} • Slot {space.identifier}
                    </p>
                  )}
                  <div className="flex items-center gap-1 text-slate-400 text-xs mt-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                    <span className="truncate">
                      {[space.property?.address_line1, space.property?.area, space.property?.city, space.property?.postal_code]
                        .filter(Boolean)
                        .join(', ') || 'Location verified'}
                    </span>
                  </div>
                  {(space.landmark || space.property?.landmark) && (
                    <p className="text-[11px] text-amber-300/90 truncate mt-0.5">
                      Landmark: {space.landmark || space.property?.landmark}
                    </p>
                  )}
                  <div className="text-[10px] text-slate-400 mt-1 flex flex-wrap gap-1.5">
                    <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800">
                      {formatSpaceEnumLabel(space.parking_type, PARKING_TYPE_LABELS, 'Covered')}
                    </span>
                    {space.height_limit_meters && (
                      <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800 font-mono">
                        Max {space.height_limit_meters}m
                      </span>
                    )}
                    <span className="px-1.5 py-0.5 rounded bg-slate-950 border border-slate-800">
                      {(space.vehicle_types || []).length || 3} vehicle types
                    </span>
                  </div>
                  {owner && (
                    <div className="text-[11px] text-slate-400 mt-1.5 font-mono truncate">
                      Owner: <span className="text-slate-200 font-sans font-semibold">{owner.name}</span>
                      {owner.phone ? ` • ${owner.phone}` : ''} • Comm: {(owner.commissionRate * 100).toFixed(0)}%
                    </div>
                  )}
                </div>

                {/* Pricing & EV details */}
                <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl flex items-center justify-between text-xs">
                  <div>
                    <span className="text-[10px] text-slate-500 block uppercase font-semibold">Pricing Rates</span>
                    <span className="font-mono font-bold text-white text-sm">₹{space.hourly_rate}</span>
                    <span className="text-slate-400 text-[10px]">/hr</span>
                    {space.daily_rate && (
                      <span className="text-slate-400 text-[10px] ml-1.5 font-mono">
                        (₹{space.daily_rate}/day)
                      </span>
                    )}
                    {space.monthly_rate && (
                      <span className="text-slate-400 text-[10px] ml-1.5 font-mono">
                        (₹{space.monthly_rate}/mo)
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {space.has_ev_charging && (
                      <span className="p-1 rounded-md bg-emerald-500/10 text-emerald-400 border border-emerald-500/20" title="Level 2 EV Charging">
                        <Zap className="w-3.5 h-3.5" />
                      </span>
                    )}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditPriceSpace(space);
                        setHourlyRateInput(space.hourly_rate);
                        setDailyRateInput(space.daily_rate || 300);
                      }}
                      title="Edit Pricing"
                      className="p-1.5 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Availability Status & Bottom Actions */}
              <div className="pt-3 border-t border-slate-800/80 space-y-3">
                <div className="flex items-center justify-between text-[11px]">
                  <span
                    className={`font-semibold px-2 py-0.5 rounded-full border ${
                      space.admin_availability_override === 'force_closed'
                        ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                        : space.availability_status === 'closed'
                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                          : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                    }`}
                  >
                    {space.admin_availability_override === 'force_closed'
                      ? 'Admin Restricted'
                      : space.availability_status === 'closed'
                        ? 'Closed by Owner'
                        : 'Open for Bookings'}
                  </span>
                  <span className="text-slate-400">
                    {space.availability_schedule_mode === 'custom_weekly' ? 'Custom Weekly' : 'Every Day'}
                  </span>
                </div>

                <div className="flex items-center justify-between gap-2" onClick={(e) => e.stopPropagation()}>
                  <div className="flex items-center gap-2">
                    <Link
                      href={`/admin/listings/${space.id}`}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-cyan-400 hover:text-cyan-300 transition-colors"
                    >
                      <span>Open Box</span>
                      <ExternalLink className="w-3 h-3" />
                    </Link>

                    <button
                      type="button"
                      onClick={() => openAvailabilityInspector(space)}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-purple-300 hover:text-purple-200 px-2 py-1 rounded-lg bg-purple-500/10 border border-purple-500/20"
                    >
                      <Calendar className="w-3 h-3" />
                      <span>Availability</span>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleToggleActive(space.id)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-xl border transition-colors ${
                      space.is_active
                        ? 'border-rose-500/30 text-rose-300 bg-rose-500/10 hover:bg-rose-500/20'
                        : 'border-emerald-500/30 text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20'
                    }`}
                  >
                    <Power className="w-3 h-3" />
                    <span>{space.is_active ? 'Suspend' : (space.status === 'submitted' ? 'Approve' : 'Activate')}</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <PaginationControls
        currentPage={paginatedSpaces.page}
        totalItems={paginatedSpaces.totalItems}
        pageSize={paginatedSpaces.pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        pageSizeOptions={[12, 24, 48]}
        itemLabel="listings"
        tone="dark"
      />

      {/* Admin Availability Inspector & Override Modal */}
      {availSpace && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[85vh] overflow-y-auto shadow-2xl p-6 space-y-5 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Calendar className="w-4 h-4 text-purple-400" />
                  <span>Availability Inspector: {availSpace.title}</span>
                </h3>
                <p className="text-slate-400 text-[11px] mt-0.5">
                  Timezone: {availSpace.availability_timezone || 'Asia/Kolkata'} • Schedule Mode:{' '}
                  {availSpace.availability_schedule_mode === 'custom_weekly' ? 'Custom Weekly' : 'Every Day'}
                </p>
              </div>
              <button onClick={() => setAvailSpace(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {availLoading ? (
              <div className="py-10 flex items-center justify-center gap-2 text-slate-400">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>Loading schedules, blocks, bookings & audit logs...</span>
              </div>
            ) : availDetails ? (
              <div className="space-y-4">
                {/* Emergency Override Box */}
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-white flex items-center gap-1.5">
                      <ShieldAlert className="w-4 h-4 text-rose-400" />
                      Emergency Availability Restriction (Admin Override)
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                        availSpace.admin_availability_override === 'force_closed'
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                      }`}
                    >
                      {availSpace.admin_availability_override === 'force_closed' ? 'Force Closed' : 'Normal (Owner Controlled)'}
                    </span>
                  </div>
                  <input
                    type="text"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Mandatory audit reason (e.g. Safety inspection, Owner complaint investigation)..."
                    className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    {availSpace.admin_availability_override !== 'force_closed' ? (
                      <button
                        type="button"
                        disabled={overrideBusy}
                        onClick={() => handleAdminOverride('force_closed')}
                        className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold"
                      >
                        Force Close Listing Availability
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={overrideBusy}
                        onClick={() => handleAdminOverride('none')}
                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
                      >
                        Lift Admin Restriction & Reopen
                      </button>
                    )}
                  </div>
                </div>

                {/* Bookings & Holds */}
                <div className="space-y-2">
                  <h4 className="font-bold text-slate-300 uppercase tracking-wider text-[11px]">
                    Active Bookings ({availDetails.bookings.length}) & Temporary Holds ({availDetails.activeHolds.length})
                  </h4>
                  {availDetails.bookings.length === 0 && availDetails.activeHolds.length === 0 ? (
                    <p className="text-slate-500">No upcoming bookings or active checkout holds.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {availDetails.bookings.map((b) => (
                        <div key={b.id} className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between">
                          <div>
                            <span className="font-mono font-bold text-white">{b.booking_reference}</span>
                            <span className="ml-2 text-blue-300 uppercase text-[10px] font-bold">{b.status}</span>
                            <div className="text-slate-400 text-[11px]">
                              {new Date(b.start_time).toLocaleString()} → {new Date(b.end_time).toLocaleString()}
                            </div>
                          </div>
                          <span className="font-mono text-white font-bold">₹{b.total_amount}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Date/Time Blocks */}
                <div className="space-y-2">
                  <h4 className="font-bold text-slate-300 uppercase tracking-wider text-[11px]">
                    Owner Maintenance / Closure Blocks ({availDetails.blocks.length})
                  </h4>
                  {availDetails.blocks.length === 0 ? (
                    <p className="text-slate-500">No active blocks configured.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {availDetails.blocks.map((blk) => (
                        <div key={blk.id} className="p-2.5 rounded-lg bg-slate-950 border border-slate-800">
                          <div className="font-bold text-white">{blk.reason}</div>
                          {blk.private_note && <div className="text-slate-400 italic">Owner private note: {blk.private_note}</div>}
                          <div className="text-slate-400 text-[11px]">
                            {new Date(blk.start_time).toLocaleString()} → {new Date(blk.end_time).toLocaleString()}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Audit History */}
                <div className="space-y-2">
                  <h4 className="font-bold text-slate-300 uppercase tracking-wider text-[11px]">
                    Availability Audit History ({availDetails.auditLogs.length})
                  </h4>
                  {availDetails.auditLogs.length === 0 ? (
                    <p className="text-slate-500">No availability audit logs recorded yet.</p>
                  ) : (
                    <div className="space-y-1.5 max-h-40 overflow-y-auto">
                      {availDetails.auditLogs.map((log) => (
                        <div key={log.id} className="p-2 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-bold text-slate-200">{log.action_type}</span>
                            {log.reason && <span className="text-slate-400 ml-2">— {log.reason}</span>}
                          </div>
                          <span className="text-slate-500 text-[10px] shrink-0">
                            {new Date(log.created_at).toLocaleString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Edit Pricing Modal */}
      {editPriceSpace && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-sm shadow-2xl p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <IndianRupee className="w-5 h-5 text-accent" />
                <h3 className="text-base font-bold text-white">Adjust Listing Rates</h3>
              </div>
              <button onClick={() => setEditPriceSpace(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-slate-400">
              Update pricing for <span className="text-white font-semibold">{editPriceSpace.title}</span>. Changes take effect immediately in marketplace search.
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">Hourly Base Rate (₹)</label>
                <input
                  type="number"
                  min={10}
                  max={1000}
                  value={hourlyRateInput}
                  onChange={e => setHourlyRateInput(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono font-bold focus:outline-none focus:border-purple-500"
                />
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">Daily Cap Rate (₹)</label>
                <input
                  type="number"
                  min={50}
                  max={5000}
                  value={dailyRateInput}
                  onChange={e => setDailyRateInput(Number(e.target.value))}
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white font-mono font-bold focus:outline-none focus:border-purple-500"
                />
              </div>
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <button
                onClick={() => setEditPriceSpace(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold"
              >
                Cancel
              </button>
              <button
                onClick={handleSavePrice}
                disabled={isUpdating}
                className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold transition-colors"
              >
                {isUpdating ? 'Saving...' : 'Save & Publish Rates'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

