import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { getServerSession } from '@/lib/auth/session';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { notFound, redirect } from 'next/navigation';
import { BookingDetailClient } from './booking-detail-client';
import {
  ensureBookingLifecycleScheduler,
  reconcileBookingsLifecycle,
} from '@/lib/booking/pre-arrival-reminder';

export const dynamic = 'force-dynamic';

export default async function BookingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getServerSession();

  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const store = getLocalStore();
  const booking = (await repository.getBookingById(id)) || store.getBookingById(id);

  if (!booking) {
    notFound();
  }

  // Strict ownership check: Only customer or admin can view this pass
  if (
    booking.customer_id !== session.user.id &&
    session.role !== 'admin' &&
    session.role !== 'super_admin'
  ) {
    notFound();
  }

  const [
    existingReview,
    policyAcceptance,
    cancellationRequests,
    refunds,
    activePolicy,
  ] = await Promise.all([
    repository.getReviewByBookingId(booking.id),
    cancellationRepo.getPolicyAcceptanceForBooking(booking.id),
    cancellationRepo.getCancellationRequests({ bookingId: booking.id }),
    cancellationRepo.getRefunds({ bookingId: booking.id }),
    cancellationRepo.getActivePolicy('standard_parking'),
  ]);

  ensureBookingLifecycleScheduler();

  // Reconcile any pending Razorpay extension payments first so booking end_time & history match gateway truth
  const extensions = await overstayRepo.getExtensionsForBooking(booking.id, {
    reconcilePending: true,
  });
  const candidateBooking =
    (await repository.getBookingById(id)) || store.getBookingById(id) || booking;
  const { bookings: [freshBooking] } = await reconcileBookingsLifecycle([candidateBooking]);
  const statusHistory = await overstayRepo.getBookingStatusHistory(freshBooking.id);
  const bookingNotifications = store
    .getNotificationEventsForBooking(freshBooking.id)
    .filter((n) => n.recipient_id === session.user!.id);

  return (
    <BookingDetailClient
      booking={freshBooking}
      customerProfile={{
        fullName: session.profile?.full_name || booking.customer?.full_name || '',
        email: session.profile?.email || session.user.email || booking.customer?.email || '',
        phone: session.profile?.phone || session.user.phone || booking.customer?.phone || '',
      }}
      initialReview={existingReview}
      initialExtensions={extensions}
      initialHistory={statusHistory}
      initialNotifications={bookingNotifications}
      initialPolicyAcceptance={policyAcceptance}
      initialCancellationRequests={cancellationRequests}
      initialRefunds={refunds}
      activePolicy={activePolicy}
    />
  );
}
