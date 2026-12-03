import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { DisputesClient } from './disputes-client';

export const dynamic = 'force-dynamic';

export default async function AdminDisputesPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [tickets, profiles, bookings, spaces] = await Promise.all([
    repository.getAllTickets(),
    repository.getAllProfiles(),
    repository.getAllBookings(500),
    repository.getAllSpaces(),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const bookingMap = new Map(bookings.map((b) => [b.id, b]));
  const spaceMap = new Map(spaces.map((s) => [s.id, s]));

  const enrichedTickets = tickets.map((t) => {
    const reporter = profileMap.get(t.user_id);
    const bk = t.booking_id ? bookingMap.get(t.booking_id) : undefined;
    const spc = bk ? spaceMap.get(bk.space_id) : undefined;
    const owner = bk ? profileMap.get(bk.provider_id) : undefined;

    return {
      ...t,
      reporterName: reporter?.full_name || 'User',
      reporterEmail: reporter?.email || null,
      reporterPhone: reporter?.phone || null,
      reporterPublicId: reporter?.customer_public_id || null,
      reporterRole: reporter?.role || 'customer',
      bookingRef: bk?.booking_reference || null,
      bookingTotal: bk?.total_amount ?? null,
      spaceId: spc?.id || bk?.space_id || null,
      spaceTitle: spc?.title || null,
      ownerId: bk?.provider_id || null,
      ownerName: owner?.full_name || null,
      ownerPhone: owner?.phone || null,
    };
  });

  return (
    <div className="p-6 md:p-8">
      <DisputesClient initialTickets={enrichedTickets} />
    </div>
  );
}
