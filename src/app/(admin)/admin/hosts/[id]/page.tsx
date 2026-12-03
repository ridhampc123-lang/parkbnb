import { notFound, redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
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
  const [hosts, profile, allBookings, allProfiles, allTickets, ledger, commissionRule] = await Promise.all([
    repository.getAllHosts(),
    repository.getProfileById(id),
    repository.getAllBookings(500),
    repository.getAllProfiles(),
    repository.getAllTickets(),
    repository.getLedgerEntriesByProvider(id),
    repository.getActiveCommissionRule(),
  ]);

  const matched = hosts.find((h) => h.provider.id === id);
  const provider = matched?.provider || (await repository.getProviderProfile(id));
  const resolvedProfile = matched?.profile || profile;

  if (!provider || !resolvedProfile) {
    notFound();
  }

  const spaces = matched?.spaces || (await repository.getSpacesByProvider(id));
  const hostBookings = allBookings.filter(
    (b) => b.provider_id === id || spaces.some((s) => s.id === b.space_id)
  );
  const profileMap = new Map(allProfiles.map((p) => [p.id, p]));
  const enrichedBookings = hostBookings.map((b) => ({
    ...b,
    customer: profileMap.get(b.customer_id) || b.customer,
  }));

  const bookingIds = new Set(hostBookings.map((b) => b.id));
  const relatedTickets = allTickets.filter(
    (t) => t.user_id === id || (t.booking_id && bookingIds.has(t.booking_id))
  );

  const auditLogs = getLocalStore()
    .getAuditLogs()
    .filter((l) => l.target_id === id || spaces.some((s) => s.id === l.target_id))
    .slice(0, 40);

  return (
    <div className="p-6 md:p-8">
      <HostDetailClient
        profile={resolvedProfile}
        initialProvider={provider}
        initialSpaces={spaces}
        bookings={enrichedBookings}
        ledger={ledger}
        relatedTickets={relatedTickets}
        auditLogs={auditLogs}
        defaultCommissionRate={commissionRule.commissionRate}
        initialUnpaidBalance={matched?.unpaidBalance || 0}
        initialTotalEarnings={matched?.totalEarnings || 0}
      />
    </div>
  );
}
