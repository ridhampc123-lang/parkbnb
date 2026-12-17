'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  Booking,
  BookingExtension,
  BookingStatusHistoryEntry,
  CheckoutLifecycleStatus,
  NotificationEvent,
  OccupancyConfirmation,
  OccupancyStatus,
} from '@/types/database';
import { forceCompleteBookingAction, adminCancelBookingAction } from '@/server/actions/admin-actions';
import {
  filterConfirmedBookings,
  isBookingPaymentConfirmed,
} from '@/lib/booking/payment-visibility';
import {
  getBookingLifecycleTimelineAction,
  adminResolveOverstayAction,
} from '@/server/actions/overstay-actions';
import {
  Calendar,
  Search,
  Filter,
  Car,
  CheckCircle2,
  XCircle,
  Clock,
  MapPin,
  QrCode,
  X,
  AlertCircle,
  IndianRupee,
  ShieldCheck,
  Check
} from 'lucide-react';

interface AdminEnrichedBooking extends Booking {
  ownerName?: string | null;
  ownerEmail?: string | null;
  ownerPhone?: string | null;
}

export function BookingsClient({
  initialBookings,
  initialExtensions = [],
  initialFailedNotifications = [],
}: {
  initialBookings: AdminEnrichedBooking[];
  initialExtensions?: BookingExtension[];
  initialFailedNotifications?: NotificationEvent[];
}) {
  const [bookings, setBookings] = useState<AdminEnrichedBooking[]>(() => filterConfirmedBookings(initialBookings));

  useEffect(() => {
    setBookings(filterConfirmedBookings(initialBookings));
  }, [initialBookings]);

  useEffect(() => {
    return subscribePortalRealtimeEvents((evt) => {
      if (evt.domain !== 'booking' && evt.domain !== 'cancellation') return;
      if (evt.bookingId && evt.patch) {
        setBookings((prev) =>
          filterConfirmedBookings(
            prev.map((b) => (b.id === evt.bookingId ? ({ ...b, ...evt.patch } as AdminEnrichedBooking) : b))
          )
        );
      }
      if (evt.bookingId) {
        fetch(`/api/realtime/booking/${evt.bookingId}`, { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data?.success && data.booking) {
              if (!isBookingPaymentConfirmed(data.booking)) {
                setBookings((prev) => prev.filter((b) => b.id !== data.booking.id));
                return;
              }
              setBookings((prev) => {
                const exists = prev.some((b) => b.id === data.booking.id);
                return exists
                  ? prev.map((b) => (b.id === data.booking.id ? data.booking : b))
                  : [data.booking, ...prev];
              });
            }
          })
          .catch(() => {});
      }
    }, ['booking', 'cancellation']);
  }, []);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [selectedBooking, setSelectedBooking] = useState<AdminEnrichedBooking | null>(null);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [cancelModalBooking, setCancelModalBooking] = useState<AdminEnrichedBooking | null>(null);
  const [cancelReason, setCancelReason] = useState('Administrative operational cancellation and full refund');
  const [feedback, setFeedback] = useState<string | null>(null);

  // Admin Overstay Timeline & Resolution Inspector
  const [timelineBooking, setTimelineBooking] = useState<AdminEnrichedBooking | null>(null);
  const [timelineLoading, setTimelineLoading] = useState(false);
  const [timelineData, setTimelineData] = useState<{
    extensions: BookingExtension[];
    statusHistory: BookingStatusHistoryEntry[];
    notifications: NotificationEvent[];
    occupancyConfirmations: OccupancyConfirmation[];
  } | null>(null);
  const [resolveCheckoutStatus, setResolveCheckoutStatus] = useState<CheckoutLifecycleStatus>('CHECKOUT_COMPLETED');
  const [resolveOccupancyStatus, setResolveOccupancyStatus] = useState<OccupancyStatus>('vacant_confirmed');
  const [resolveReason, setResolveReason] = useState('');
  const [resolveEvidence, setResolveEvidence] = useState('');
  const [resolving, setResolving] = useState(false);

  const nowMs = Date.now();
  const isUpcomingCheckout = (b: Booking) => {
    if (b.status !== 'active' && b.status !== 'confirmed') return false;
    if (b.occupancy_status === 'vacant_confirmed' || b.checkout_status === 'CHECKOUT_COMPLETED') return false;
    const endMs = new Date(b.end_time).getTime();
    return endMs > nowMs && endMs - nowMs <= 30 * 60_000;
  };
  const isOverdueUnconfirmed = (b: Booking) =>
    b.checkout_status === 'OVERDUE_UNCONFIRMED' ||
    b.occupancy_status === 'departure_unconfirmed' ||
    b.checkout_status === 'DEPARTURE_DECLARED';
  const isOverstayConfirmed = (b: Booking) =>
    b.checkout_status === 'OVERSTAY_CONFIRMED' || b.occupancy_status === 'overstay_confirmed';

  async function openTimelineModal(b: AdminEnrichedBooking) {
    setTimelineBooking(b);
    setTimelineLoading(true);
    setTimelineData(null);
    setResolveReason('');
    setResolveEvidence('');
    const res = await getBookingLifecycleTimelineAction(b.id);
    setTimelineLoading(false);
    if (res && !res.error) {
      setTimelineData({
        extensions: res.extensions || [],
        statusHistory: res.statusHistory || [],
        notifications: res.notifications || [],
        occupancyConfirmations: res.occupancyConfirmations || [],
      });
    }
  }

  async function handleAdminResolveOverstay() {
    if (!timelineBooking) return;
    if (!resolveReason.trim() || resolveReason.trim().length < 5) {
      alert('Audit reason (minimum 5 characters) is mandatory for status changes.');
      return;
    }

    setResolving(true);
    const res = await adminResolveOverstayAction({
      bookingId: timelineBooking.id,
      newCheckoutStatus: resolveCheckoutStatus,
      newOccupancyStatus: resolveOccupancyStatus,
      reason: resolveReason.trim(),
      evidenceNote: resolveEvidence.trim() || undefined,
    });
    setResolving(false);

    if (res.error) {
      alert(res.error);
      return;
    }

    if (res.booking) {
      const mergedBooking: AdminEnrichedBooking = { ...timelineBooking, ...res.booking };
      setBookings((prev) => prev.map((b) => (b.id === timelineBooking.id ? { ...b, ...res.booking! } : b)));
      setTimelineBooking(mergedBooking);
      setFeedback(`Audited resolution applied to ${res.booking.booking_reference}: ${resolveCheckoutStatus}.`);
      await openTimelineModal(mergedBooking);
    }
  }

  const filtered = bookings.filter(b => {
    const q = search.toLowerCase();
    const matchesSearch =
      b.booking_reference.toLowerCase().includes(q) ||
      (b.customer_public_id && b.customer_public_id.toLowerCase().includes(q)) ||
      (b.owner_public_id && b.owner_public_id.toLowerCase().includes(q)) ||
      (b.customer?.full_name && b.customer.full_name.toLowerCase().includes(q)) ||
      (b.vehicle?.registration_number && b.vehicle.registration_number.toLowerCase().includes(q)) ||
      (b.space?.title && b.space.title.toLowerCase().includes(q)) ||
      (b.space?.property?.area && b.space.property.area.toLowerCase().includes(q));

    const matchesStatus =
      statusFilter === 'all' ||
      (statusFilter === 'upcoming_checkout' && isUpcomingCheckout(b)) ||
      (statusFilter === 'overdue' && isOverdueUnconfirmed(b)) ||
      (statusFilter === 'overstay' && isOverstayConfirmed(b)) ||
      (statusFilter === 'disputed' && (b.status === 'disputed' || b.checkout_status === 'DISPUTED')) ||
      (statusFilter === 'active' && (b.status === 'confirmed' || b.status === 'active')) ||
      (statusFilter === 'completed' && b.status === 'completed') ||
      (statusFilter === 'cancelled' && b.status.includes('cancelled'));

    return matchesSearch && matchesStatus;
  });

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter]);

  const paginatedBookings = useMemo(
    () => paginateItems(filtered, page, pageSize),
    [filtered, page, pageSize]
  );

  const handleForceComplete = async (booking: Booking) => {
    if (!confirm(`Force complete booking ${booking.booking_reference}? This will mark check-out and free the parking space.`)) {
      return;
    }

    setActionLoadingId(booking.id);
    setFeedback(null);

    const res = await forceCompleteBookingAction({
      bookingId: booking.id,
      reason: 'Admin manual gate check-out validation',
    });

    setActionLoadingId(null);

    if (res.success) {
      setBookings(prev =>
        prev.map(b => (b.id === booking.id ? { ...b, status: 'completed' } : b))
      );
      setFeedback(`Booking ${booking.booking_reference} marked completed and space released.`);
      if (selectedBooking?.id === booking.id) {
        setSelectedBooking(prev => (prev ? { ...prev, status: 'completed' } : null));
      }
    } else {
      alert(res.error || 'Failed to complete booking');
    }
  };

  const handleCancelAndRefund = async () => {
    if (!cancelModalBooking) return;

    setActionLoadingId(cancelModalBooking.id);
    setFeedback(null);

    const res = await adminCancelBookingAction({
      bookingId: cancelModalBooking.id,
      refundReason: cancelReason,
    });

    setActionLoadingId(null);

    if (res.success) {
      setBookings(prev =>
        prev.map(b => (b.id === cancelModalBooking.id ? { ...b, status: 'cancelled_by_admin' } : b))
      );
      setFeedback(`Booking ${cancelModalBooking.booking_reference} cancelled and 100% refund posted to ledger.`);
      setCancelModalBooking(null);
      if (selectedBooking?.id === cancelModalBooking.id) {
        setSelectedBooking(prev => (prev ? { ...prev, status: 'cancelled_by_admin' } : null));
      }
    } else {
      alert(res.error || 'Failed to cancel booking');
    }
  };

  return (
    <div className="space-y-6 max-w-7xl">
      {/* Title */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            Operational Manifest
          </span>
          <h1 className="text-2xl font-black text-white mt-1">Driver Manifest &amp; Reservations</h1>
          <p className="text-xs text-slate-400 mt-1">
            Real-time telemetry of all driver bookings, full unmasked customer &amp; owner contacts, overstay checks, and commission splits.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs font-mono text-blue-400 bg-blue-500/10 border border-blue-500/20 px-3 py-1 rounded-full font-semibold">
            {bookings.length} Total Reservations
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

      {/* Search & Filter */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
            <Search className="w-4 h-4" />
          </div>
          <input
            type="text"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by reference (PB-AHM-...), driver, vehicle plate, or spot..."
            className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500 transition-colors"
          />
        </div>

        <div className="flex items-center gap-2 overflow-x-auto">
          <Filter className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <div className="flex flex-wrap rounded-lg bg-slate-950 border border-slate-800 p-0.5 text-xs font-semibold gap-1">
            {[
              { id: 'all', label: `All (${bookings.length})` },
              { id: 'upcoming_checkout', label: `Checkouts ≤30m (${bookings.filter(isUpcomingCheckout).length})` },
              { id: 'overdue', label: `Unconfirmed/Overdue (${bookings.filter(isOverdueUnconfirmed).length})` },
              { id: 'overstay', label: `Overstay (${bookings.filter(isOverstayConfirmed).length})` },
              { id: 'disputed', label: `Disputed (${bookings.filter((b) => b.status === 'disputed' || b.checkout_status === 'DISPUTED').length})` },
              { id: 'active', label: `Active (${bookings.filter(b => b.status === 'confirmed' || b.status === 'active').length})` },
              { id: 'completed', label: `Completed (${bookings.filter(b => b.status === 'completed').length})` },
              { id: 'cancelled', label: `Cancelled (${bookings.filter(b => b.status.includes('cancelled')).length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setStatusFilter(tab.id)}
                className={`px-2.5 py-1 rounded-md transition-colors ${
                  statusFilter === tab.id ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Overstay Operations Alert Strip */}
      {(initialExtensions.some((e) => e.status === 'payment_failed') || initialFailedNotifications.length > 0) && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span>
            Operational Telemetry: {initialExtensions.length} extension(s) recorded •{' '}
            {initialExtensions.filter((e) => e.status === 'payment_failed').length} failed extension payment(s) •{' '}
            {initialFailedNotifications.length} external notification delivery issue(s)
          </span>
        </div>
      )}

      {/* Manifest Table */}
      <div className="bg-slate-900 rounded-2xl border border-slate-800 overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-950 border-b border-slate-800 text-slate-400 font-mono font-semibold uppercase text-[10px] tracking-wider">
              <tr>
                <th className="py-3.5 px-4">Booking Ref</th>
                <th className="py-3.5 px-4">Customer & Vehicle</th>
                <th className="py-3.5 px-4">Parking Spot</th>
                <th className="py-3.5 px-4">Duration Window</th>
                <th className="py-3.5 px-4 text-center">Status</th>
                <th className="py-3.5 px-4 text-right">Gross Total</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80 font-medium text-slate-300">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-500">
                    <Calendar className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    <p className="font-semibold text-slate-400">No reservations found matching your filters.</p>
                  </td>
                </tr>
              ) : (
                paginatedBookings.items.map(b => {
                  const isLive = b.status === 'confirmed' || b.status === 'active';

                  return (
                    <tr key={b.id} className="hover:bg-slate-800/40 transition-colors">
                      {/* Booking Ref */}
                      <td className="py-3.5 px-4 font-mono font-bold text-accent">
                        {b.booking_reference}
                      </td>

                      {/* Customer & Vehicle (Unmasked for Admin) */}
                      <td className="py-3.5 px-4">
                        <Link
                          href={`/admin/users/${b.customer_id}`}
                          className="font-semibold text-white hover:text-cyan-300 transition-colors"
                        >
                          {b.customer?.full_name || 'Driver'}
                        </Link>
                        {(b.customer?.email || b.customer?.phone) && (
                          <div className="text-[10px] font-mono text-slate-300 mt-0.5">
                            {[b.customer?.email, b.customer?.phone].filter(Boolean).join(' • ')}
                          </div>
                        )}
                        <p className="font-mono text-indigo-400 font-bold flex items-center gap-1 text-[11px] mt-0.5">
                          <Car className="w-3 h-3" />
                          <span>{b.vehicle?.registration_number || 'N/A'}</span>
                        </p>
                      </td>

                      {/* Parking Spot & Owner */}
                      <td className="py-3.5 px-4">
                        <Link
                          href={`/admin/listings/${b.space_id}`}
                          className="font-semibold text-slate-200 hover:text-purple-300 transition-colors"
                        >
                          {b.space?.title || b.space?.identifier || 'Reserved Slot'}
                        </Link>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          Owner:{' '}
                          <Link href={`/admin/hosts/${b.provider_id}`} className="text-emerald-300 hover:underline">
                            {b.ownerName || b.owner_public_id || b.provider_id}
                          </Link>
                          {b.ownerPhone ? ` • ${b.ownerPhone}` : ''}
                        </div>
                        <p className="text-[11px] text-slate-400 flex items-center gap-1">
                          <MapPin className="w-2.5 h-2.5 text-slate-500" />
                          <span>{b.space?.property?.area || 'Ahmedabad'}</span>
                        </p>
                      </td>

                      {/* Duration */}
                      <td className="py-3.5 px-4 text-slate-300">
                        <p>{new Date(b.start_time).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' })}</p>
                        <p className="text-[10px] text-slate-500 font-mono">
                          {new Date(b.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - {new Date(b.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} ({b.total_hours}h)
                        </p>
                      </td>

                      {/* Status */}
                      <td className="py-3.5 px-4 text-center">
                        <span className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                          b.status === 'confirmed' || b.status === 'active'
                            ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                            : b.status === 'completed'
                            ? 'bg-blue-500/20 text-blue-300 border border-blue-500/30'
                            : 'bg-rose-500/20 text-rose-300 border border-rose-500/30'
                        }`}>
                          {b.status.replace(/_/g, ' ')}
                        </span>
                      </td>

                      {/* Gross Total */}
                      <td className="py-3.5 px-4 text-right font-mono font-bold text-white">
                        ₹{Number(b.total_amount || 0).toFixed(2)}
                      </td>

                      {/* Actions */}
                      <td className="py-3.5 px-4 text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            onClick={() => setSelectedBooking(b)}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold transition-colors"
                          >
                            Pass
                          </button>

                          <button
                            type="button"
                            onClick={() => openTimelineModal(b)}
                            className="px-2.5 py-1 rounded-lg bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-500/30 text-[11px] font-semibold transition-colors"
                          >
                            Timeline & Overstay
                          </button>

                          {isLive && (
                            <>
                              <button
                                onClick={() => handleForceComplete(b)}
                                disabled={actionLoadingId === b.id}
                                title="Force Complete & Release Slot"
                                className="px-2 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30 text-[11px] font-semibold transition-colors"
                              >
                                Check-out
                              </button>

                              <button
                                onClick={() => {
                                  setCancelModalBooking(b);
                                  setCancelReason('Operational administrative cancellation and refund');
                                }}
                                title="Admin Cancel & Refund"
                                className="px-2 py-1 rounded-lg bg-rose-600/20 hover:bg-rose-600/30 text-rose-300 border border-rose-500/30 text-[11px] font-semibold transition-colors"
                              >
                                Refund
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <PaginationControls
        currentPage={paginatedBookings.page}
        totalItems={paginatedBookings.totalItems}
        pageSize={paginatedBookings.pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        itemLabel="bookings"
        tone="dark"
      />

      {/* Admin Overstay Timeline & Manual Resolution Modal */}
      {timelineBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-2xl max-h-[88vh] overflow-y-auto shadow-2xl p-6 space-y-5 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-bold text-white">
                  Booking Timeline & Overstay Intervention: {timelineBooking.booking_reference}
                </h3>
                <p className="text-slate-300 text-[11px] mt-0.5 font-mono">
                  Driver: {timelineBooking.customer?.full_name || timelineBooking.customer_public_id || 'Driver'} ({timelineBooking.customer?.email || 'No email'} • {timelineBooking.customer?.phone || 'No phone'}) | Owner: {timelineBooking.ownerName || timelineBooking.owner_public_id || 'Owner'} ({timelineBooking.ownerPhone || timelineBooking.ownerEmail || 'No contact'}) | Checkout: {timelineBooking.checkout_status || timelineBooking.status} ({timelineBooking.occupancy_status || 'reserved'})
                </p>
              </div>
              <button onClick={() => setTimelineBooking(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {timelineLoading ? (
              <div className="py-10 text-center text-slate-400">Loading timeline, extensions, and notification logs...</div>
            ) : timelineData ? (
              <div className="space-y-4">
                {/* Audited Intervention Form */}
                <div className="p-4 rounded-xl bg-slate-950 border border-slate-800 space-y-3">
                  <div className="font-bold text-white">Manual Operational Resolution (Audit Logged)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-400 mb-1">Target Checkout Lifecycle</label>
                      <select
                        value={resolveCheckoutStatus}
                        onChange={(e) => setResolveCheckoutStatus(e.target.value as CheckoutLifecycleStatus)}
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white"
                      >
                        <option value="CHECKOUT_COMPLETED">CHECKOUT_COMPLETED (Confirm Vacant & Close)</option>
                        <option value="OVERSTAY_CONFIRMED">OVERSTAY_CONFIRMED (Block Space)</option>
                        <option value="OVERDUE_UNCONFIRMED">OVERDUE_UNCONFIRMED</option>
                        <option value="DISPUTED">DISPUTED (Hold for Dispute Review)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-400 mb-1">Target Physical Occupancy</label>
                      <select
                        value={resolveOccupancyStatus}
                        onChange={(e) => setResolveOccupancyStatus(e.target.value as OccupancyStatus)}
                        className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white"
                      >
                        <option value="vacant_confirmed">vacant_confirmed (Release Slot)</option>
                        <option value="overstay_confirmed">overstay_confirmed (Keep Blocked)</option>
                        <option value="departure_unconfirmed">departure_unconfirmed</option>
                      </select>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={resolveReason}
                    onChange={(e) => setResolveReason(e.target.value)}
                    placeholder="Mandatory audit reason (min 5 chars)..."
                    className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white"
                  />
                  <input
                    type="text"
                    value={resolveEvidence}
                    onChange={(e) => setResolveEvidence(e.target.value)}
                    placeholder="Supporting evidence note (e.g. Gate CCTV / owner confirmation call)..."
                    className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white"
                  />
                  <button
                    type="button"
                    disabled={resolving}
                    onClick={handleAdminResolveOverstay}
                    className="px-4 py-2 rounded-lg bg-purple-600 hover:bg-purple-500 text-white font-bold"
                  >
                    {resolving ? 'Applying Audited Resolution...' : 'Apply Audited Status Correction'}
                  </button>
                </div>

                {/* Extensions & Payment Records */}
                <div className="space-y-1.5">
                  <div className="font-bold text-slate-300 uppercase text-[11px]">
                    Extension Requests ({timelineData.extensions.length})
                  </div>
                  {timelineData.extensions.length === 0 ? (
                    <p className="text-slate-500">No extension requests recorded.</p>
                  ) : (
                    timelineData.extensions.map((ext) => (
                      <div key={ext.id} className="p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex justify-between">
                        <div>
                          <span className="font-bold text-white">+{ext.additional_minutes}m ({ext.status})</span>
                          {ext.rejection_reason && <span className="text-rose-300 ml-2">{ext.rejection_reason}</span>}
                        </div>
                        <span className="font-mono text-emerald-400">₹{Number(ext.total_amount || 0).toFixed(2)}</span>
                      </div>
                    ))
                  )}
                </div>

                {/* Status History */}
                <div className="space-y-1.5">
                  <div className="font-bold text-slate-300 uppercase text-[11px]">
                    Lifecycle Transition Audit ({timelineData.statusHistory.length})
                  </div>
                  {timelineData.statusHistory.map((h) => (
                    <div key={h.id} className="p-2 rounded-lg bg-slate-950 border border-slate-800 flex justify-between gap-2">
                      <div>
                        <span className="text-purple-300 font-bold">{h.new_checkout_status || h.new_status}</span>
                        <span className="text-slate-400 ml-2">by {h.actor_role}: {h.reason}</span>
                      </div>
                      <span className="text-slate-500 font-mono text-[10px] shrink-0">
                        {new Date(h.created_at).toLocaleString()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* Gate Pass & QR Code Inspector Modal */}
      {selectedBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md shadow-2xl p-6 space-y-5 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <QrCode className="w-5 h-5 text-accent" />
                <h3 className="text-base font-bold text-white">Gate Clearance Manifest</h3>
              </div>
              <button onClick={() => setSelectedBooking(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Clearance Pass Card */}
            <div className="p-4 bg-slate-950 border border-slate-800 rounded-2xl space-y-4">
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-semibold">Clearance Reference</span>
                  <p className="font-mono font-extrabold text-white text-base">{selectedBooking.booking_reference}</p>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 text-[10px] font-bold uppercase font-mono">
                  {selectedBooking.status}
                </span>
              </div>

              <div className="space-y-2 text-slate-300">
                <div className="flex justify-between">
                  <span className="text-slate-500">Driver Name</span>
                  <span className="font-semibold text-white">{selectedBooking.customer?.full_name || 'Driver'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Driver Email</span>
                  <span className="font-mono text-slate-400">{selectedBooking.customer?.email}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Vehicle Registration</span>
                  <span className="font-mono font-bold text-accent">{selectedBooking.vehicle?.registration_number || 'GJ-01-XX-0000'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Spot Identifier</span>
                  <span className="font-bold text-white">{selectedBooking.space?.identifier}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Area</span>
                  <span>{selectedBooking.space?.property?.area}</span>
                </div>
                <div className="flex justify-between border-t border-slate-800 pt-2 font-mono">
                  <span className="text-slate-400">Total Paid</span>
                  <span className="font-bold text-emerald-400">₹{Number(selectedBooking.total_amount || 0).toFixed(2)}</span>
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                onClick={() => setSelectedBooking(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold transition-colors"
              >
                Close Pass
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel & Refund Modal */}
      {cancelModalBooking && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-md shadow-2xl p-6 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <XCircle className="w-5 h-5 text-rose-400" />
                <h3 className="text-base font-bold text-white">Cancel & Full Refund</h3>
              </div>
              <button onClick={() => setCancelModalBooking(null)} className="text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-slate-300">
              You are about to cancel reservation <span className="font-mono font-bold text-accent">{cancelModalBooking.booking_reference}</span>. A 100% refund of <span className="font-mono font-bold text-emerald-400">₹{Number(cancelModalBooking.total_amount || 0).toFixed(2)}</span> will be automatically issued and posted to the double-entry financial ledger.
            </p>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Reason for Cancellation</label>
              <textarea
                rows={3}
                value={cancelReason}
                onChange={e => setCancelReason(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-white text-xs focus:outline-none focus:border-rose-500"
              />
            </div>

            <div className="pt-2 flex justify-end gap-2">
              <button
                onClick={() => setCancelModalBooking(null)}
                className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-semibold"
              >
                Abort
              </button>
              <button
                onClick={handleCancelAndRefund}
                disabled={actionLoadingId === cancelModalBooking.id}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white font-bold transition-colors"
              >
                Confirm Full Refund
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

