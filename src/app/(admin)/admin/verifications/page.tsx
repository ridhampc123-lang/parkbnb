import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { legalRepository } from '@/lib/legal/legal-repository';
import { redirect } from 'next/navigation';
import { hasPermission } from '@/lib/auth/rbac';
import { VerificationsClient } from './verifications-client';
import { WeeklyScheduleRule } from '@/types/database';
import { SpaceOwnerDetailsBundle } from '@/components/admin/space-full-details-panel';

export const dynamic = 'force-dynamic';

const PENDING_STATUSES = new Set(['submitted', 'under_review', 'more_info_needed']);

export default async function VerificationsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !hasPermission(session, 'verification:approve_spaces')) {
    redirect('/admin');
  }

  const [allSpaces, profiles, providerProfiles, commissionRule, countries, states] = await Promise.all([
    repository.getAllSpaces(500),
    repository.getAllProfiles(500),
    repository.getAllProviderProfiles(500),
    repository.getActiveCommissionRule(),
    locationRepo.getCountries(false),
    locationRepo.getStates(),
  ]);

  const queueSpaces = allSpaces.filter(
    (s) => PENDING_STATUSES.has(s.status) || s.status === 'rejected'
  );

  const profileMap = new Map(profiles.map((p) => [p.id, p]));
  const providerMap = new Map(providerProfiles.map((pr) => [pr.id, pr]));
  const countryMap = new Map(countries.map((c) => [c.id, c.name]));
  const stateMap = new Map(states.map((st) => [st.id, st.name]));

  const uniqueProviderIds = Array.from(new Set(queueSpaces.map((s) => s.provider_id)));

  const [weeklyResults, legalResults] = await Promise.all([
    Promise.all(
      queueSpaces.map(async (s) => {
        try {
          const rules = await availabilityRepo.getWeeklyRules(s.id);
          return [s.id, rules] as const;
        } catch {
          return [s.id, [] as WeeklyScheduleRule[]] as const;
        }
      })
    ),
    Promise.all(
      uniqueProviderIds.map(async (pid) => {
        const acceptances = await legalRepository.getUserLegalAcceptances(pid).catch(() => []);
        return [pid, acceptances] as const;
      })
    ),
  ]);

  const weeklyRulesBySpaceId: Record<string, WeeklyScheduleRule[]> = Object.fromEntries(weeklyResults);
  const legalByProvider = new Map(legalResults);

  const ownerBySpaceId: Record<string, SpaceOwnerDetailsBundle> = {};
  const regionBySpaceId: Record<string, { stateName?: string; countryName?: string }> = {};

  for (const s of queueSpaces) {
    const prov = providerMap.get(s.provider_id) || null;
    const prof = profileMap.get(s.provider_id) || null;
    const acceptances = legalByProvider.get(s.provider_id) || [];
    const matchingAcceptance =
      acceptances.find(
        (a) =>
          a.document_type === 'owner_responsibilities' &&
          (a.metadata as Record<string, unknown> | null)?.spaceId === s.id
      ) || acceptances.find((a) => a.document_type === 'owner_responsibilities');

    ownerBySpaceId[s.id] = {
      profile: prof,
      provider: prov,
      legalAcceptedAt: matchingAcceptance?.accepted_at || null,
    };

    regionBySpaceId[s.id] = {
      stateName: s.property?.state_id ? stateMap.get(s.property.state_id) : undefined,
      countryName: s.property?.country_id ? countryMap.get(s.property.country_id) : undefined,
    };
  }

  return (
    <VerificationsClient
      initialSpaces={queueSpaces}
      ownerBySpaceId={ownerBySpaceId}
      regionBySpaceId={regionBySpaceId}
      weeklyRulesBySpaceId={weeklyRulesBySpaceId}
      defaultCommissionRate={commissionRule.commissionRate}
    />
  );
}
