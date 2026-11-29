import { repository } from '@/lib/db/supabase-repository';
import { CustomerManagementClient } from './customer-management-client';

export const dynamic = 'force-dynamic';

export default async function AdminUsersPage() {
  const profiles = await repository.getAllProfiles();
  const customerProfiles = profiles.filter(p => p.role === 'customer');
  const bookings = await repository.getAllBookings();

  const customers = await Promise.all(
    customerProfiles.map(async (p) => {
      const vehicles = await repository.getVehiclesByCustomer(p.id);
      const custBookings = bookings.filter((b) => b.customer_id === p.id);
      const lifetimeSpend = custBookings
        .filter((b) => b.status === 'confirmed' || b.status === 'completed' || b.status === 'active')
        .reduce((sum, b) => sum + b.total_amount, 0);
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

  return (
    <CustomerManagementClient
      initialCustomers={customers}
      bookings={bookings}
    />
  );
}
