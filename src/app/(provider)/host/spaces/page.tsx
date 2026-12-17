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
  const needsReasonLookup = spaces.some(
    (s) => (s.status === 'rejected' || s.status === 'more_info_needed') && !s.rejection_reason
  );

  let enrichedSpaces = spaces;
  if (needsReasonLookup) {
    const logs = await repository.getAuditLogs(250).catch(() => []);
    const reasonBySpaceId = new Map<string, string>();
    for (const log of logs) {
      if (log.action === 'SPACE_REJECTED' && log.target_id && !reasonBySpaceId.has(log.target_id)) {
        reasonBySpaceId.set(log.target_id, log.details);
      }
    }
    enrichedSpaces = spaces.map((s) =>
      (s.status === 'rejected' || s.status === 'more_info_needed') && !s.rejection_reason
        ? { ...s, rejection_reason: reasonBySpaceId.get(s.id) || null }
        : s
    );
  }

  return <HostSpacesClient spaces={enrichedSpaces} />;
}
