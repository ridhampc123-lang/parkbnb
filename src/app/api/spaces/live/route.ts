import { NextResponse } from 'next/server';
import { repository } from '@/lib/db/supabase-repository';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

export async function GET() {
  try {
    const spaces = await repository.getApprovedSpaces();
    return NextResponse.json(
      {
        success: true,
        count: spaces.length,
        spaces,
        timestamp: new Date().toISOString(),
      },
      {
        status: 200,
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }
    );
  } catch (error: any) {
    console.error('Failed to fetch live approved spaces:', error);
    return NextResponse.json(
      {
        success: false,
        error: error?.message || 'Failed to fetch live spaces',
        spaces: [],
      },
      { status: 500 }
    );
  }
}
