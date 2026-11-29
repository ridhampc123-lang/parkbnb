import { repository } from '@/lib/db/supabase-repository';
import { HostManagementClient } from './host-management-client';

export const dynamic = 'force-dynamic';

export default async function AdminHostsPage() {
  const hosts = await repository.getAllHosts();

  return <HostManagementClient initialHosts={hosts} />;
}
