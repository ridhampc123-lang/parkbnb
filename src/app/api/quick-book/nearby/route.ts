import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { VehicleType } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Lightweight per-IP sliding window rate limiter for public Quick Book search
const searchHits = new Map<string, number[]>();
const SEARCH_WINDOW_MS = 60_000;
const MAX_SEARCH_REQ_PER_MIN = 90;

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const prev = (searchHits.get(ip) || []).filter((ts) => now - ts < SEARCH_WINDOW_MS);
  if (prev.length >= MAX_SEARCH_REQ_PER_MIN) {
    searchHits.set(ip, prev);
    return false;
  }
  prev.push(now);
  searchHits.set(ip, prev);
  if (searchHits.size > 500) {
    const oldestKey = searchHits.keys().next().value;
    if (oldestKey) searchHits.delete(oldestKey);
  }
  return true;
}

export async function GET(request: Request) {
  try {
    const maintRes = await rejectIfMaintenanceForApi();
    if (maintRes) return maintRes;
    const ip =
      request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      request.headers.get('x-real-ip') ||
      'unknown';

    if (!checkRateLimit(ip)) {
      return NextResponse.json(
        { success: false, error: 'Too many nearby search requests. Please wait a moment.' },
        { status: 429 }
      );
    }

    const { searchParams } = new URL(request.url);
    const latRaw = searchParams.get('lat');
    const lngRaw = searchParams.get('lng');
    const lat = latRaw !== null && latRaw !== '' ? Number(latRaw) : undefined;
    const lng = lngRaw !== null && lngRaw !== '' ? Number(lngRaw) : undefined;

    if (lat !== undefined && (isNaN(lat) || lat < -90 || lat > 90)) {
      return NextResponse.json({ success: false, error: 'Invalid latitude coordinate.' }, { status: 400 });
    }
    if (lng !== undefined && (isNaN(lng) || lng < -180 || lng > 180)) {
      return NextResponse.json({ success: false, error: 'Invalid longitude coordinate.' }, { status: 400 });
    }

    const cityId = searchParams.get('cityId') || undefined;
    const cityName = searchParams.get('cityName') || undefined;
    const destination = searchParams.get('destination') || undefined;
    const vehicleTypeRaw = searchParams.get('vehicleType') || undefined;
    const vehicleType =
      vehicleTypeRaw && vehicleTypeRaw !== 'all' ? (vehicleTypeRaw as VehicleType) : undefined;
    const sortByRaw = searchParams.get('sortBy') || 'distance_asc';
    const sortBy = (
      ['distance_asc', 'price_asc', 'price_desc'].includes(sortByRaw) ? sortByRaw : 'distance_asc'
    ) as 'distance_asc' | 'price_asc' | 'price_desc';
    const requestedRadiusKmRaw = searchParams.get('radiusKm');
    const requestedRadiusKm = requestedRadiusKmRaw ? Math.min(25, Math.max(1, Number(requestedRadiusKmRaw))) : undefined;
    const limit = Math.min(50, Math.max(1, Number(searchParams.get('limit') || 30)));

    const durationMinutesParam = Number(searchParams.get('durationMinutes') || 60);
    const durationMinutes = isNaN(durationMinutesParam)
      ? 60
      : Math.max(15, Math.min(24 * 60, Math.round(durationMinutesParam)));

    const startTimeParam = searchParams.get('startTime');
    const endTimeParam = searchParams.get('endTime');
    const nowMs = Date.now();
    const startIso = startTimeParam && !isNaN(new Date(startTimeParam).getTime())
      ? new Date(startTimeParam).toISOString()
      : new Date(nowMs).toISOString();
    const endIso = endTimeParam && !isNaN(new Date(endTimeParam).getTime())
      ? new Date(endTimeParam).toISOString()
      : new Date(new Date(startIso).getTime() + durationMinutes * 60_000).toISOString();

    let excludeCustomerId: string | undefined;
    try {
      const session = await getServerSession();
      if (session.isAuthenticated && session.user) {
        excludeCustomerId = session.user.id;
      }
    } catch {
      // Public unauthenticated browsing supported cleanly
    }

    const discovery = await quickBookService.discoverNearbyQuickBookSpaces({
      lat,
      lng,
      cityId,
      cityName,
      destination,
      startTime: startIso,
      endTime: endIso,
      vehicleType,
      sortBy,
      excludeCustomerId,
      requestedRadiusKm: requestedRadiusKm && !isNaN(requestedRadiusKm) ? requestedRadiusKm : undefined,
      limit,
    });

    return NextResponse.json(
      {
        success: true,
        globalConfig: discovery.globalConfig,
        matchedRadiusKm: discovery.matchedRadiusKm,
        radiusStepsTried: discovery.radiusStepsTried,
        cityName: discovery.cityName,
        startTime: startIso,
        endTime: endIso,
        durationMinutes,
        count: discovery.results.length,
        results: discovery.results,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error: any) {
    return NextResponse.json(
      { success: false, error: error?.message || 'Quick Book discovery failed', results: [] },
      { status: 500 }
    );
  }
}
