import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { HostCalendarClient } from './calendar-client';
import { filterConfirmedBookings } from '@/lib/booking/payment-visibility';
import { AvailabilityAuditLog, BookingHold, WeeklyScheduleRule } from '@/types/database';

export const dynamic = 'force-dynamic';

export default async function HostCalendarPage({
  searchParams,
}: {
  searchParams?: Promise<{ spaceId?: string }>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const resolvedParams = searchParams ? await searchParams : {};
  const store = getLocalStore();

  const [spaces, rawBookings, blocks] = await Promise.all([
    repository.getSpacesByProvider(session.user.id),
    repository.getBookingsByProvider(session.user.id),
    availabilityRepo.getProviderBlocks(session.user.id),
  ]);
  const bookings = filterConfirmedBookings(rawBookings);

  const weeklyRulesBySpace: Record<string, WeeklyScheduleRule[]> = {};
  const holdsBySpace: Record<string, BookingHold[]> = {};
  const auditLogsBySpace: Record<string, AvailabilityAuditLog[]> = {};

  await Promise.all(
    spaces.map(async (space) => {
      const [rules, logs] = await Promise.all([
        availabilityRepo.getWeeklyRules(space.id),
        availabilityRepo.getSpaceAuditLogs(space.id),
      ]);
      weeklyRulesBySpace[space.id] = rules;
      holdsBySpace[space.id] = [];
      auditLogsBySpace[space.id] = logs.slice(0, 20);
    })
  );

  return (
    <HostCalendarClient
      spaces={spaces}
      initialBookings={bookings}
      initialBlocks={blocks}
      initialWeeklyRulesBySpace={weeklyRulesBySpace}
      initialHoldsBySpace={holdsBySpace}
      initialAuditLogsBySpace={auditLogsBySpace}
      initialSelectedSpaceId={resolvedParams.spaceId}
    />
  );
}
