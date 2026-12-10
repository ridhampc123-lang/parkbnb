import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { messagingRepo } from '@/lib/messaging/messaging-repository';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const spaceId = req.nextUrl.searchParams.get('spaceId')?.trim() || '';
  if (!spaceId) {
    return NextResponse.json({ success: false, error: 'spaceId is required.' }, { status: 400 });
  }

  const session = await getServerSession();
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
