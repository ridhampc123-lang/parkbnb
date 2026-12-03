import { repository } from '@/lib/db/supabase-repository';
import { CustomerManagementClient } from './customer-management-client';
import { getServerSession } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { isStaffRole } from '@/lib/auth/rbac';

export const dynamic = 'force-dynamic';

export default async function AdminUsersPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [profiles, bookings] = await Promise.all([
    repository.getAllProfiles(),
    repository.getAllBookings(500),
  ]);

  const activeProfiles = profiles.filter((p) => p.status !== 'deleted');

  const users = await Promise.all(
    activeProfiles.map(async (p) => {
      const vehicles = await repository.getVehiclesByCustomer(p.id);
      const custBookings = bookings.filter((b) => b.customer_id === p.id);
      const lifetimeSpend = custBookings
        .filter((b) => b.status === 'confirmed' || b.status === 'completed' || b.status === 'active')
        .reduce((sum, b) => sum + Number(b.total_amount || 0), 0);
      const activeBookingsCount = custBookings.filter(
        (b) => b.status === 'confirmed' || b.status === 'active'
      ).length;

      return {
        ...p,
        vehicles,
        totalBookings: custBookings.length,
        lifetimeSpend: Math.round(lifetimeSpend * 100) / 100,
        activeBookingsCount,
      };
    })
  );

  return <CustomerManagementClient initialCustomers={users} bookings={bookings} />;
}
