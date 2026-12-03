import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { PaymentsClient } from './payments-client';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Payment & Refund History | ParkBnB',
};

export default async function CustomerPaymentsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const [bookings, refunds, cancellationRequests] = await Promise.all([
    repository.getBookingsByCustomer(session.user.id),
    cancellationRepo.getRefunds({ customerId: session.user.id }),
    cancellationRepo.getCancellationRequests({ customerId: session.user.id }),
  ]);

  return (
    <PaymentsClient
      bookings={bookings}
      refunds={refunds}
      cancellationRequests={cancellationRequests}
      customerName={session.profile?.full_name || 'Driver'}
    />
  );
}
