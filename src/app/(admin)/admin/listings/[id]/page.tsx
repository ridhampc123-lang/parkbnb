import { notFound, redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { ListingDetailClient } from './listing-detail-client';

export const dynamic = 'force-dynamic';

export default async function AdminListingDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const { id } = await params;
  const space = await repository.getSpaceById(id);
  if (!space) {
    notFound();
  }

  const [
    ownerProfile,
    ownerProvider,
    allBookings,
    allProfiles,
    weeklyRules,
    blocks,
    availLogs,
    allTickets,
    commissionRule,
  ] = await Promise.all([
    repository.getProfileById(space.provider_id),
    repository.getProviderProfile(space.provider_id),
    repository.getAllBookings(500),
    repository.getAllProfiles(),
    availabilityRepo.getWeeklyRules(id),
    availabilityRepo.getSpaceBlocks(id),
    availabilityRepo.getSpaceAuditLogs(id),
    repository.getAllTickets(),
    repository.getActiveCommissionRule(),
  ]);

  const store = getLocalStore();
  const profileMap = new Map(allProfiles.map((p) => [p.id, p]));
  const spaceBookings = allBookings
    .filter((b) => b.space_id === id)
    .map((b) => ({
      ...b,
      customer: profileMap.get(b.customer_id) || b.customer,
    }));

  const bookingIds = new Set(spaceBookings.map((b) => b.id));
  const relatedTickets = allTickets.filter(
    (t) => t.user_id === space.provider_id || (t.booking_id && bookingIds.has(t.booking_id))
  );
  const reviews = store
    .getAllReviews()
    .filter((r) => r.space_id === id)
    .map((r) => ({ ...r, customer: profileMap.get(r.customer_id) || r.customer }));
  const auditLogs = store
    .getAuditLogs()
    .filter((l) => l.target_id === id || bookingIds.has(l.target_id || ''))
    .slice(0, 30);

  return (
    <div className="p-6 md:p-8">
      <ListingDetailClient
        initialSpace={space}
        ownerProfile={ownerProfile || null}
        ownerProvider={ownerProvider || null}
        bookings={spaceBookings}
        weeklyRules={weeklyRules}
        blocks={blocks}
        availabilityLogs={availLogs}
        relatedTickets={relatedTickets}
        reviews={reviews}
        auditLogs={auditLogs}
        defaultCommissionRate={commissionRule.commissionRate}
        gstRate={commissionRule.gstRate}
      />
    </div>
  );
}
