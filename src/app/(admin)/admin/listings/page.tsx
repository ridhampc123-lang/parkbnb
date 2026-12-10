import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { ListingsClient } from './listings-client';

export const dynamic = 'force-dynamic';

export default async function AdminListingsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [spaces, profiles, providerProfiles, commissionRule] = await Promise.all([
    repository.getAllSpaces(500),
    repository.getAllProfiles(500),
    repository.getAllProviderProfiles(500),
    repository.getActiveCommissionRule(),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const providerMap = new Map(providerProfiles.map((pr) => [pr.id, pr]));

  const ownerMeta: Record<
    string,
    {
      name: string;
      email: string;
      phone: string;
      ownerPublicId: string;
      commissionRate: number;
    }
  > = {};

  for (const s of spaces) {
    if (!ownerMeta[s.provider_id]) {
      const prov = providerMap.get(s.provider_id);
      const prof = profileMap.get(s.provider_id);
      ownerMeta[s.provider_id] = {
        name: prov?.business_name || prof?.full_name || 'Verified Owner',
        email: prof?.email || '',
        phone: prof?.phone || '',
        ownerPublicId: prov?.owner_public_id || s.owner_public_id || '',
        commissionRate: prov?.commission_rate ?? commissionRule.commissionRate,
      };
    }
  }

  return <ListingsClient initialSpaces={spaces} ownerMeta={ownerMeta} />;
}
