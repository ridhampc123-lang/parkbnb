import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { messagingRepo } from '@/lib/messaging/messaging-repository';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const session = await getServerSession();
  const maintRes = await rejectIfMaintenanceForApi(session.isAuthenticated ? session.role : null);
  if (maintRes) return maintRes;
  const spaceId = req.nextUrl.searchParams.get('spaceId')?.trim() || '';
  if (!spaceId) {
    return NextResponse.json({ success: false, error: 'spaceId is required.' }, { status: 400 });
  }

  const userId = session.isAuthenticated && session.user ? session.user.id : null;

  const eligibility = await messagingRepo.getSpaceMessagingEligibility(spaceId, userId);

  return NextResponse.json(
    {
      success: true,
      ...eligibility,
    },
    { status: 200, headers: { 'Cache-Control': 'no-store' } }
  );
}
