import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { PaymentsClient } from './payments-client';

export const dynamic = 'force-dynamic';

export default async function AdminPaymentsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [ledger, summary, refunds, providerProfiles, bookings, profiles] = await Promise.all([
    repository.getAllLedgerEntries(500),
    repository.getAdminCommissionSummary(),
    cancellationRepo.getRefunds(),
    repository.getAllProviderProfiles(500),
    repository.getAllBookings(500),
    repository.getAllProfiles(500),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const bookingMap = new Map(bookings.map((b) => [b.id, b]));

  const enrichedRefunds = refunds.map((r) => {
    const bk = r.booking || bookingMap.get(r.booking_id);
    const custId = bk?.customer_id || '';
    const cust = custId ? profileMap.get(custId) : undefined;
    return {
      ...r,
      customerIdResolved: custId,
      customerFullName: cust?.full_name || bk?.customer_display_name || 'Customer',
      customerEmail: cust?.email || null,
      customerPhone: cust?.phone || null,
      customerPublicId: cust?.customer_public_id || bk?.customer_public_id || custId,
    };
  });

  // Single-pass O(B) aggregation per provider
  const hostStatsMap = new Map<string, { gross: number; commission: number; payout: number }>();
  for (const b of bookings) {
    if (b.status !== 'confirmed' && b.status !== 'active' && b.status !== 'completed') continue;
    const cur = hostStatsMap.get(b.provider_id) || { gross: 0, commission: 0, payout: 0 };
    cur.gross += Number(b.total_amount || 0);
    cur.commission += Number(b.platform_fee || 0) + Number(b.tax_amount || 0);
    if (b.status === 'confirmed' || b.status === 'completed') {
      cur.payout += Number(b.provider_payout_amount || 0);
    }
    hostStatsMap.set(b.provider_id, cur);
  }

  const hostCommissionRows = providerProfiles
    .map((prov) => {
      const prof = profileMap.get(prov.id);
      if (!prof || prof.role !== 'provider') return null;
      const stats = hostStatsMap.get(prov.id) || { gross: 0, commission: 0, payout: 0 };

      return {
        hostId: prov.id,
        ownerPublicId: prov.owner_public_id || prov.id.slice(0, 12),
        ownerName: prov.business_name || prof.full_name,
        contactName: prof.full_name,
        email: prof.email || null,
        phone: prof.phone || null,
        commissionRate: prov.commission_rate ?? summary.defaultCommissionRate,
        isCustomRate: prov.commission_rate !== undefined && prov.commission_rate !== null,
        grossBookingVolume: Math.round(stats.gross * 100) / 100,
        adminCommissionGenerated: Math.round(stats.commission * 100) / 100,
        hostEarnings: Math.round(stats.payout * 100) / 100,
        unpaidBalance: 0,
      };
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row));

  return (
    <PaymentsClient
      initialSummary={summary}
      initialLedger={ledger}
      initialRefunds={enrichedRefunds}
      initialHostRows={hostCommissionRows}
    />
  );
}
