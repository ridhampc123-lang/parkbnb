import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { redirect } from 'next/navigation';
import { hasPermission } from '@/lib/auth/rbac';
import { VerificationsClient } from './verifications-client';

export const dynamic = 'force-dynamic';

export default async function VerificationsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'verification:approve_spaces')) {
    redirect('/admin');
  }

  const allSpaces = await repository.getAllSpaces();
  const pendingSpaces = allSpaces.filter(s => s.status === 'submitted');

  return <VerificationsClient initialSpaces={pendingSpaces} />;
}
