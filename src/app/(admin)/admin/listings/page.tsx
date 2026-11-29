import { repository } from '@/lib/db/supabase-repository';
import { ListingsClient } from './listings-client';

export const dynamic = 'force-dynamic';

export default async function AdminListingsPage() {
  const spaces = await repository.getAllSpaces();

  return <ListingsClient initialSpaces={spaces} />;
}
