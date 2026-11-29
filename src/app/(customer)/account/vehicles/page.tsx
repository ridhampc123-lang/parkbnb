import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { redirect } from 'next/navigation';
import { VehiclesClient } from './vehicles-client';

export const dynamic = 'force-dynamic';

export default async function VehiclesPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const vehicles = await repository.getVehiclesByCustomer(session.user.id);

  return <VehiclesClient initialVehicles={vehicles} />;
}
