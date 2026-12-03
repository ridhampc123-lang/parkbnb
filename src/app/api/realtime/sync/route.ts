import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { realtimeBus } from '@/lib/realtime/event-bus';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const session = await getServerSession();
  const userId = session.isAuthenticated && session.user ? session.user.id : null;
  const role = session.isAuthenticated ? session.role : 'guest';

  const { searchParams } = new URL(request.url);
  const sinceRev = Number(searchParams.get('sinceRev') || '0');
  const currentRevision = realtimeBus.getRevision();

  const events =
    Number.isFinite(sinceRev) && sinceRev > 0
      ? realtimeBus.getEventsSince(sinceRev, userId, role)
      : [];

  return NextResponse.json(
    {
      success: true,
      revision: currentRevision,
      changed: events.length > 0,
      events,
      timestamp: new Date().toISOString(),
    },
    {
      status: 200,
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
      },
    }
  );
}
