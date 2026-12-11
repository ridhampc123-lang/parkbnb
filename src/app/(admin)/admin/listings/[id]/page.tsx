import { notFound, redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { legalRepository } from '@/lib/legal/legal-repository';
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
    spaceBookingsRaw,
    weeklyRules,
    blocks,
    availLogs,
    allTickets,
    commissionRule,
    countries,
    states,
    legalAcceptances,
  ] = await Promise.all([
    repository.getProfileById(space.provider_id),
    repository.getProviderProfile(space.provider_id),
    repository.getBookingsBySpace(id, 150),
    availabilityRepo.getWeeklyRules(id),
    availabilityRepo.getSpaceBlocks(id),
    availabilityRepo.getSpaceAuditLogs(id),
    repository.getAllTickets(200),
    repository.getActiveCommissionRule(),
    locationRepo.getCountries(false),
    locationRepo.getStates(),
    legalRepository.getUserLegalAcceptances(space.provider_id).catch(() => []),
  ]);

  const resolvedRegion = {
    stateName: space.property?.state_id
      ? states.find((st) => st.id === space.property?.state_id)?.name
      : undefined,
    countryName: space.property?.country_id
      ? countries.find((c) => c.id === space.property?.country_id)?.name
      : undefined,
  };

  const matchingLegal =
    legalAcceptances.find(
      (a) =>
        a.document_type === 'owner_responsibilities' &&
        (a.metadata as Record<string, unknown> | null)?.spaceId === space.id
    ) || legalAcceptances.find((a) => a.document_type === 'owner_responsibilities');

  const store = getLocalStore();
  const spaceReviewsRaw = store.getAllReviews().filter((r) => r.space_id === id);
  const relatedCustomerIds = [
    ...spaceBookingsRaw.map((b) => b.customer_id),
    ...spaceReviewsRaw.map((r) => r.customer_id),
  ];
  const customerProfiles = await repository.getProfilesByIds(relatedCustomerIds);
  const profileMap = new Map(customerProfiles.map((p) => [p.id, p]));

  const spaceBookings = spaceBookingsRaw.map((b) => ({
    ...b,
    customer: profileMap.get(b.customer_id) || b.customer,
  }));

  const bookingIds = new Set(spaceBookings.map((b) => b.id));
  const relatedTickets = allTickets.filter(
    (t) => t.user_id === space.provider_id || (t.booking_id && bookingIds.has(t.booking_id))
  );
  const reviews = spaceReviewsRaw.map((r) => ({
    ...r,
    customer: profileMap.get(r.customer_id) || r.customer,
  }));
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
        resolvedRegion={resolvedRegion}
        legalAcceptedAt={matchingLegal?.accepted_at || null}
      />
    </div>
  );
}
