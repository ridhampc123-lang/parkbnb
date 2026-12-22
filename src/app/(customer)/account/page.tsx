import Link from 'next/link';
import { cookies } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession, isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import { Car, Calendar, MapPin, ArrowRight, ShieldCheck, Plus, Lock, UserCheck, Zap } from 'lucide-react';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function CustomerDashboardPage() {
  const session = await getServerSession();
  if (!hasVerifiedSession(session) || !session.user || !session.profile) {
    redirect('/login');
  }
  if (isStaffRole(session.role)) {
    redirect('/admin');
  }
  if (session.role === 'provider') {
    redirect('/host');
  }

  const cookieStore = await cookies();
  const preferredCity =
    cookieStore.get('parkbnb_city_name')?.value ||
    session.profile?.preferred_city ||
    null;

  const [rawCustomerBookings, customerVehicles] = await Promise.all([
    repository.getBookingsByCustomer(session.user.id),
    repository.getVehiclesByCustomer(session.user.id),
  ]);
  const customerBookings = filterConfirmedBookings(rawCustomerBookings);
  const profile = session.profile;

  const nextBooking = customerBookings.find(b => b.status === 'confirmed' || b.status === 'active');

  return (
    <div className="space-y-6">
      {/* Customer Identity & Privacy Card */}
      <div className="bg-surface rounded-card p-5 border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-primary flex items-center gap-1">
              <UserCheck className="w-3.5 h-3.5" />
              Verified Driver Account
            </span>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-bold">
              Active
            </span>
          </div>
          <h1 className="text-xl font-bold text-foreground mt-1">{profile?.full_name || 'My Account'}</h1>
          <p className="text-xs text-muted-foreground mt-0.5">
            Your unique ParkBnB Customer ID keeps your private contact details protected from parking owners.
          </p>
        </div>

        <div className="bg-surface-muted p-3.5 rounded-control border border-border/80 text-right sm:text-right shrink-0">
          <span className="text-[10px] uppercase font-bold text-muted-foreground block flex items-center gap-1 justify-end">
            <Lock className="w-3 h-3 text-primary" /> Permanent Customer ID
          </span>
          <span className="font-mono text-sm font-extrabold text-primary">
            {profile?.customer_public_id || 'PBN-C-PENDING'}
          </span>
        </div>
      </div>

      {/* Quick Book — Park Now Prominent Action Bar */}
      <div className="bg-gradient-to-r from-primary via-emerald-900 to-slate-900 text-white rounded-card p-5 border border-primary/40 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5" /> Instant Arrival Mode
          </span>
          <h2 className="text-base sm:text-lg font-extrabold text-white">Quick Book — Park Now Near You</h2>
          <p className="text-xs text-emerald-100/90">
            Find open bays nearby right now, lock for 5 minutes with saved vehicles, and drive straight in.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <Link
            href={preferredCity ? `/quick-book?city=${encodeURIComponent(preferredCity)}` : '/quick-book'}
            className="min-h-[44px] px-4 py-2.5 bg-white text-primary hover:bg-emerald-50 text-xs font-extrabold rounded-control shadow-sm active:scale-[0.98] transition-all flex items-center gap-1.5"
          >
            <Zap className="w-3.5 h-3.5 text-amber-600" />
            <span>Quick Book Now</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
          <Link
            href={preferredCity ? `/search?city=${encodeURIComponent(preferredCity)}` : '/search'}
            className="min-h-[44px] px-4 py-2.5 bg-white/15 hover:bg-white/25 border border-white/30 text-white text-xs font-bold rounded-control shadow-xs active:scale-[0.98] transition-all flex items-center gap-1.5"
          >
            <span>Schedule Later</span>
          </Link>
        </div>
      </div>

      {/* Active / Next Booking Spotlight */}
      {nextBooking ? (
        <div className="bg-gradient-to-r from-primary-soft/80 to-surface rounded-card p-6 border border-primary/20 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                Confirmed Reservation
              </span>
              {nextBooking.source === 'quick_book' || nextBooking.booking_type === 'instant' ? (
                <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 inline-flex items-center gap-1">
                  <Zap className="w-3 h-3" /> Quick Book
                </span>
              ) : (
                <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                  Scheduled
                </span>
              )}
            </div>
            <span className="font-mono text-xs font-bold text-foreground">{nextBooking.booking_reference}</span>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-foreground">{nextBooking.space?.title || 'Parking Space'}</h2>
              <div className="text-xs text-muted-foreground flex items-center gap-1.5 mt-1">
                <MapPin className="w-3.5 h-3.5 text-primary" />
                <span>{nextBooking.space?.property?.area || nextBooking.space?.property?.city || 'Verified Location'} • Slot {nextBooking.space?.identifier}</span>
              </div>
              <div className="text-xs text-foreground font-semibold mt-2">
                Time: {new Date(nextBooking.start_time).toLocaleDateString()} ({new Date(nextBooking.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} - {new Date(nextBooking.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
              </div>
            </div>

            <Link
              href={`/account/bookings/${nextBooking.id}`}
              className="px-4 py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow transition-colors flex items-center gap-1.5 w-fit"
            >
              <span>View Access Instructions & Pass</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      ) : (
        <div className="bg-surface rounded-card p-8 border border-border text-center space-y-3">
          <div className="p-3 bg-surface-muted rounded-full w-fit mx-auto text-muted-foreground">
            <Calendar className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-foreground">No upcoming bookings</h2>
          <p className="text-xs text-muted-foreground max-w-sm mx-auto">
            {preferredCity
              ? `Reserve parking before arriving at your next destination in ${preferredCity}.`
              : 'Reserve parking before arriving at your next destination.'}
          </p>
          <Link
            href={preferredCity ? `/search?city=${encodeURIComponent(preferredCity)}` : '/search'}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-primary text-white text-xs font-semibold rounded-control shadow transition-colors"
          >
            <span>{preferredCity ? `Find Parking in ${preferredCity}` : 'Search Parking'}</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}

      {/* Grid: Saved Vehicles & Recent Bookings Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Vehicles Box */}
        <div className="bg-surface rounded-card p-6 border border-border space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
              <Car className="w-4 h-4 text-primary" />
              <span>Registered Vehicles</span>
            </h3>
            <Link
              href="/account/vehicles"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-bold rounded-control bg-primary-soft text-primary border border-primary/25 hover:bg-primary hover:text-white shadow-xs active:scale-[0.98] transition-all"
            >
              <span>Manage</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {customerVehicles.length === 0 ? (
            <div className="text-xs text-muted-foreground py-4 text-center space-y-3">
              <p>No vehicles added yet.</p>
              <Link
                href="/account/vehicles"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 min-h-[42px] rounded-control bg-primary text-white text-xs font-bold shadow-xs hover:bg-primary-hover active:scale-[0.98] transition-all"
              >
                <Plus className="w-3.5 h-3.5" /> Add your car or bike
              </Link>
            </div>
          ) : (
            <div className="space-y-2">
              {customerVehicles.map(v => (
                <div key={v.id} className="p-3 bg-surface-muted rounded-control flex items-center justify-between text-xs">
                  <div>
                    <span className="font-mono font-bold text-foreground">{v.registration_number}</span>
                    <span className="text-muted-foreground ml-2 capitalize">({(v.vehicle_type || 'car').replace(/_/g, ' ')})</span>
                  </div>
                  {v.is_default && (
                    <span className="text-[10px] font-semibold bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full">
                      Default
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Quick Booking History */}
        <div className="bg-surface rounded-card p-6 border border-border space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-primary" />
              <span>Recent Bookings</span>
            </h3>
            <Link
              href="/account/bookings"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[36px] text-xs font-bold rounded-control bg-primary-soft text-primary border border-primary/25 hover:bg-primary hover:text-white shadow-xs active:scale-[0.98] transition-all"
            >
              <span>View All</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {customerBookings.length === 0 ? (
            <div className="text-xs text-muted-foreground py-4 text-center">
              Your completed and cancelled reservations will appear here.
            </div>
          ) : (
            <div className="space-y-2">
              {customerBookings.slice(0, 3).map(b => (
                <Link
                  key={b.id}
                  href={`/account/bookings/${b.id}`}
                  className="p-3 bg-surface-muted hover:bg-surface border border-transparent hover:border-border rounded-control flex items-center justify-between text-xs transition-colors"
                >
                  <div>
                    <div className="font-semibold text-foreground">{b.space?.title || 'Parking Space'}</div>
                    <div className="text-muted-foreground">
                      {new Date(b.created_at).toLocaleDateString()} • ₹{Number(b.total_amount ?? 0).toFixed(2)}
                    </div>
                  </div>
                  <span
                    className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                      b.status === 'confirmed'
                        ? 'bg-emerald-50 text-emerald-700'
                        : (b.status || '').includes('cancelled')
                          ? 'bg-red-50 text-red-700'
                          : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {(b.status || 'pending').replace(/_/g, ' ')}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
