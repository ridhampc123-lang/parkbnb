import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { redirect } from 'next/navigation';
import { HostOnboardingClient } from './onboarding-client';

export const dynamic = 'force-dynamic';

export default async function HostOnboardingPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const provider = await repository.getProviderProfile(session.user!.id);
  const profile = session.profile;

  return (
    <HostOnboardingClient
      provider={provider || null}
      profile={profile}
    />
  );
}
