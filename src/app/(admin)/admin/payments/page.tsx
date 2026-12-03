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

  const [ledger, summary, refunds, hosts, bookings, profiles] = await Promise.all([
    repository.getAllLedgerEntries(500),
    repository.getAdminCommissionSummary(),
    cancellationRepo.getRefunds(),
    repository.getAllHosts(),
    repository.getAllBookings(500),
    repository.getAllProfiles(),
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

  const hostCommissionRows = hosts.map((h) => {
    const hostBookings = bookings.filter(
      (b) =>
        b.provider_id === h.provider.id &&
        (b.status === 'confirmed' || b.status === 'active' || b.status === 'completed')
    );
    const adminCommissionGenerated = hostBookings.reduce(
      (sum, b) => sum + Number(b.platform_fee || 0) + Number(b.tax_amount || 0),
      0
    );
    const grossBookingVolume = hostBookings.reduce((sum, b) => sum + Number(b.total_amount || 0), 0);

    return {
      hostId: h.provider.id,
      ownerPublicId: h.provider.owner_public_id || h.provider.id.slice(0, 12),
      ownerName: h.provider.business_name || h.profile.full_name,
      contactName: h.profile.full_name,
      email: h.profile.email || null,
      phone: h.profile.phone || null,
      commissionRate: h.provider.commission_rate ?? summary.defaultCommissionRate,
      isCustomRate: h.provider.commission_rate !== undefined && h.provider.commission_rate !== null,
      grossBookingVolume: Math.round(grossBookingVolume * 100) / 100,
      adminCommissionGenerated: Math.round(adminCommissionGenerated * 100) / 100,
      hostEarnings: h.totalEarnings,
      unpaidBalance: h.unpaidBalance,
    };
  });

  return (
    <PaymentsClient
      initialSummary={summary}
      initialLedger={ledger}
      initialRefunds={enrichedRefunds}
      initialHostRows={hostCommissionRows}
    />
  );
}
