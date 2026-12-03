import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { getServerSession } from '@/lib/auth/session';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { notFound, redirect } from 'next/navigation';
import { BookingDetailClient } from './booking-detail-client';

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

  const extensions = store.getExtensionsByBooking(booking.id);
  const statusHistory = store.getBookingStatusHistory(booking.id);
  const bookingNotifications = store
    .getNotificationEventsForBooking(booking.id)
    .filter((n) => n.recipient_id === session.user!.id);

  return (
    <BookingDetailClient
      booking={booking}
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
