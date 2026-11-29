import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { HostSpacesClient } from './host-spaces-client';
import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default async function HostSpacesPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const spaces = await repository.getSpacesByProvider(session.user.id);

  return <HostSpacesClient spaces={spaces} />;
}
