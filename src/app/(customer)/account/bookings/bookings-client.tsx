'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import { PaginationControls, paginateItems } from '@/components/ui/pagination-controls';
import {
  Calendar,
  MapPin,
  ArrowRight,
  Clock,
  Search,
  CheckCircle2,
  AlertCircle,
  QrCode,
  ShieldCheck,
  RotateCcw,
  LogIn,
  Loader2,
  Zap,
} from 'lucide-react';
import { Booking } from '@/types/database';
import { customerCheckInAction } from '@/server/actions/booking-actions';
import {
  evaluateCheckInWindow,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';
import {
  filterConfirmedBookings,
  isBookingPaymentConfirmed,
} from '@/lib/booking/payment-visibility';

type FilterTab = 'all' | 'upcoming' | 'active' | 'completed' | 'cancelled';

export function BookingsClient({ initialBookings }: { initialBookings: Booking[] }) {
  const [bookings, setBookings] = useState<Booking[]>(() => filterConfirmedBookings(initialBookings));
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [checkingInId, setCheckingInId] = useState<string | null>(null);
  const [quickToast, setQuickToast] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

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

  const [now, setNow] = useState<number>(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  // Categorize bookings
  const categorized = bookings.map((b) => {
    const startMs = new Date(b.start_time).getTime();
    const endMs = new Date(b.end_time).getTime();
    const expiredNoShow = b.status === 'expired' || isUncheckedInExpiredBooking(b, now);
    let category: 'upcoming' | 'active' | 'completed' | 'cancelled' = 'upcoming';

    if (b.status.includes('cancelled') || b.status.includes('refunded') || expiredNoShow) {
      category = 'cancelled';
    } else if (b.status === 'active') {
      category = 'active';
    } else if (b.status === 'completed') {
      category = 'completed';
    } else if (b.status === 'confirmed') {
      if (now < startMs) {
        category = 'upcoming';
      } else if (now >= startMs && now < endMs) {
        category = 'active';
      } else {
        category = 'cancelled';
      }
    }

    return { ...b, category, expiredNoShow };
  });

  const upcomingCount = categorized.filter((b) => b.category === 'upcoming').length;
  const activeCount = categorized.filter((b) => b.category === 'active').length;
  const completedCount = categorized.filter((b) => b.category === 'completed').length;
  const cancelledCount = categorized.filter((b) => b.category === 'cancelled').length;

  async function handleQuickCheckIn(bookingId: string) {
    setCheckingInId(bookingId);
    setQuickToast(null);
    const res = await customerCheckInAction(bookingId);
    setCheckingInId(null);

    if (res.error) {
      setQuickToast({ type: 'error', message: res.error });
    } else if (res.booking) {
      setBookings((prev) => prev.map((b) => (b.id === bookingId ? { ...b, ...res.booking! } : b)));
      setQuickToast({
        type: 'success',
        message: 'Checked in! Your gate pass is now live.',
      });
      setTimeout(() => setQuickToast(null), 3500);
    }
  }

  const filtered = categorized.filter((b) => {
    if (activeTab !== 'all' && b.category !== activeTab) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchRef = b.booking_reference?.toLowerCase().includes(q);
      const matchTitle = b.space?.title?.toLowerCase().includes(q);
      const matchArea = b.space?.property?.area?.toLowerCase().includes(q);
      const matchSlot = b.space?.identifier?.toLowerCase().includes(q);
      const matchOwner = (b.owner_public_id || b.space?.owner_public_id)?.toLowerCase().includes(q);
      return matchRef || matchTitle || matchArea || matchSlot || matchOwner;
    }
    return true;
  });

  useEffect(() => {
    setPage(1);
  }, [activeTab, searchQuery]);

  const paginatedBookings = useMemo(
    () => paginateItems(filtered, page, pageSize),
    [filtered, page, pageSize]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-foreground">My Bookings</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            View active passes, upcoming reservations, entry QR codes, and parking receipts.
          </p>
        </div>
        <Link
          href="/search"
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[44px] bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-sm active:scale-[0.98] transition-all w-full sm:w-fit"
        >
          <span>Book Parking Space</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* Tabs & Search Filter */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-border pb-3">
        {/* Filter Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          <button
            onClick={() => setActiveTab('all')}
            className={`px-3.5 py-2 min-h-[40px] sm:min-h-0 sm:py-1.5 rounded-control text-xs font-bold transition-all active:scale-[0.98] flex items-center gap-1.5 shrink-0 border ${
              activeTab === 'all'
                ? 'bg-primary text-white border-primary shadow-sm'
                : 'bg-surface text-foreground border-border hover:bg-surface-muted shadow-xs'
            }`}
          >
            <span>All Bookings</span>
            <span
              className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                activeTab === 'all' ? 'bg-white/20 text-white' : 'bg-surface-muted text-muted-foreground'
              }`}
            >
              {bookings.length}
            </span>
          </button>

          <button
            onClick={() => setActiveTab('active')}
            className={`px-3.5 py-2 min-h-[40px] sm:min-h-0 sm:py-1.5 rounded-control text-xs font-bold transition-all active:scale-[0.98] flex items-center gap-1.5 shrink-0 border ${
              activeTab === 'active'
                ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                : 'bg-surface text-foreground border-border hover:bg-surface-muted shadow-xs'
            }`}
          >
            <span>Active Now</span>
            {activeCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-blue-100 text-blue-800">
                {activeCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('upcoming')}
            className={`px-3.5 py-2 min-h-[40px] sm:min-h-0 sm:py-1.5 rounded-control text-xs font-bold transition-all active:scale-[0.98] flex items-center gap-1.5 shrink-0 border ${
              activeTab === 'upcoming'
                ? 'bg-emerald-600 text-white border-emerald-600 shadow-sm'
                : 'bg-surface text-foreground border-border hover:bg-surface-muted shadow-xs'
            }`}
          >
            <span>Upcoming</span>
            {upcomingCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">
                {upcomingCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('completed')}
            className={`px-3.5 py-2 min-h-[40px] sm:min-h-0 sm:py-1.5 rounded-control text-xs font-bold transition-all active:scale-[0.98] flex items-center gap-1.5 shrink-0 border ${
              activeTab === 'completed'
                ? 'bg-slate-700 text-white border-slate-700 shadow-sm'
                : 'bg-surface text-foreground border-border hover:bg-surface-muted shadow-xs'
            }`}
          >
            <span>Completed</span>
            {completedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-slate-200 text-slate-800">
                {completedCount}
              </span>
            )}
          </button>

          <button
            onClick={() => setActiveTab('cancelled')}
            className={`px-3.5 py-2 min-h-[40px] sm:min-h-0 sm:py-1.5 rounded-control text-xs font-bold transition-all active:scale-[0.98] flex items-center gap-1.5 shrink-0 border ${
              activeTab === 'cancelled'
                ? 'bg-red-600 text-white border-red-600 shadow-sm'
                : 'bg-surface text-foreground border-border hover:bg-surface-muted shadow-xs'
            }`}
          >
            <span>Cancelled</span>
            {cancelledCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] font-bold bg-red-100 text-red-800">
                {cancelledCount}
              </span>
            )}
          </button>
        </div>

        {/* Search */}
        <div className="relative w-full md:w-64">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            type="text"
            placeholder="Search booking ref, location..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-8 pr-3 py-1.5 bg-surface border border-border rounded-control text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
        </div>
      </div>

      {/* Quick Feedback Toast */}
      {quickToast && (
        <div
          className={`p-3 rounded-control border text-xs font-semibold flex items-center gap-2 ${
            quickToast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {quickToast.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          )}
          <span>{quickToast.message}</span>
        </div>
      )}

      {/* Bookings List */}
      {filtered.length === 0 ? (
        <div className="bg-surface rounded-card p-12 border border-border text-center space-y-3">
          <div className="p-3 bg-surface-muted rounded-full w-fit mx-auto text-muted-foreground">
            <Calendar className="w-8 h-8 stroke-1" />
          </div>
          <h3 className="text-base font-bold text-foreground">
            {searchQuery
              ? 'No matching reservations'
              : activeTab === 'active'
              ? 'No active parking sessions right now'
              : activeTab === 'upcoming'
              ? 'No upcoming reservations scheduled'
              : activeTab === 'completed'
              ? 'No completed parking history'
              : activeTab === 'cancelled'
              ? 'No cancelled bookings'
              : 'No bookings found'}
          </h3>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            {searchQuery
              ? 'Try modifying your search query or switch back to the All Bookings tab.'
              : 'Reserve a secure parking spot in seconds across verified commercial and residential hubs.'}
          </p>
          <Link
            href="/search"
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-white text-xs font-semibold rounded-control shadow transition-colors"
          >
            <span>Explore Available Parking</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      ) : (
        <div className="space-y-3">
          {paginatedBookings.items.map((b) => {
            const isLive = b.status === 'active';
            const isConfirmed = b.status === 'confirmed' && !b.expiredNoShow;
            const isExpired = b.expiredNoShow;
            const isCompleted = b.status === 'completed';
            const isCancelled = (b.status.includes('cancelled') || b.status.includes('refunded')) && !isExpired;
            const checkInEval = evaluateCheckInWindow(b, now);

            return (
              <div
                key={b.id}
                className={`bg-surface rounded-card p-4 sm:p-5 border transition-all mobile-list-item ${
                  isLive
                    ? 'border-blue-500/60 shadow-md ring-1 ring-blue-500/20'
                    : 'border-border hover:border-primary/40'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  {/* Left Column: Details */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-foreground bg-surface-muted px-2 py-0.5 rounded border border-border">
                        {b.booking_reference}
                      </span>
                      {b.source === 'quick_book' || b.booking_type === 'instant' ? (
                        <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
                          <Zap className="w-3 h-3" />
                          Quick Book
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                          Scheduled
                        </span>
                      )}
                      {(b.owner_public_id || b.space?.owner_public_id) && (
                        <span className="font-mono text-[11px] font-bold text-purple-800 bg-purple-50 px-2 py-0.5 rounded border border-purple-200">
                          Owner ID: {b.owner_public_id || b.space?.owner_public_id}
                        </span>
                      )}
                      {(b.space_public_id || b.space?.space_public_id) && (
                        <span className="font-mono text-[11px] font-semibold text-foreground bg-surface-muted px-2 py-0.5 rounded border border-border">
                          Space: {b.space_public_id || b.space?.space_public_id}
                        </span>
                      )}
                      {isLive && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-blue-100 text-blue-700 animate-pulse">
                          <span className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                          Live Session Active
                        </span>
                      )}
                      {isConfirmed && !isLive && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                          Confirmed & Ready
                        </span>
                      )}
                      {isCompleted && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-700">
                          Completed
                        </span>
                      )}
                      {isExpired && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-300">
                          Expired (Window Missed)
                        </span>
                      )}
                      {isCancelled && (
                        <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200">
                          {b.status.replace(/_/g, ' ')}
                        </span>
                      )}
                    </div>

                    <div>
                      <h3 className="text-sm font-bold text-foreground">{b.space?.title}</h3>
                      <div className="text-xs text-muted-foreground flex items-center gap-1.5 mt-0.5">
                        <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
                        <span>
                          {b.space?.property?.area} • Bay{' '}
                          <strong className="text-foreground">{b.space?.identifier}</strong>
                        </span>
                      </div>
                    </div>

                    <div className="text-xs text-foreground font-medium flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                      <span>
                        {new Date(b.start_time).toLocaleDateString([], {
                          weekday: 'short',
                          month: 'short',
                          day: 'numeric',
                        })}{' '}
                        • {new Date(b.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}{' '}
                        - {new Date(b.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                  </div>

                  {/* Right Column: Pricing & Pass Link */}
                  <div className="flex items-center gap-4 sm:flex-col sm:items-end justify-between border-t sm:border-t-0 pt-3 sm:pt-0 border-border">
                    <div className="text-left sm:text-right">
                      <div className="text-base font-black text-foreground">₹{Number(b.total_amount || 0).toFixed(2)}</div>
                      <div className="text-[10px] text-muted-foreground">Paid (Base + 18% GST)</div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {isConfirmed && checkInEval.allowed && (
                        <button
                          type="button"
                          onClick={() => handleQuickCheckIn(b.id)}
                          disabled={checkingInId === b.id}
                          className="px-3.5 py-2 font-bold text-xs rounded-control bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white shadow-sm transition-all flex items-center gap-1.5 min-h-[40px] disabled:opacity-60"
                        >
                          {checkingInId === b.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <LogIn className="w-3.5 h-3.5" />
                          )}
                          <span>{checkingInId === b.id ? 'Checking In...' : 'Check In'}</span>
                        </button>
                      )}
                      {isConfirmed && checkInEval.reason === 'not_yet_open' && (
                        <span className="px-3 py-2 text-[11px] font-semibold text-muted-foreground bg-surface-muted border border-border rounded-control flex items-center gap-1.5 min-h-[40px]">
                          <Clock className="w-3.5 h-3.5" />
                          <span>Check-in opens at start time</span>
                        </span>
                      )}

                      <Link
                        href={`/account/bookings/${b.id}`}
                        className={`px-3.5 py-2 font-semibold text-xs rounded-control active:scale-95 transition-all flex items-center gap-1.5 shadow-sm min-h-[40px] ${
                          isLive
                            ? 'bg-blue-600 text-white hover:bg-blue-700'
                            : 'bg-primary-soft text-primary hover:bg-primary hover:text-white'
                        }`}
                      >
                        <QrCode className="w-3.5 h-3.5" />
                        <span>{isLive ? 'Active Gate Pass' : 'View Pass & QR'}</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <PaginationControls
        currentPage={paginatedBookings.page}
        totalItems={paginatedBookings.totalItems}
        pageSize={paginatedBookings.pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        pageSizeOptions={[10, 20, 30]}
        itemLabel="bookings"
      />
    </div>
  );
}
