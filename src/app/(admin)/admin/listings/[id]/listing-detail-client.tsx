'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Car,
  MapPin,
  Building2,
  User,
  Calendar,
  IndianRupee,
  ShieldCheck,
  ShieldAlert,
  Power,
  Edit3,
  ExternalLink,
  CheckCircle2,
  AlertCircle,
  Zap,
  Clock,
  Star,
  LifeBuoy,
} from 'lucide-react';
import {
  ParkingSpace,
  Profile,
  ProviderProfile,
  Booking,
  WeeklyScheduleRule,
  AvailabilityBlock,
  AvailabilityAuditLog,
  SupportTicket,
  Review,
  AuditLogEntry,
} from '@/types/database';
import {
  toggleSpaceActiveAction,
  verifySpaceAction,
  updateSpacePricingAction,
  overrideHostCommissionAction,
} from '@/server/actions/admin-actions';
import { adminAvailabilityOverrideAction } from '@/server/actions/availability-actions';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function ListingDetailClient({
  initialSpace,
  ownerProfile,
  ownerProvider,
  bookings,
  weeklyRules,
  blocks,
  availabilityLogs,
  relatedTickets,
  reviews,
  auditLogs,
  defaultCommissionRate,
  gstRate,
}: {
  initialSpace: ParkingSpace;
  ownerProfile: Profile | null;
  ownerProvider: ProviderProfile | null;
  bookings: Booking[];
  weeklyRules: WeeklyScheduleRule[];
  blocks: AvailabilityBlock[];
  availabilityLogs: AvailabilityAuditLog[];
  relatedTickets: SupportTicket[];
  reviews: Review[];
  auditLogs: AuditLogEntry[];
  defaultCommissionRate: number;
  gstRate: number;
}) {
  const router = useRouter();
  const [space, setSpace] = useState<ParkingSpace>(initialSpace);
  const [providerCommPct, setProviderCommPct] = useState<number>(
    Math.round(((ownerProvider?.commission_rate ?? defaultCommissionRate) * 100) * 10) / 10
  );

  const [hourlyRate, setHourlyRate] = useState<number>(space.hourly_rate);
  const [dailyRate, setDailyRate] = useState<number>(space.daily_rate || 300);
  const [overrideReason, setOverrideReason] = useState('');
  const [rejectReason, setRejectReason] = useState('');

  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const eligibleBookings = bookings.filter(
    (b) => b.status === 'confirmed' || b.status === 'active' || b.status === 'completed'
  );
  const totalGross = eligibleBookings.reduce((s, b) => s + Number(b.total_amount || 0), 0);
  const totalAdminCommission = eligibleBookings.reduce(
    (s, b) => s + Number(b.platform_fee || 0) + Number(b.tax_amount || 0),
    0
  );
  const totalHostEarned = eligibleBookings.reduce(
    (s, b) => s + Number(b.provider_payout_amount || 0),
    0
  );

  const estHourlyAdminCommission = Math.round(hourlyRate * (providerCommPct / 100) * 100) / 100;
  const estHourlyGst = Math.round(estHourlyAdminCommission * gstRate * 100) / 100;

  async function handleToggleActive() {
    setBusy('toggle');
    setFeedback(null);
    const res = await toggleSpaceActiveAction(space.id);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else if (res.success) {
      setSpace((s) => ({
        ...s,
        is_active: res.is_active,
        status: (res as any).status || s.status,
      }));
      setFeedback({ type: 'success', text: `Listing active state set to ${res.is_active ? 'Live' : 'Suspended'}.` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleVerifyDecision(decision: 'approved' | 'rejected') {
    setBusy(decision);
    setFeedback(null);
    const res = await verifySpaceAction({
      spaceId: space.id,
      status: decision,
      rejectionReason: rejectReason.trim() || undefined,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else if (res.success) {
      setSpace((s) => ({ ...s, status: res.status, is_active: res.is_active }));
      setFeedback({ type: 'success', text: `Space verification status updated to ${decision}.` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleSavePricing(e: React.FormEvent) {
    e.preventDefault();
    setBusy('price');
    setFeedback(null);
    const res = await updateSpacePricingAction({
      spaceId: space.id,
      hourlyRate,
      dailyRate,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setSpace((s) => ({ ...s, hourly_rate: hourlyRate, daily_rate: dailyRate }));
      setFeedback({ type: 'success', text: `Space rates updated to ₹${hourlyRate}/hr and ₹${dailyRate}/day.` });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleSaveCommission(e: React.FormEvent) {
    e.preventDefault();
    if (!ownerProvider) return;
    setBusy('comm');
    setFeedback(null);
    const res = await overrideHostCommissionAction({
      hostId: ownerProvider.id,
      customRate: providerCommPct / 100,
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else {
      setFeedback({
        type: 'success',
        text: `Owner commission updated to ${providerCommPct}% — future bookings on this space route ${providerCommPct}% + GST to Admin account.`,
      });
      router.refresh();
    }
    setBusy(null);
  }

  async function handleForceAvailability(target: 'force_closed' | 'none') {
    if (!overrideReason.trim() || overrideReason.trim().length < 3) {
      setFeedback({ type: 'error', text: 'Enter an audit reason (min 3 chars) to change availability override.' });
      return;
    }
    setBusy('avail');
    const res = await adminAvailabilityOverrideAction({
      spaceId: space.id,
      overrideStatus: target,
      reason: overrideReason.trim(),
    });
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
    } else if (res.space) {
      setSpace((s) => ({ ...s, ...res.space! }));
      setFeedback({
        type: 'success',
        text: target === 'force_closed' ? 'Space force-closed by Admin.' : 'Admin restriction cleared.',
      });
      router.refresh();
    }
    setBusy(null);
  }

  const photos = Array.isArray(space.photos) ? space.photos : [];

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div className="space-y-1">
          <Link href="/admin/listings" className="inline-flex items-center gap-1.5 text-xs font-semibold text-purple-400 hover:underline">
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to All Parking Spaces</span>
          </Link>
          <div className="flex flex-wrap items-center gap-2.5 pt-1">
            <h1 className="text-2xl font-black text-white">{space.title}</h1>
            <span className="font-mono text-xs font-bold px-2.5 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
              {space.space_public_id || space.identifier}
            </span>
            <span
              className={`text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full border ${
                space.status === 'approved' && space.is_active
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
              }`}
            >
              {space.status} • {space.is_active ? 'LIVE' : 'PAUSED'}
            </span>
          </div>
          <p className="text-xs text-slate-400 flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-slate-500 shrink-0" />
            <span>
              {[
                space.property?.address_line1,
                space.property?.address_line2,
                space.property?.area,
                space.property?.city,
                space.property?.postal_code,
              ]
                .filter(Boolean)
                .join(', ') || 'Location set on map'}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/parking/${space.id}`}
            target="_blank"
            className="px-3.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold flex items-center gap-1.5"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>Public Page</span>
          </Link>
          <button
            type="button"
            disabled={busy === 'toggle'}
            onClick={handleToggleActive}
            className={`px-4 py-2 rounded-xl text-xs font-bold border flex items-center gap-1.5 ${
              space.is_active
                ? 'bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border-rose-500/40'
                : 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500'
            }`}
          >
            <Power className="w-3.5 h-3.5" />
            <span>{space.is_active ? 'Suspend Space' : 'Activate & Publish'}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl text-xs font-semibold flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
              : 'bg-rose-950/60 border-rose-800 text-rose-300'
          }`}
        >
          {feedback.type === 'success' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3.5">
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Bookings on Space</span>
          <p className="text-xl font-black text-white font-mono mt-1">{bookings.length}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Gross Revenue</span>
          <p className="text-xl font-black text-white font-mono mt-1">₹{totalGross.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Admin Commission Earned</span>
          <p className="text-xl font-black text-purple-300 font-mono mt-1">₹{totalAdminCommission.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Owner Net Payable</span>
          <p className="text-xl font-black text-emerald-300 font-mono mt-1">₹{totalHostEarned.toFixed(2)}</p>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
          <span className="text-[11px] text-slate-400">Space Availability</span>
          <p className="text-sm font-black text-cyan-300 uppercase mt-2">
            {space.admin_availability_override === 'force_closed'
              ? 'ADMIN FORCE CLOSED'
              : space.availability_status || 'OPEN'}
          </p>
        </div>
      </div>

      {/* Photos + Specs + Unmasked Owner Details */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 text-xs">
        {/* Photos & Space Spec */}
        <div className="lg:col-span-2 bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Car className="w-4 h-4 text-purple-400" />
            <span>Space Details, Photos &amp; Verification</span>
          </h2>

          {photos.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {photos.map((ph, idx) => (
                <img
                  key={ph.id || idx}
                  src={ph.storage_path}
                  alt={space.title}
                  className="w-full h-24 object-cover rounded-xl border border-slate-800"
                />
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-950 p-4 rounded-xl border border-slate-800">
            <div>
              <span className="text-[10px] text-slate-500 block">Slot Identifier</span>
              <span className="font-mono font-bold text-white">{space.identifier}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">Parking Type</span>
              <span className="text-white capitalize">{space.parking_type.replace(/_/g, ' ')}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">EV Charging</span>
              <span className="text-emerald-300 font-semibold">{space.has_ev_charging ? 'Available' : 'No'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">Vehicle Types</span>
              <span className="text-slate-200">{(space.vehicle_types || []).join(', ') || 'All cars'}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">Schedule Mode</span>
              <span className="text-cyan-300">{space.availability_schedule_mode || 'every_day'} ({space.availability_timezone || 'Asia/Kolkata'})</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 block">Coordinates</span>
              <span className="font-mono text-slate-300">
                {space.property?.latitude ? `${space.property.latitude}, ${space.property.longitude}` : 'Not set'}
              </span>
            </div>
          </div>

          {/* Admin Verification Controls */}
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
            <input
              type="text"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Optional audit note or rejection reason..."
              className="flex-1 px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            <button
              type="button"
              disabled={busy === 'approved'}
              onClick={() => handleVerifyDecision('approved')}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
            >
              Approve &amp; Go Live
            </button>
            <button
              type="button"
              disabled={busy === 'rejected'}
              onClick={() => handleVerifyDecision('rejected')}
              className="px-4 py-2 rounded-xl bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/30 font-bold"
            >
              Reject Listing
            </button>
          </div>
        </div>

        {/* Full Unmasked Owner Card + Pricing & Commission */}
        <div className="space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Building2 className="w-4 h-4 text-emerald-400" />
                <span>Unmasked Owner Details</span>
              </h3>
              {ownerProfile && (
                <Link href={`/admin/hosts/${ownerProfile.id}`} className="text-emerald-400 font-bold hover:underline">
                  Owner File →
                </Link>
              )}
            </div>
            {ownerProfile ? (
              <div className="space-y-1.5 bg-slate-950 p-3.5 rounded-xl border border-slate-800 font-mono">
                <div className="text-white font-sans font-bold text-sm">{ownerProfile.full_name}</div>
                {ownerProvider?.business_name && (
                  <div className="text-emerald-300 font-sans text-xs">{ownerProvider.business_name}</div>
                )}
                <div className="text-slate-300 text-[11px]">ID: {ownerProvider?.owner_public_id || ownerProfile.id}</div>
                <div className="text-slate-200 text-[11px]">Email: {ownerProfile.email || 'None'}</div>
                <div className="text-slate-200 text-[11px]">Phone: {ownerProfile.phone || 'None'}</div>
                <div className="text-slate-400 text-[10px]">
                  KYC: <span className="uppercase text-emerald-300">{ownerProvider?.verification_status || 'unknown'}</span>
                </div>
              </div>
            ) : (
              <p className="text-slate-500">Owner ID: {space.provider_id}</p>
            )}
          </div>

          <form onSubmit={handleSavePricing} className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Edit3 className="w-4 h-4 text-cyan-400" />
              <span>Rates &amp; Admin Commission Split</span>
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Hourly Rate (₹)</label>
                <input
                  type="number"
                  value={hourlyRate}
                  onChange={(e) => setHourlyRate(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-1">Daily Rate (₹)</label>
                <input
                  type="number"
                  value={dailyRate}
                  onChange={(e) => setDailyRate(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={busy === 'price'}
              className="w-full py-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 text-white font-bold"
            >
              {busy === 'price' ? 'Saving...' : 'Update Listing Rates'}
            </button>

            {ownerProvider && (
              <div className="pt-3 border-t border-slate-800 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-slate-300">
                  <span>Owner Commission %:</span>
                  <span className="font-mono text-purple-300">
                    Admin gets ₹{estHourlyAdminCommission.toFixed(2)} + ₹{estHourlyGst.toFixed(2)} GST / hr
                  </span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="number"
                    min={0}
                    max={50}
                    step={0.5}
                    value={providerCommPct}
                    onChange={(e) => setProviderCommPct(Number(e.target.value))}
                    className="flex-1 px-3 py-1.5 rounded-xl bg-slate-950 border border-slate-800 text-white font-mono"
                  />
                  <button
                    type="button"
                    disabled={busy === 'comm'}
                    onClick={handleSaveCommission}
                    className="px-3 py-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 text-white font-bold"
                  >
                    Set Comm %
                  </button>
                </div>
              </div>
            )}
          </form>
        </div>
      </div>

      {/* Availability Rules, Blocks & Admin Override */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-4 text-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Calendar className="w-4 h-4 text-purple-400" />
            <span>Availability Schedule, Blocks &amp; Admin Emergency Override</span>
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2">
            <div className="font-bold text-slate-200">Weekly Schedule ({weeklyRules.length} rules)</div>
            {weeklyRules.length === 0 ? (
              <p className="text-slate-500">Default every-day schedule active.</p>
            ) : (
              weeklyRules.map((r) => (
                <div key={r.id} className="flex justify-between font-mono text-[11px] text-slate-300">
                  <span>{DAY_NAMES[r.day_of_week] || r.day_of_week}</span>
                  <span>{r.is_enabled ? `${r.start_time}–${r.end_time}` : 'CLOSED'}</span>
                </div>
              ))
            )}
          </div>

          <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2">
            <div className="font-bold text-slate-200">Owner Manual Blocks ({blocks.length})</div>
            {blocks.length === 0 ? (
              <p className="text-slate-500">No active manual date blocks.</p>
            ) : (
              blocks.slice(0, 6).map((b) => (
                <div key={b.id} className="text-[11px] text-slate-300 border-b border-slate-800/60 pb-1">
                  <div>{new Date(b.start_time).toLocaleDateString('en-IN')} → {new Date(b.end_time).toLocaleDateString('en-IN')}</div>
                  <div className="text-slate-500">{b.reason || 'Owner block'}</div>
                </div>
              ))
            )}
          </div>

          <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 space-y-2">
            <div className="font-bold text-slate-200">Emergency Availability Override</div>
            <input
              type="text"
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Audit reason (min 3 chars)..."
              className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-700 text-white"
            />
            {space.admin_availability_override !== 'force_closed' ? (
              <button
                type="button"
                disabled={busy === 'avail'}
                onClick={() => handleForceAvailability('force_closed')}
                className="w-full py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold"
              >
                Force-Close Availability
              </button>
            ) : (
              <button
                type="button"
                disabled={busy === 'avail'}
                onClick={() => handleForceAvailability('none')}
                className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold"
              >
                Clear Admin Force-Close
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Driver Bookings on this Space (Full Unmasked Driver Details) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3 text-xs">
        <h2 className="text-sm font-bold text-white flex items-center gap-2">
          <Clock className="w-4 h-4 text-cyan-400" />
          <span>Driver Reservations &amp; Overstays on this Space ({bookings.length})</span>
        </h2>

        {bookings.length === 0 ? (
          <p className="text-slate-500">No bookings recorded for this parking space yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] font-mono border-b border-slate-800">
                <tr>
                  <th className="p-3">Booking Ref</th>
                  <th className="p-3">Driver (Full Unmasked)</th>
                  <th className="p-3">Window</th>
                  <th className="p-3">Status / Checkout</th>
                  <th className="p-3 text-right">Total</th>
                  <th className="p-3 text-right">Admin Comm</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {bookings.map((b) => (
                  <tr key={b.id} className="hover:bg-slate-800/30">
                    <td className="p-3 font-mono font-bold text-cyan-300">{b.booking_reference}</td>
                    <td className="p-3">
                      <Link href={`/admin/users/${b.customer_id}`} className="font-bold text-white hover:text-cyan-300">
                        {b.customer?.full_name || b.customer_public_id || b.customer_id}
                      </Link>
                      <div className="font-mono text-[10px] text-slate-300">
                        {b.customer?.email || 'No email'} • {b.customer?.phone || 'No phone'}
                      </div>
                    </td>
                    <td className="p-3 text-[11px] text-slate-300">
                      {new Date(b.start_time).toLocaleString('en-IN')} → {new Date(b.end_time).toLocaleString('en-IN')}
                    </td>
                    <td className="p-3">
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-800 text-slate-200">
                        {b.status}
                      </span>
                      {b.checkout_status && (
                        <span className="ml-1 text-[10px] font-mono text-purple-300">{b.checkout_status}</span>
                      )}
                    </td>
                    <td className="p-3 text-right font-mono font-bold text-white">₹{Number(b.total_amount).toFixed(2)}</td>
                    <td className="p-3 text-right font-mono text-purple-300">
                      ₹{(Number(b.platform_fee || 0) + Number(b.tax_amount || 0)).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Reviews & Audit Logs */}
      {(reviews.length > 0 || relatedTickets.length > 0 || availabilityLogs.length > 0 || auditLogs.length > 0) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Star className="w-4 h-4 text-amber-400" />
              <span>Reviews ({reviews.length}) &amp; Issues ({relatedTickets.length})</span>
            </h3>
            {reviews.map((r) => (
              <div key={r.id} className="p-3 rounded-xl bg-slate-950 border border-slate-800">
                <div className="font-bold text-amber-300">{r.rating} ★ — {r.customer?.full_name || r.customer_id}</div>
                <p className="text-slate-300 mt-0.5">{r.comment}</p>
              </div>
            ))}
            {relatedTickets.map((t) => (
              <div key={t.id} className="p-3 rounded-xl bg-slate-950 border border-rose-900/40">
                <div className="font-mono font-bold text-rose-300">{t.ticket_number} • {t.status}</div>
                <div className="text-white font-semibold">{t.subject}</div>
              </div>
            ))}
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-5 space-y-3">
            <h3 className="text-sm font-bold text-white">Space Audit &amp; Availability History</h3>
            <div className="space-y-2 max-h-60 overflow-y-auto">
              {availabilityLogs.map((l) => (
                <div key={l.id} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <span className="font-mono font-bold text-purple-300">{l.action_type}</span>
                  <div className="text-slate-300">
                    {l.reason || `${JSON.stringify(l.previous_state || {})} -> ${JSON.stringify(l.new_state || {})}`}
                  </div>
                </div>
              ))}
              {auditLogs.map((l) => (
                <div key={l.id} className="p-2.5 rounded-xl bg-slate-950 border border-slate-800">
                  <span className="font-mono font-bold text-cyan-300">{l.action}</span>
                  <div className="text-slate-300">{l.details}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
