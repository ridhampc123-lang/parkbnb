import { notFound, redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import { UserDetailClient } from './user-detail-client';

export const dynamic = 'force-dynamic';

export default async function AdminUserDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const { id } = await params;
  const profile = await repository.getProfileById(id);
  if (!profile) {
    notFound();
  }

  const [
    vehicles,
    rawUserBookings,
    allTickets,
    userCancelRequests,
    refunds,
    inbox,
    devices,
    providerProfile,
  ] = await Promise.all([
    repository.getVehiclesByCustomer(id),
    repository.getBookingsByCustomer(id, 150),
    repository.getAllTickets(200),
    cancellationRepo.getCancellationRequests({ customerId: id }),
    cancellationRepo.getRefunds(),
    notificationService.getUserNotifications(id, 40),
    notificationService.getUserDevicesForClient(id, false),
    repository.getProviderProfile(id),
  ]);
  const userBookings = filterConfirmedBookings(rawUserBookings);

  const userBookingIds = new Set(userBookings.map((b) => b.id));
  const userTickets = allTickets.filter((t) => t.user_id === id);
  const userRefunds = refunds.filter(
    (r) => r.booking?.customer_id === id || userBookingIds.has(r.booking_id)
  );
  const auditLogs = getLocalStore()
    .getAuditLogs()
    .filter((l) => l.target_id === id || (l.target_id && userBookingIds.has(l.target_id)))
    .slice(0, 40);

  return (
    <div className="p-6 md:p-8">
      <UserDetailClient
        initialProfile={profile}
        vehicles={vehicles}
        bookings={userBookings}
        initialTickets={userTickets}
        cancelRequests={userCancelRequests}
        refunds={userRefunds}
        notifications={inbox.notifications}
        devices={devices}
        auditLogs={auditLogs}
        isAlsoProvider={Boolean(providerProfile)}
      />
    </div>
  );
}
