import { notFound, redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import { HostDetailClient } from './host-detail-client';

export const dynamic = 'force-dynamic';

export default async function AdminHostDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const { id } = await params;
  const [provider, profile, spaces, rawHostBookings, allTickets, ledger, commissionRule] = await Promise.all([
    repository.getProviderProfile(id),
    repository.getProfileById(id),
    repository.getSpacesByProvider(id),
    repository.getBookingsByProvider(id, 200),
    repository.getAllTickets(200),
    repository.getLedgerEntriesByProvider(id),
    repository.getActiveCommissionRule(),
  ]);
  const hostBookings = filterConfirmedBookings(rawHostBookings);

  if (!provider || !profile) {
    notFound();
  }

  const customerProfiles = await repository.getProfilesByIds(hostBookings.map((b) => b.customer_id));
  const profileMap = new Map(customerProfiles.map((p) => [p.id, p]));
  const enrichedBookings = hostBookings.map((b) => ({
    ...b,
    customer: profileMap.get(b.customer_id) || b.customer,
  }));

  const bookingIds = new Set(hostBookings.map((b) => b.id));
  const spaceIdSet = new Set(spaces.map((s) => s.id));
  const relatedTickets = allTickets.filter(
    (t) => t.user_id === id || (t.booking_id && bookingIds.has(t.booking_id))
  );

  const totalEarnings = Math.round(
    hostBookings
      .filter((b) => b.status === 'completed' || b.status === 'confirmed')
      .reduce((sum, b) => sum + (Number(b.provider_payout_amount) || 0), 0) * 100
  ) / 100;

  const auditLogs = getLocalStore()
    .getAuditLogs()
    .filter((l) => l.target_id === id || (l.target_id && spaceIdSet.has(l.target_id)))
    .slice(0, 40);

  return (
    <div className="p-6 md:p-8">
      <HostDetailClient
        profile={profile}
        initialProvider={provider}
        initialSpaces={spaces}
        bookings={enrichedBookings}
        ledger={ledger}
        relatedTickets={relatedTickets}
        auditLogs={auditLogs}
        defaultCommissionRate={commissionRule.commissionRate}
        initialUnpaidBalance={0}
        initialTotalEarnings={totalEarnings}
      />
    </div>
  );
}
