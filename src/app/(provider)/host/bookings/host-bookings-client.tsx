'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import { Booking, BookingExtension, CancellationRequest, OwnerRestrictionStatus } from '@/types/database';
import {
  hostCheckInAction,
  hostCheckOutAction,
  hostReportOverstayAction,
  hostSendEmergencyNoticeAction
} from '@/server/actions/host-actions';
import {
  ownerConfirmOccupancyAction,
  escalateOverstayDisputeAction,
} from '@/server/actions/overstay-actions';
import { submitOwnerUnavailableRequestAction } from '@/server/actions/cancellation-actions';
import {
  evaluateCheckInWindow,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';
import {
  filterConfirmedBookings,
  isBookingPaymentConfirmed,
} from '@/lib/booking/payment-visibility';
import {
  Car,
  Clock,
  CheckCircle2,
  Shield,
  Lock,
  AlertCircle,
  Search,
  Filter,
  Check,
  LogOut,
  AlertTriangle,
  Send,
  Zap,
  Loader2,
  X,
  PhoneCall,
  Calendar,
  IndianRupee,
  ShieldCheck,
  Eye,
  MessageSquare
} from 'lucide-react';
import Link from 'next/link';
import dynamic from 'next/dynamic';

const BookingChatPanel = dynamic(
  () => import('@/components/messages/booking-chat-panel').then((m) => m.BookingChatPanel),
  { ssr: false }
);

export function HostBookingsClient({
  bookings: initialBookings,
  initialExtensions = [],
  initialCancellationRequests = [],
  ownerStats,
}: {
  bookings: Booking[];
  initialExtensions?: BookingExtension[];
  initialCancellationRequests?: CancellationRequest[];
  ownerStats?: {
    totalBookings: number;
    totalOwnerReports: number;
    approvedOwnerCancellations: number;
    ownerCancellationRate: number;
    restrictionStatus: OwnerRestrictionStatus;
    restrictionReason?: string | null;
  };
}) {
  const router = useRouter();
  const [bookings, setBookings] = useState<Booking[]>(() => filterConfirmedBookings(initialBookings));

  useEffect(() => {
    setBookings(filterConfirmedBookings(initialBookings));
  }, [initialBookings]);

  useEffect(() => {
    return subscribePortalRealtimeEvents((evt) => {
      if (evt.domain !== 'booking' && evt.domain !== 'cancellation') return;
      if (evt.bookingId && evt.patch) {
        setBookings((prev) =>
          filterConfirmedBookings(
            prev.map((b) => (b.id === evt.bookingId ? ({ ...b, ...evt.patch } as Booking) : b))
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

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<
    'all' | 'confirmed' | 'active' | 'upcoming_checkout' | 'overdue' | 'completed'
  >('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  // Modals & Active Action
  const [selectedBooking, setSelectedBooking] = useState<Booking | null>(null);
  const [overstayBooking, setOverstayBooking] = useState<Booking | null>(null);
  const [overstayNotes, setOverstayNotes] = useState('');
  const [emergencyBooking, setEmergencyBooking] = useState<Booking | null>(null);
  const [emergencyMessage, setEmergencyMessage] = useState('');
  const [chatBooking, setChatBooking] = useState<Booking | null>(null);
  const [unavailableBooking, setUnavailableBooking] = useState<Booking | null>(null);
  const [unavailableReason, setUnavailableReason] = useState('Emergency bay maintenance / physical damage');
  const [unavailableDescription, setUnavailableDescription] = useState('');
  const [cancellationRequests, setCancellationRequests] = useState<CancellationRequest[]>(initialCancellationRequests);
  const [actionLoading, setActionLoading] = useState(false);
  const [loadingBookingId, setLoadingBookingId] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const nowMs = Date.now();
  const isUpcomingCheckout = (b: Booking) => {
    if (b.status !== 'active' && b.status !== 'confirmed') return false;
    if (b.occupancy_status === 'vacant_confirmed' || b.checkout_status === 'CHECKOUT_COMPLETED') return false;
    const endMs = new Date(b.end_time).getTime();
    return endMs > nowMs && endMs - nowMs <= 30 * 60_000;
  };
  const isOverdueOrUnconfirmed = (b: Booking) => {
    if (b.occupancy_status === 'vacant_confirmed' || b.checkout_status === 'CHECKOUT_COMPLETED') return false;
    if (b.status === 'cancelled_by_customer' || b.status === 'cancelled_by_provider' || b.status === 'cancelled_by_admin' || b.status === 'expired' || b.status === 'payment_failed') {
      return false;
    }
    const endMs = new Date(b.end_time).getTime();
    return (
      b.checkout_status === 'OVERDUE_UNCONFIRMED' ||
      b.checkout_status === 'OVERSTAY_CONFIRMED' ||
      b.checkout_status === 'DEPARTURE_DECLARED' ||
      b.occupancy_status === 'overstay_confirmed' ||
      b.occupancy_status === 'departure_unconfirmed' ||
      ((b.status === 'active' || b.status === 'confirmed') && nowMs > endMs)
    );
  };

  // Filter Bookings
  const filteredBookings = bookings.filter((b) => {
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchPlate = b.vehicle?.registration_number.toLowerCase().includes(q);
      const matchRef = b.booking_reference.toLowerCase().includes(q);
      const matchCustRef = b.booking_customer_reference?.toLowerCase().includes(q);
      const matchDriverId = b.customer_public_id?.toLowerCase().includes(q);
      const matchSlot = b.space?.identifier.toLowerCase().includes(q);
      const matchName = b.customer_display_name?.toLowerCase().includes(q);
      if (!matchPlate && !matchRef && !matchCustRef && !matchDriverId && !matchSlot && !matchName) return false;
    }

    if (statusFilter === 'upcoming_checkout') {
      return isUpcomingCheckout(b);
    }
    if (statusFilter === 'overdue') {
      return isOverdueOrUnconfirmed(b);
    }
    if (statusFilter !== 'all') {
      if (b.status !== statusFilter) return false;
    }

    return true;
  });

  useEffect(() => {
    setPage(1);
  }, [searchQuery, statusFilter]);

  const paginatedBookings = useMemo(
    () => paginateItems(filteredBookings, page, pageSize),
    [filteredBookings, page, pageSize]
  );

  async function handleRemoteOccupancy(bookingId: string, action: 'vehicle_left' | 'still_parked') {
    const promptMsg =
      action === 'vehicle_left'
        ? 'Confirm remotely that the vehicle has left and the parking bay is physically vacant?'
        : 'Confirm vehicle is still occupying your parking bay? Your listing will remain blocked until vacancy is confirmed.';
    if (!confirm(promptMsg)) return;

    setActionLoading(true);
    setLoadingBookingId(bookingId);
    const res = await ownerConfirmOccupancyAction({
      bookingId,
      action,
      notes:
        action === 'vehicle_left'
          ? 'Owner remotely confirmed space is vacant'
          : 'Owner confirmed vehicle still parked past scheduled checkout',
    });
    setActionLoading(false);
    setLoadingBookingId(null);

    if (res.error) {
      alert(res.error);
    } else {
      if (res.booking) {
        setBookings((prev) => prev.map((b) => (b.id === bookingId ? { ...b, ...res.booking! } : b)));
      }
      setActionSuccess(
        action === 'vehicle_left'
          ? 'Space confirmed physically vacant and availability restored.'
          : 'Overstay confirmed! Conflicting future bookings are blocked and the driver has been notified.'
      );
      setTimeout(() => setActionSuccess(null), 4000);
      router.refresh();
    }
  }

  async function handleEscalateProblem(bookingId: string) {
    const reason = prompt('Describe the parking problem or overstay escalation for ParkBnB Support:');
    if (!reason || reason.trim().length < 5) return;

    setActionLoading(true);
    const res = await escalateOverstayDisputeAction({ bookingId, reason: reason.trim() });
    setActionLoading(false);

    if (res.error) {
      alert(res.error);
    } else {
      setActionSuccess(`Escalation ticket ${res.ticketNumber} opened with ParkBnB Support.`);
      setTimeout(() => setActionSuccess(null), 4000);
      router.refresh();
    }
  }

  // Handle Driver Check-In (Arrival at Gate)
  async function handleCheckIn(bookingId: string) {
    if (!confirm('Confirm driver arrival and grant security gate clearance?')) return;

    setActionLoading(true);
    setLoadingBookingId(bookingId);
    const result = await hostCheckInAction(bookingId);
    setActionLoading(false);
    setLoadingBookingId(null);

    if (result.error) {
      alert(result.error);
    } else {
      if (result.booking) {
        setBookings((prev) => prev.map((b) => (b.id === bookingId ? { ...b, ...result.booking! } : b)));
      }
      setActionSuccess(
        (result as any).alreadyCheckedIn
          ? 'Session was already checked in — synchronized live state.'
          : 'Driver checked in successfully! Gate entry cleared.'
      );
      setTimeout(() => setActionSuccess(null), 3000);
      router.refresh();
    }
  }

  // Handle Driver Check-Out (Departure from Gate)
  async function handleCheckOut(bookingId: string) {
    if (!confirm('Confirm vehicle departure and release parking spot back to available inventory?')) return;

    setActionLoading(true);
    const result = await hostCheckOutAction(bookingId);
    setActionLoading(false);

    if (result.error) {
      alert(result.error);
    } else {
      if (result.booking) {
        setBookings((prev) => prev.map((b) => (b.id === bookingId ? { ...b, ...result.booking! } : b)));
      }
      setActionSuccess('Vehicle departed and parking slot released.');
      setTimeout(() => setActionSuccess(null), 3000);
      router.refresh();
    }
  }

  // Handle Overstay Submission
  async function handleSubmitOverstay(e: React.FormEvent) {
    e.preventDefault();
    if (!overstayBooking) return;

    setActionLoading(true);
    const result = await hostReportOverstayAction({
      bookingId: overstayBooking.id,
      notes: overstayNotes || 'Driver vehicle remained parked beyond booked departure time.',
    });
    setActionLoading(false);

    if (result.error) {
      alert(result.error);
    } else {
      setOverstayBooking(null);
      setOverstayNotes('');
      setActionSuccess('Overstay flagged on driver record.');
      setTimeout(() => setActionSuccess(null), 3000);
      router.refresh();
    }
  }

  // Handle Emergency Message Dispatch
  async function handleSendEmergency(e: React.FormEvent) {
    e.preventDefault();
    if (!emergencyBooking) return;

    setActionLoading(true);
    const result = await hostSendEmergencyNoticeAction({
      bookingId: emergencyBooking.id,
      message: emergencyMessage,
    });
    setActionLoading(false);

    if (result.error) {
      alert(result.error);
    } else {
      setEmergencyBooking(null);
      setEmergencyMessage('');
      setActionSuccess(result.message || 'Emergency message relayed to driver.');
      setTimeout(() => setActionSuccess(null), 3000);
    }
  }

  // Handle Owner "Report Parking Unavailable" Workflow
  async function handleSubmitUnavailable(e: React.FormEvent) {
    e.preventDefault();
    if (!unavailableBooking) return;
    if (!unavailableDescription.trim() || unavailableDescription.trim().length < 5) {
      alert('Please provide detailed information explaining why the parking space cannot be provided.');
      return;
    }

    setActionLoading(true);
    const res = await submitOwnerUnavailableRequestAction({
      bookingId: unavailableBooking.id,
      reason: unavailableReason,
      description: unavailableDescription.trim(),
    });
    setActionLoading(false);

    if (res.error) {
      alert(res.error);
    } else if (res.request) {
      setCancellationRequests((prev) => [res.request!, ...prev]);
      setUnavailableBooking(null);
      setUnavailableDescription('');
      setActionSuccess(
        'Unavailability report submitted. Operations has been alerted and the driver notified. Awaiting admin review.'
      );
      setTimeout(() => setActionSuccess(null), 5000);
      router.refresh();
    }
  }

  const expectedTodayCount = bookings.filter((b) => b.status === 'confirmed').length;
  const currentlyParkedCount = bookings.filter((b) => b.status === 'active').length;
  const upcomingCheckoutCount = bookings.filter(isUpcomingCheckout).length;
  const overdueCount = bookings.filter(isOverdueOrUnconfirmed).length;

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-foreground">Checkout & Overstay Management Manifest</h2>
          <p className="text-xs text-muted-foreground">
            Manage active sessions, upcoming checkouts, overdue vehicles, and remote vacancy confirmations without being on-site.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1.5 px-3 py-1.5 bg-surface-muted rounded-control border border-border text-xs text-muted-foreground">
            <Lock className="w-3.5 h-3.5 text-primary" />
            <span className="font-semibold text-foreground">Customer Privacy Shield Active</span>
          </div>
        </div>
      </div>

      {/* Action Success Toast */}
      {actionSuccess && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-control text-xs flex items-center gap-2 animate-in fade-in">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span className="font-semibold">{actionSuccess}</span>
        </div>
      )}

      {/* Live Telemetry Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-surface p-4 rounded-card border border-border shadow-xs space-y-1">
          <span className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wider">Expected Arrivals</span>
          <div className="text-xl font-black text-emerald-700">{expectedTodayCount}</div>
          <span className="text-[10px] text-emerald-700 font-semibold">Confirmed reservations</span>
        </div>

        <div className="bg-surface p-4 rounded-card border border-border shadow-xs space-y-1">
          <span className="text-[10px] font-semibold text-blue-700 uppercase tracking-wider">Currently Parked</span>
          <div className="text-xl font-black text-blue-700">{currentlyParkedCount}</div>
          <span className="text-[10px] text-blue-700 font-semibold">Active in your bays</span>
        </div>

        <div className="bg-surface p-4 rounded-card border border-border shadow-xs space-y-1">
          <span className="text-[10px] font-semibold text-amber-700 uppercase tracking-wider">Upcoming Checkouts (≤30m)</span>
          <div className="text-xl font-black text-amber-700">{upcomingCheckoutCount}</div>
          <span className="text-[10px] text-amber-700 font-semibold">Reminders & responses</span>
        </div>

        <div className="bg-surface p-4 rounded-card border border-rose-200 shadow-xs space-y-1">
          <span className="text-[10px] font-semibold text-rose-700 uppercase tracking-wider">Overdue / Unconfirmed</span>
          <div className="text-xl font-black text-rose-700">{overdueCount}</div>
          <span className="text-[10px] text-rose-700 font-semibold">Needs departure verification</span>
        </div>
      </div>

      {/* Owner Booking Commitment & Cancellation Statistics */}
      <div className="bg-surface p-4 sm:p-5 rounded-card border border-border shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-primary" />
              <span>Booking Commitment &amp; Owner Cancellation Standing</span>
            </h3>
            <p className="text-[11px] text-muted-foreground mt-0.5">
              Confirmed bookings are guaranteed to drivers. Owners cannot directly cancel confirmed bookings—use &quot;Report Parking Unavailable&quot; for urgent incidents so Operations can verify and issue a full customer refund. Repeated unavailability affects host listing standing.
            </p>
          </div>
          <span
            className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded-full w-fit shrink-0 ${
              ownerStats?.restrictionStatus === 'suspended' || ownerStats?.restrictionStatus === 'restricted'
                ? 'bg-red-100 text-red-800 border border-red-200'
                : ownerStats?.restrictionStatus === 'warned'
                  ? 'bg-amber-100 text-amber-800 border border-amber-200'
                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
            }`}
          >
            Standing: {(ownerStats?.restrictionStatus || 'none') === 'none' ? 'Good Standing' : ownerStats?.restrictionStatus}
          </span>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="p-3 bg-surface-muted rounded-control border border-border/60">
            <span className="text-[10px] text-muted-foreground block">Confirmed/Completed</span>
            <strong className="text-sm font-mono text-foreground">{ownerStats?.totalBookings ?? bookings.length}</strong>
          </div>
          <div className="p-3 bg-surface-muted rounded-control border border-border/60">
            <span className="text-[10px] text-muted-foreground block">Unavailable Reports</span>
            <strong className="text-sm font-mono text-amber-700">{ownerStats?.totalOwnerReports ?? 0}</strong>
          </div>
          <div className="p-3 bg-surface-muted rounded-control border border-border/60">
            <span className="text-[10px] text-muted-foreground block">Approved Owner Cancels</span>
            <strong className="text-sm font-mono text-foreground">{ownerStats?.approvedOwnerCancellations ?? 0}</strong>
          </div>
          <div className="p-3 bg-surface-muted rounded-control border border-border/60">
            <span className="text-[10px] text-muted-foreground block">Owner Cancellation Rate</span>
            <strong className="text-sm font-mono text-foreground">{ownerStats?.ownerCancellationRate ?? 0}%</strong>
          </div>
        </div>
      </div>

      {/* Filter Tabs + Search */}
      <div className="bg-surface p-4 rounded-card border border-border shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'all', label: `All (${bookings.length})` },
            { id: 'active', label: `Active (${currentlyParkedCount})` },
            { id: 'upcoming_checkout', label: `Upcoming Checkout (${upcomingCheckoutCount})` },
            { id: 'overdue', label: `Overdue / Unconfirmed (${overdueCount})` },
            { id: 'confirmed', label: `Confirmed (${expectedTodayCount})` },
            { id: 'completed', label: 'Completed' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id as any)}
              className={`px-3 py-1.5 rounded-control text-xs font-bold transition-colors ${
                statusFilter === tab.id
                  ? 'bg-primary text-white shadow-xs'
                  : 'bg-surface-muted text-foreground hover:bg-surface border border-border/60'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-2.5" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search plate, Driver ID (PBN-C-), slot..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground font-mono"
          />
        </div>
      </div>

      {/* Manifest Table */}
      {filteredBookings.length === 0 ? (
        <div className="bg-surface rounded-card p-12 border border-border text-center space-y-2 shadow-xs">
          <div className="w-10 h-10 rounded-full bg-surface-muted text-muted-foreground flex items-center justify-center mx-auto">
            <Car className="w-5 h-5" />
          </div>
          <h3 className="text-base font-bold text-foreground">No bookings found</h3>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            {bookings.length === 0
              ? 'As drivers reserve your parking spots across Indian cities, their vehicle numbers and clearance passes will appear here.'
              : 'No bookings match your current search plate or status filter.'}
          </p>
        </div>
      ) : (
        <div className="bg-surface rounded-card border border-border overflow-hidden shadow-xs">
          {/* Desktop Table View (hidden on mobile, visible on lg screens) */}
          <div className="hidden lg:block overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-surface-muted border-b border-border text-muted-foreground font-semibold uppercase text-[10px] tracking-wider">
                <tr>
                  <th className="p-3.5">Vehicle Plate</th>
                  <th className="p-3.5">Driver Unique ID & Ref</th>
                  <th className="p-3.5">Assigned Slot</th>
                  <th className="p-3.5">Location</th>
                  <th className="p-3.5">Time Window</th>
                  <th className="p-3.5">Status</th>
                  <th className="p-3.5">Net Payout</th>
                  <th className="p-3.5 text-right">Gate Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {paginatedBookings.items.map((b) => {
                  const isConfirmed = b.status === 'confirmed';
                  const isActive = b.status === 'active';

                  return (
                    <tr key={b.id} className="hover:bg-surface-muted/50 transition-colors">
                      {/* Vehicle Plate */}
                      <td className="p-3.5">
                        <div className="font-mono font-black text-primary text-xs tracking-wider">
                          {b.vehicle?.registration_number || 'CLEARED GATE PLATE'}
                        </div>
                        <span className="text-[10px] text-muted-foreground capitalize">
                          {b.vehicle?.vehicle_type?.replace(/_/g, ' ') || 'Car'}
                        </span>
                      </td>

                      {/* Driver Unique ID & Privacy Reference */}
                      <td className="p-3.5">
                        <div className="flex flex-col gap-1">
                          <span className="inline-flex w-fit font-mono text-[11px] font-bold px-2 py-0.5 rounded bg-cyan-50 text-cyan-900 border border-cyan-200">
                            {b.customer_public_id || 'PBN-C-VERIFIED'}
                          </span>
                          <span className="font-mono text-[11px] font-semibold text-foreground">
                            {b.booking_customer_reference || b.booking_reference}
                          </span>
                          {(b.source === 'quick_book' || b.booking_type === 'instant') && (
                            <span className="inline-flex w-fit items-center gap-1 text-[10px] font-extrabold uppercase px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                              <Zap className="w-3 h-3" /> Quick Book
                            </span>
                          )}
                          <span className="text-[10px] text-muted-foreground">
                            {b.customer_display_name || 'Verified Parker'}
                          </span>
                        </div>
                      </td>

                      {/* Assigned Slot */}
                      <td className="p-3.5 font-bold text-foreground font-mono">
                        {b.space?.identifier}
                      </td>

                      {/* Location & City */}
                      <td className="p-3.5">
                        <div className="font-semibold text-foreground line-clamp-1">{b.space?.title}</div>
                        <span className="text-[10px] text-muted-foreground">
                          {b.space?.property?.area}, {b.space?.property?.city || 'India'}
                        </span>
                      </td>

                      {/* Time Window */}
                      <td className="p-3.5 text-muted-foreground">
                        <div className="font-medium text-foreground">
                          {new Date(b.start_time).toLocaleDateString()}
                        </div>
                        <span className="text-[10px] font-mono">
                          {new Date(b.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} -{' '}
                          {new Date(b.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      </td>

                      {/* Status */}
                      <td className="p-3.5">
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                            isConfirmed
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : isActive
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : 'bg-slate-100 text-slate-700 border border-slate-200'
                          }`}
                        >
                          {isConfirmed ? 'Expected Today' : isActive ? 'Currently Parked' : b.status}
                        </span>
                      </td>

                      {/* Net Payout */}
                      <td className="p-3.5 font-mono font-bold text-emerald-700">
                        ₹{Number(b.provider_payout_amount || 0).toFixed(2)}
                      </td>

                      {/* Gate Actions & Remote Occupancy Confirmation */}
                      <td className="p-3.5 text-right">
                        <div className="inline-flex flex-wrap items-center gap-1.5 justify-end">
                          <button
                            onClick={() => setSelectedBooking(b)}
                            title="Inspect Security Gate Pass"
                            className="p-1.5 text-muted-foreground hover:text-foreground hover:bg-surface rounded-control"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          {isConfirmed && !isOverdueOrUnconfirmed(b) && evaluateCheckInWindow(b, nowMs).allowed && (
                            <>
                              <button
                                onClick={() => handleCheckIn(b.id)}
                                disabled={actionLoading}
                                title="Driver Arrived: Clear Gate Entry"
                                className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] rounded-control shadow-xs flex items-center gap-1 transition-colors"
                              >
                                <Check className="w-3 h-3" />
                                <span>Check In</span>
                              </button>
                              {!cancellationRequests.some(
                                (r) => r.booking_id === b.id && (r.status === 'submitted' || r.status === 'under_review')
                              ) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setUnavailableBooking(b);
                                    setUnavailableDescription('');
                                  }}
                                  disabled={actionLoading}
                                  className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 font-bold text-[11px] rounded-control"
                                >
                                  Report Parking Unavailable
                                </button>
                              )}
                            </>
                          )}
                          {(b.status === 'expired' || isUncheckedInExpiredBooking(b, nowMs)) && (
                            <span className="px-2 py-0.5 rounded-control bg-amber-50 text-amber-800 border border-amber-300 font-bold text-[10px]">
                              Expired (No Check-In)
                            </span>
                          )}

                          {b.occupancy_status !== 'vacant_confirmed' &&
                            b.checkout_status !== 'CHECKOUT_COMPLETED' &&
                            (isActive || isOverdueOrUnconfirmed(b)) && (
                              <>
                                <button
                                  type="button"
                                  disabled={actionLoading}
                                  onClick={() => handleRemoteOccupancy(b.id, 'vehicle_left')}
                                  className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white font-bold text-[11px] rounded-control shadow-xs"
                                >
                                  Vehicle Has Left
                                </button>
                                <button
                                  type="button"
                                  disabled={actionLoading}
                                  onClick={() => handleRemoteOccupancy(b.id, 'still_parked')}
                                  className="px-2.5 py-1 bg-rose-600 hover:bg-rose-700 text-white font-bold text-[11px] rounded-control shadow-xs"
                                >
                                  Still Parked
                                </button>
                              </>
                            )}

                          {['confirmed', 'active', 'completed', 'disputed'].includes(b.status) && (
                            <button
                              type="button"
                              onClick={() => setChatBooking(b)}
                              title="Direct Message Driver"
                              className="p-1.5 text-primary hover:bg-primary-soft rounded-control"
                            >
                              <MessageSquare className="w-3.5 h-3.5" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setEmergencyBooking(b)}
                            title="Contact Driver (Masked Relay)"
                            className="p-1.5 text-muted-foreground hover:text-primary hover:bg-surface rounded-control"
                          >
                            <Send className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={() => handleEscalateProblem(b.id)}
                            title="Report Problem / Escalate to Support"
                            className="p-1.5 text-amber-600 hover:bg-amber-50 rounded-control"
                          >
                            <AlertTriangle className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile Card Manifest View (touch-first card list for smartphones) */}
          <div className="lg:hidden divide-y divide-border">
            {paginatedBookings.items.map((b) => {
              const isConfirmed = b.status === 'confirmed';
              const isActive = b.status === 'active';

              return (
                <div key={b.id} className="p-4 space-y-3 bg-surface mobile-list-item">
                  {/* Card Header: Slot, Status Pill, Payout */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 bg-primary-soft text-primary font-mono font-bold text-xs rounded-control border border-primary/20">
                        Slot {b.space?.identifier}
                      </span>
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                          isConfirmed
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : isActive
                              ? 'bg-blue-50 text-blue-700 border border-blue-200'
                              : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {isConfirmed ? 'Expected' : isActive ? 'Parked' : b.status}
                      </span>
                    </div>

                    <div className="text-right">
                      <span className="text-xs font-mono font-black text-emerald-700">
                        ₹{Number(b.provider_payout_amount || 0).toFixed(2)}
                      </span>
                    </div>
                  </div>

                  {/* Vehicle Plate & Type */}
                  <div className="flex items-center justify-between bg-surface-muted p-2.5 rounded-control border border-border">
                    <div>
                      <div className="font-mono font-black text-primary text-sm tracking-wider">
                        {b.vehicle?.registration_number || 'CLEARED GATE PLATE'}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-cyan-50 text-cyan-900 border border-cyan-200">
                          Driver ID: {b.customer_public_id || 'PBN-C-VERIFIED'}
                        </span>
                        <span className="text-[10px] text-muted-foreground capitalize">
                          {b.vehicle?.vehicle_type?.replace(/_/g, ' ') || 'Motor Vehicle'} • {b.customer_display_name || 'Driver'}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => setSelectedBooking(b)}
                      className="px-2.5 py-1 text-xs text-primary font-semibold hover:underline flex items-center gap-1"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Pass</span>
                    </button>
                  </div>

                  {/* Location, Checkout Response & Time Info */}
                  <div className="text-xs text-muted-foreground space-y-1">
                    <div className="text-foreground font-medium line-clamp-1">{b.space?.title}</div>
                    <div className="flex items-center gap-1 text-[11px] font-mono">
                      <Clock className="w-3 h-3 text-muted-foreground shrink-0" />
                      <span>
                        {new Date(b.start_time).toLocaleDateString()} (
                        {new Date(b.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} -{' '}
                        {new Date(b.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
                      </span>
                    </div>
                    {b.checkout_status && (
                      <div className="text-[10px] font-mono text-foreground">
                        Checkout Status: <strong>{b.checkout_status}</strong>
                        {b.customer_response_status && b.customer_response_status !== 'none'
                          ? ` • Driver Response: ${b.customer_response_status.toUpperCase()}`
                          : ''}
                      </div>
                    )}
                  </div>

                  {/* Touch-Friendly Mobile Action Buttons */}
                  <div className="pt-2 flex flex-wrap items-center gap-2 border-t border-border/60">
                    {isConfirmed && !isOverdueOrUnconfirmed(b) && evaluateCheckInWindow(b, nowMs).allowed && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleCheckIn(b.id)}
                          disabled={loadingBookingId === b.id}
                          className="flex-1 py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-bold text-xs rounded-control shadow-xs flex items-center justify-center gap-1.5 transition-all min-h-[44px] disabled:opacity-60"
                        >
                          {loadingBookingId === b.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Check className="w-4 h-4" />
                          )}
                          <span>{loadingBookingId === b.id ? 'Checking In...' : 'Check In'}</span>
                        </button>
                        {!cancellationRequests.some(
                          (r) => r.booking_id === b.id && (r.status === 'submitted' || r.status === 'under_review')
                        ) && (
                          <button
                            type="button"
                            onClick={() => {
                              setUnavailableBooking(b);
                              setUnavailableDescription('');
                            }}
                            disabled={actionLoading}
                            className="py-2.5 px-3 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-bold text-xs rounded-control min-h-[44px]"
                          >
                            Report Unavailable
                          </button>
                        )}
                      </>
                    )}

                    {b.occupancy_status !== 'vacant_confirmed' &&
                      b.checkout_status !== 'CHECKOUT_COMPLETED' &&
                      (isActive || isOverdueOrUnconfirmed(b)) && (
                        <>
                          <button
                            type="button"
                            onClick={() => handleRemoteOccupancy(b.id, 'vehicle_left')}
                            disabled={loadingBookingId === b.id}
                            className="flex-1 py-2.5 px-3 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-bold text-xs rounded-control shadow-xs min-h-[44px] transition-all flex items-center justify-center gap-1.5 disabled:opacity-60"
                          >
                            {loadingBookingId === b.id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : null}
                            <span>Vehicle Has Left</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleRemoteOccupancy(b.id, 'still_parked')}
                            disabled={loadingBookingId === b.id}
                            className="flex-1 py-2.5 px-3 bg-rose-600 hover:bg-rose-700 active:scale-95 text-white font-bold text-xs rounded-control shadow-xs min-h-[44px] transition-all flex items-center justify-center gap-1.5 disabled:opacity-60"
                          >
                            <span>Still Parked</span>
                          </button>
                        </>
                      )}

                    {['confirmed', 'active', 'completed', 'disputed'].includes(b.status) && (
                      <button
                        type="button"
                        onClick={() => setChatBooking(b)}
                        className="p-2.5 text-primary bg-primary-soft border border-primary/20 rounded-control min-h-[44px] min-w-[44px] flex items-center justify-center"
                        title="Direct Message Driver"
                      >
                        <MessageSquare className="w-4 h-4" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setEmergencyBooking(b)}
                      className="p-2.5 text-muted-foreground bg-surface-muted border border-border rounded-control min-h-[44px] min-w-[44px] flex items-center justify-center"
                      title="Contact Customer"
                    >
                      <Send className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={() => handleEscalateProblem(b.id)}
                      className="p-2.5 text-amber-600 bg-amber-50 border border-amber-200 rounded-control min-h-[44px] min-w-[44px] flex items-center justify-center"
                      title="Report / Escalate Problem"
                    >
                      <AlertTriangle className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <PaginationControls
            currentPage={paginatedBookings.page}
            totalItems={paginatedBookings.totalItems}
            pageSize={paginatedBookings.pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            itemLabel="bookings"
            className="mt-4"
          />
        </div>
      )}

      {/* Modal 1: Security Gate Clearance Pass */}
      {selectedBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-surface rounded-card border border-border shadow-2xl w-full max-w-md p-6 space-y-4 animate-in fade-in-50 zoom-in-95">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <h3 className="text-sm font-bold text-foreground">Security Gate Clearance Pass</h3>
              </div>
              <button
                onClick={() => setSelectedBooking(null)}
                className="text-muted-foreground hover:text-foreground p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Vehicle Number Big Card */}
            <div className="bg-surface-muted border-2 border-primary/30 p-4 rounded-control text-center space-y-1">
              <span className="text-[10px] text-muted-foreground uppercase font-bold tracking-widest block">
                Authorized License Plate
              </span>
              <div className="text-2xl font-black font-mono text-primary tracking-wider">
                {selectedBooking.vehicle?.registration_number || 'CLEARED PLATE'}
              </div>
              <span className="text-xs text-foreground font-semibold capitalize">
                {selectedBooking.vehicle?.vehicle_type?.replace(/_/g, ' ') || 'Car'}
              </span>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="flex justify-between py-1 border-b border-border">
                <span className="text-muted-foreground">Assigned Slot:</span>
                <span className="font-bold text-foreground font-mono">{selectedBooking.space?.identifier}</span>
              </div>

              <div className="flex justify-between py-1 border-b border-border">
                <span className="text-muted-foreground">Driver Unique ID:</span>
                <span className="font-bold text-cyan-900 bg-cyan-50 px-2 py-0.5 rounded border border-cyan-200 font-mono">
                  {selectedBooking.customer_public_id || 'PBN-C-VERIFIED'}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-border">
                <span className="text-muted-foreground">Clearance Reference:</span>
                <span className="font-bold text-foreground font-mono">
                  {selectedBooking.booking_customer_reference || selectedBooking.booking_reference}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-border">
                <span className="text-muted-foreground">Arrival Window:</span>
                <span className="font-semibold text-foreground">
                  {new Date(selectedBooking.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} -{' '}
                  {new Date(selectedBooking.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>

              <div className="flex justify-between py-1 border-b border-border">
                <span className="text-muted-foreground">Net Payout to Host:</span>
                <span className="font-bold text-emerald-700 font-mono">
                  ₹{Number(selectedBooking.provider_payout_amount || 0).toFixed(2)}
                </span>
              </div>

              <div className="flex justify-between py-1">
                <span className="text-muted-foreground">Payment Status:</span>
                <span className="text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded-full text-[10px]">
                  PAID & GUARANTEED
                </span>
              </div>
            </div>

            <div className="pt-3 border-t border-border flex items-center justify-between">
              {selectedBooking.status === 'confirmed' && evaluateCheckInWindow(selectedBooking, nowMs).allowed ? (
                <button
                  onClick={() => {
                    handleCheckIn(selectedBooking.id);
                    setSelectedBooking(null);
                  }}
                  className="w-full py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-control shadow flex items-center justify-center gap-1.5"
                >
                  <Check className="w-4 h-4" />
                  <span>Grant Entry Clearance</span>
                </button>
              ) : (selectedBooking.status === 'expired' || isUncheckedInExpiredBooking(selectedBooking, nowMs)) ? (
                <div className="w-full py-2 px-3 bg-amber-50 text-amber-900 border border-amber-300 rounded-control text-xs font-bold text-center">
                  Reservation Expired — Check-In Window Missed
                </div>
              ) : selectedBooking.status === 'confirmed' ? (
                <div className="w-full py-2 px-3 bg-surface-muted text-muted-foreground border border-border rounded-control text-xs font-semibold text-center">
                  {evaluateCheckInWindow(selectedBooking, nowMs).errorMessage}
                </div>
              ) : selectedBooking.status === 'active' ? (
                <button
                  onClick={() => {
                    handleCheckOut(selectedBooking.id);
                    setSelectedBooking(null);
                  }}
                  className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-control shadow flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Complete Departure & Free Spot</span>
                </button>
              ) : (
                <button
                  onClick={() => setSelectedBooking(null)}
                  className="w-full py-2 bg-surface-muted text-foreground font-semibold text-xs rounded-control"
                >
                  Close
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal 2: Report Overstay */}
      {overstayBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-surface rounded-card border border-border shadow-2xl w-full max-w-md p-6 space-y-4 animate-in fade-in-50 zoom-in-95">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
                <h3 className="text-sm font-bold text-foreground">Flag Driver Overstay</h3>
              </div>
              <button
                onClick={() => setOverstayBooking(null)}
                className="text-muted-foreground hover:text-foreground p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-muted-foreground">
              Driver <span className="font-mono font-bold text-cyan-900 bg-cyan-50 px-1.5 py-0.5 rounded">{overstayBooking.customer_public_id || 'PBN-C-VERIFIED'}</span> • Vehicle <span className="font-mono font-bold text-foreground">{overstayBooking.vehicle?.registration_number}</span> was scheduled to depart at{' '}
              <span className="font-semibold text-foreground">
                {new Date(overstayBooking.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>.
            </p>

            <form onSubmit={handleSubmitOverstay} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Overstay Observations / Notes
                </label>
                <textarea
                  required
                  rows={3}
                  value={overstayNotes}
                  onChange={(e) => setOverstayNotes(e.target.value)}
                  placeholder="e.g. Vehicle still occupying Slot B-22 past departure time. Security attendant notified."
                  className="w-full px-3 py-2 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setOverstayBooking(null)}
                  className="px-3 py-1.5 text-xs text-muted-foreground hover:bg-surface-muted rounded-control"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-control shadow flex items-center gap-1"
                >
                  {actionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Record Overstay Notice</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Direct Driver Conversation */}
      {chatBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-surface rounded-t-2xl sm:rounded-card border border-border shadow-2xl w-full max-w-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-primary" /> Direct Driver Chat
              </span>
              <div className="flex items-center gap-3">
                <Link
                  href={`/host/messages?bookingId=${chatBooking.id}`}
                  className="text-[11px] font-semibold text-primary hover:underline"
                >
                  Open Messages Hub
                </Link>
                <button
                  type="button"
                  onClick={() => setChatBooking(null)}
                  className="p-1 text-muted-foreground hover:text-foreground rounded-full"
                  aria-label="Close chat popup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <BookingChatPanel
              bookingId={chatBooking.id}
              currentUserId={chatBooking.provider_id}
              currentUserRole="provider"
              counterpartName={chatBooking.customer_display_name || 'Verified Driver'}
              counterpartPublicId={chatBooking.customer_public_id || 'PBN-C-VERIFIED'}
              spaceTitle={chatBooking.space?.title}
              spaceIdentifier={chatBooking.space?.identifier}
              bookingReference={chatBooking.booking_customer_reference || chatBooking.booking_reference}
              canSend={chatBooking.status === 'confirmed' || chatBooking.status === 'active' || chatBooking.status === 'disputed'}
              compact
            />
          </div>
        </div>
      )}

      {/* Modal 3: Emergency Notice Relay */}
      {emergencyBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-surface rounded-card border border-border shadow-2xl w-full max-w-md p-6 space-y-4 animate-in fade-in-50 zoom-in-95">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <Send className="w-5 h-5 text-primary" />
                <h3 className="text-sm font-bold text-foreground">Send Masked Driver Alert</h3>
              </div>
              <button
                onClick={() => setEmergencyBooking(null)}
                className="text-muted-foreground hover:text-foreground p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-muted-foreground">
              Relay an urgent gate notice to driver{' '}
              <span className="font-mono font-bold text-cyan-900 bg-cyan-50 px-1.5 py-0.5 rounded">
                {emergencyBooking.customer_public_id || 'PBN-C-VERIFIED'}
              </span>{' '}
              of vehicle{' '}
              <span className="font-mono font-bold text-foreground">
                {emergencyBooking.vehicle?.registration_number}
              </span> without exposing their personal phone number.
            </p>

            <form onSubmit={handleSendEmergency} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-foreground mb-1">
                  Alert Message
                </label>
                <textarea
                  required
                  rows={3}
                  value={emergencyMessage}
                  onChange={(e) => setEmergencyMessage(e.target.value)}
                  placeholder="e.g. Please note society gate 2 closes at 10 PM. Use gate 1 for late departure."
                  className="w-full px-3 py-2 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setEmergencyBooking(null)}
                  className="px-3 py-1.5 text-xs text-muted-foreground hover:bg-surface-muted rounded-control"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-white font-bold text-xs rounded-control shadow flex items-center gap-1"
                >
                  {actionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Dispatch Alert</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Direct Driver Conversation */}
      {chatBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-surface rounded-t-2xl sm:rounded-card border border-border shadow-2xl w-full max-w-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-primary" /> Direct Driver Chat
              </span>
              <div className="flex items-center gap-3">
                <Link
                  href={`/host/messages?bookingId=${chatBooking.id}`}
                  className="text-[11px] font-semibold text-primary hover:underline"
                >
                  Open Messages Hub
                </Link>
                <button
                  type="button"
                  onClick={() => setChatBooking(null)}
                  className="p-1 text-muted-foreground hover:text-foreground rounded-full"
                  aria-label="Close chat popup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <BookingChatPanel
              bookingId={chatBooking.id}
              currentUserId={chatBooking.provider_id}
              currentUserRole="provider"
              counterpartName={chatBooking.customer_display_name || 'Verified Driver'}
              counterpartPublicId={chatBooking.customer_public_id || 'PBN-C-VERIFIED'}
              spaceTitle={chatBooking.space?.title}
              spaceIdentifier={chatBooking.space?.identifier}
              bookingReference={chatBooking.booking_customer_reference || chatBooking.booking_reference}
              canSend={chatBooking.status === 'confirmed' || chatBooking.status === 'active' || chatBooking.status === 'disputed'}
              compact
            />
          </div>
        </div>
      )}

      {/* Owner Cancellation Request History & Admin Decisions */}
      {cancellationRequests.length > 0 && (
        <div className="bg-surface rounded-card border border-border p-5 space-y-3 shadow-xs">
          <h3 className="text-xs font-bold uppercase tracking-wider text-foreground">
            Cancellation Request History &amp; Admin Decisions ({cancellationRequests.length})
          </h3>
          <div className="divide-y divide-border text-xs">
            {cancellationRequests.map((req) => (
              <div key={req.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-bold text-foreground">
                    <span className="font-mono text-primary">
                      {req.booking?.booking_reference || req.booking_id.slice(0, 8)}
                    </span>{' '}
                    • {req.request_type.replace(/_/g, ' ')} — {req.reason}
                  </div>
                  {req.description && <p className="text-[11px] text-muted-foreground">{req.description}</p>}
                  {req.admin_decision_reason && (
                    <p className="text-[11px] text-foreground">
                      <strong>Admin Decision:</strong> {req.admin_decision_reason}
                    </p>
                  )}
                </div>
                <span
                  className={`text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full w-fit ${
                    req.status === 'approved' || req.status === 'completed'
                      ? 'bg-emerald-100 text-emerald-800'
                      : req.status === 'rejected'
                        ? 'bg-red-100 text-red-800'
                        : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {req.status.replace(/_/g, ' ')}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Modal 4: Report Parking Unavailable */}
      {unavailableBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-surface rounded-card border border-border shadow-2xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-600" />
                <h3 className="text-sm font-bold text-foreground">Report Parking Unavailable</h3>
              </div>
              <button
                onClick={() => setUnavailableBooking(null)}
                className="text-muted-foreground hover:text-foreground p-1"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-amber-50 border border-amber-200 rounded-control text-[11px] text-amber-900">
              Booking <strong className="font-mono">{unavailableBooking.booking_reference}</strong> cannot be directly cancelled. Submitting this report alerts Operations to review the issue and issue a full customer refund where required.
            </div>

            <form onSubmit={handleSubmitUnavailable} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-foreground mb-1">Reason for Unavailability</label>
                <select
                  value={unavailableReason}
                  onChange={(e) => setUnavailableReason(e.target.value)}
                  className="w-full px-3 py-2 bg-surface-muted border border-border rounded-control text-foreground"
                >
                  <option value="Emergency bay maintenance / physical damage">Emergency bay maintenance / physical damage</option>
                  <option value="Society or building gate access restriction">Society or building gate access restriction</option>
                  <option value="Bay obstructed by unauthorized vehicle">Bay obstructed by unauthorized vehicle</option>
                  <option value="Urgent safety or electrical hazard">Urgent safety or electrical hazard</option>
                  <option value="Other verified unavailability">Other verified unavailability</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-foreground mb-1">
                  Additional Details (Required)
                </label>
                <textarea
                  required
                  rows={3}
                  value={unavailableDescription}
                  onChange={(e) => setUnavailableDescription(e.target.value)}
                  placeholder="Explain the issue and any steps taken..."
                  className="w-full px-3 py-2 bg-surface-muted border border-border rounded-control text-foreground"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setUnavailableBooking(null)}
                  className="px-3 py-1.5 text-xs text-muted-foreground hover:bg-surface-muted rounded-control"
                >
                  Keep Booking
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="px-4 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs rounded-control shadow flex items-center gap-1"
                >
                  {actionLoading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Submit Unavailability Report</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal 4: Direct Driver Conversation */}
      {chatBooking && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-surface rounded-t-2xl sm:rounded-card border border-border shadow-2xl w-full max-w-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-primary" /> Direct Driver Chat
              </span>
              <div className="flex items-center gap-3">
                <Link
                  href={`/host/messages?bookingId=${chatBooking.id}`}
                  className="text-[11px] font-semibold text-primary hover:underline"
                >
                  Open Messages Hub
                </Link>
                <button
                  type="button"
                  onClick={() => setChatBooking(null)}
                  className="p-1 text-muted-foreground hover:text-foreground rounded-full"
                  aria-label="Close chat popup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <BookingChatPanel
              bookingId={chatBooking.id}
              currentUserId={chatBooking.provider_id}
              currentUserRole="provider"
              counterpartName={chatBooking.customer_display_name || 'Verified Driver'}
              counterpartPublicId={chatBooking.customer_public_id || 'PBN-C-VERIFIED'}
              spaceTitle={chatBooking.space?.title}
              spaceIdentifier={chatBooking.space?.identifier}
              bookingReference={chatBooking.booking_customer_reference || chatBooking.booking_reference}
              canSend={chatBooking.status === 'confirmed' || chatBooking.status === 'active' || chatBooking.status === 'disputed'}
              compact
            />
          </div>
        </div>
      )}
    </div>
  );
}
