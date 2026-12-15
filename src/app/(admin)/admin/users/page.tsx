import { repository } from '@/lib/db/supabase-repository';
import { CustomerManagementClient } from './customer-management-client';
import { getServerSession } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { isStaffRole } from '@/lib/auth/rbac';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';

export const dynamic = 'force-dynamic';

export default async function AdminUsersPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [profiles, rawBookings, allVehicles] = await Promise.all([
    repository.getAllProfiles(500),
    repository.getAllBookings(500),
    repository.getAllVehicles(1000),
  ]);
  const bookings = filterConfirmedBookings(rawBookings);

  const activeProfiles = profiles.filter((p) => p.status !== 'deleted');

  // Single-pass O(V + B) grouping replaces N+1 getVehiclesByCustomer queries & O(U*B) scans
  const vehiclesByCustomer = new Map<string, typeof allVehicles>();
  for (const v of allVehicles) {
    const list = vehiclesByCustomer.get(v.customer_id);
    if (list) list.push(v);
    else vehiclesByCustomer.set(v.customer_id, [v]);
  }

  const bookingsByCustomer = new Map<string, typeof bookings>();
  for (const b of bookings) {
    const list = bookingsByCustomer.get(b.customer_id);
    if (list) list.push(b);
    else bookingsByCustomer.set(b.customer_id, [b]);
  }

  const users = activeProfiles.map((p) => {
    const vehicles = vehiclesByCustomer.get(p.id) || [];
    const custBookings = bookingsByCustomer.get(p.id) || [];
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
  });

  return <CustomerManagementClient initialCustomers={users} bookings={bookings} />;
}
