import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession, isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { redirect } from 'next/navigation';
import { HostSettingsClient } from './settings-client';

export const dynamic = 'force-dynamic';

export default async function HostSettingsPage() {
  const session = await getServerSession();
  if (!hasVerifiedSession(session) || !session.user || !session.profile) {
    redirect('/login');
  }
  if (isStaffRole(session.role)) {
    redirect('/admin');
  }
  if (session.role === 'customer') {
    redirect('/account/profile');
  }

  const provider = await repository.getProviderProfile(session.user.id);
  const profile = session.profile;

  return (
    <HostSettingsClient
      provider={provider || null}
      profile={profile}
    />
  );
}
