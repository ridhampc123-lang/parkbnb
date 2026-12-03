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

  const [spaces, profiles, hosts, commissionRule] = await Promise.all([
    repository.getAllSpaces(),
    repository.getAllProfiles(),
    repository.getAllHosts(),
    repository.getActiveCommissionRule(),
  ]);

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const hostMap = new Map(hosts.map((h) => [h.provider.id, h]));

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
      const h = hostMap.get(s.provider_id);
      const prof = h?.profile || profileMap.get(s.provider_id);
      ownerMeta[s.provider_id] = {
        name: h?.provider?.business_name || prof?.full_name || 'Verified Owner',
        email: prof?.email || '',
        phone: prof?.phone || '',
        ownerPublicId: h?.provider?.owner_public_id || s.owner_public_id || '',
        commissionRate: h?.provider?.commission_rate ?? commissionRule.commissionRate,
      };
    }
  }

  return <ListingsClient initialSpaces={spaces} ownerMeta={ownerMeta} />;
}
