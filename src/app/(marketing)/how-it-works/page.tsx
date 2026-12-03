import { repository } from '@/lib/db/supabase-repository';
import { HowItWorksClient } from './how-it-works-client';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export default async function HowItWorksPage() {
  const { guides } = await repository.getHowItWorksGuides(true);

  return <HowItWorksClient guides={guides} />;
}
