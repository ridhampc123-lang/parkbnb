import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';

const MAINTENANCE_EXEMPT_API_PREFIXES = [
  '/api/admin/',
  '/api/maintenance/status',
  '/api/realtime/stream',
  '/api/realtime/sync',
  '/api/webhooks/',
  '/api/cron/',
  // Routes also invoked by Admin Console; these enforce staff-only during maintenance inside their route handlers
  '/api/upload',
  '/api/locations/',
  '/api/realtime/booking/',
];

let cachedMaintenance: { active: boolean; expiresAt: number } | null = null;

async function isMaintenanceModeActive(
  request: NextRequest,
  supabaseUrl?: string,
  supabaseAnonKey?: string
): Promise<boolean> {
  if (cachedMaintenance && Date.now() < cachedMaintenance.expiresAt) {
    return cachedMaintenance.active;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1200);

  try {
    if (supabaseUrl && supabaseAnonKey) {
      const base = supabaseUrl.replace(/\/$/, '');
      const restHeaders = {
        apikey: supabaseAnonKey,
        Authorization: `Bearer ${supabaseAnonKey}`,
      };
      const restUrl = `${base}/rest/v1/platform_settings?id=eq.default&select=emergency_maintenance_mode`;
      const res = await fetch(restUrl, {
        headers: restHeaders,
        cache: 'no-store',
        signal: controller.signal,
      });
      if (res.ok) {
        const rows = (await res.json()) as Array<{ emergency_maintenance_mode?: boolean }>;
        if (Array.isArray(rows) && rows.length > 0) {
          const active = Boolean(rows[0]?.emergency_maintenance_mode);
          cachedMaintenance = { active, expiresAt: Date.now() + 15_000 };
          return active;
        }
      }

      // Fallback when `platform_settings` is not yet migrated: read live maintenance marker row
      const markerUrl = `${base}/rest/v1/legal_business_settings?id=eq.system_maintenance&select=brand_name`;
      const markerRes = await fetch(markerUrl, {
        headers: restHeaders,
        cache: 'no-store',
        signal: controller.signal,
      });
      if (markerRes.ok) {
        const rows = (await markerRes.json()) as Array<{ brand_name?: string }>;
        if (Array.isArray(rows) && rows.length > 0) {
          const active = rows[0]?.brand_name === 'MAINTENANCE_ON';
          cachedMaintenance = { active, expiresAt: Date.now() + 15_000 };
          return active;
        }
      }
    }

    // Local store mode: query lightweight internal status route
    if (request.headers.get('x-mw-maintenance-check') === '1') {
      return false;
    }
    const statusUrl = new URL('/api/maintenance/status', request.url);
    const res = await fetch(statusUrl, {
      headers: { 'x-mw-maintenance-check': '1' },
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = (await res.json()) as { maintenanceMode?: boolean };
      const active = Boolean(data?.maintenanceMode);
      cachedMaintenance = { active, expiresAt: Date.now() + 15_000 };
      return active;
    }
  } catch {
    // Non-blocking fallback: server layouts & actions also enforce maintenance lock
  } finally {
    clearTimeout(timeout);
  }

  return false;
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Fast-path: never block service workers, manifest, or maintenance status probe
  if (
    pathname === '/sw.js' ||
    pathname === '/firebase-messaging-sw.js' ||
    pathname === '/manifest.json' ||
    pathname === '/api/maintenance/status'
  ) {
    return NextResponse.next({ request });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  const isAdminPath = pathname === '/admin' || pathname.startsWith('/admin/');
  const isMaintenancePage = pathname === '/maintenance';
  const isExemptApi = MAINTENANCE_EXEMPT_API_PREFIXES.some((prefix) =>
    pathname.startsWith(prefix)
  );

  const isRscRequest =
    request.headers.get('rsc') === '1' ||
    request.headers.get('next-router-prefetch') === '1' ||
    request.nextUrl.searchParams.has('_rsc');

  // Root-level Maintenance Mode Enforcement (blocks Customer, Owner, Public & non-exempt APIs)
  if (!isAdminPath && !isMaintenancePage && !isExemptApi) {
    const maintenanceActive = await isMaintenanceModeActive(request, url, anonKey);
    if (maintenanceActive) {
      if (pathname.startsWith('/api/')) {
        return NextResponse.json(
          {
            error: 'ParkBnB is currently under scheduled maintenance.',
            maintenanceMode: true,
          },
          {
            status: 503,
            headers: {
              'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
            },
          }
        );
      }

      // IMPORTANT: Never rewrite Next.js RSC Flight requests (`rsc: 1` / `?_rsc=...`) to `/maintenance`,
      // because returning a mismatched `/maintenance` segment tree to an active route shell causes
      // Next.js App Router to unmount into a blank white screen. Let the route's own layout
      // render `<MaintenanceScreen />` inside its matching tree instead.
      if (!isRscRequest) {
        const maintenanceUrl = new URL('/maintenance', request.url);
        const rewriteRes = NextResponse.rewrite(maintenanceUrl);
        rewriteRes.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
        rewriteRes.headers.set('X-Frame-Options', 'DENY');
        rewriteRes.headers.set('X-Content-Type-Options', 'nosniff');
        rewriteRes.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
        return rewriteRes;
      }
    }
  }

  // Fast-path: remaining API endpoints don't need middleware Supabase auth roundtrips
  if (pathname.startsWith('/api/')) {
    const apiRes = NextResponse.next({ request });
    apiRes.headers.set('X-Frame-Options', 'DENY');
    apiRes.headers.set('X-Content-Type-Options', 'nosniff');
    apiRes.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    return apiRes;
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  const authToken = request.cookies.get('parkbnb_auth_token')?.value;
  const hasLocalAuth = Boolean(authToken && authToken.length > 10);
  const hasSupabaseSessionCookie = request.cookies
    .getAll()
    .some((c) => c.name.startsWith('sb-') && c.name.includes('auth-token') && c.value.length > 0);
  const isPrefetch =
    request.headers.get('next-router-prefetch') === '1' ||
    request.headers.get('purpose') === 'prefetch';

  let supabaseUser = null;

  // Only invoke remote supabase.auth.getUser() when an actual Supabase session cookie exists and this isn't a link prefetch
  if (url && anonKey && hasSupabaseSessionCookie && !isPrefetch) {
    try {
      const supabase = createServerClient(url, anonKey, {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet: Array<{ name: string; value: string; options?: any }>) {
            cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
            supabaseResponse = NextResponse.next({
              request,
            });
            cookiesToSet.forEach(({ name, value, options }) =>
              supabaseResponse.cookies.set(name, value, options)
            );
          },
        },
      });

      // Refresh auth session
      const { data } = await supabase.auth.getUser();
      supabaseUser = data.user;
    } catch {
      // Non-blocking in case of temporary network glitches
    }
  }

  const isAuthenticated = Boolean(supabaseUser || hasLocalAuth || (isPrefetch && hasSupabaseSessionCookie));

  // 1. Protect Customer Portal routes (/account/*)
  if (pathname.startsWith('/account')) {
    if (!isAuthenticated) {
      const loginUrl = new URL('/login', request.url);
      loginUrl.searchParams.set('redirect', pathname);
      return NextResponse.redirect(loginUrl);
    }
  }

  // 2. Protect Host / Owner Portal routes (/host/*)
  if (pathname.startsWith('/host')) {
    if (!isAuthenticated) {
      const loginUrl = new URL('/login', request.url);
      loginUrl.searchParams.set('redirect', pathname);
      return NextResponse.redirect(loginUrl);
    }
  }

  // 3. Protect Admin Console routes (/admin/*)
  if (pathname.startsWith('/admin') && !pathname.startsWith('/admin/login')) {
    if (!isAuthenticated) {
      const adminLoginUrl = new URL('/admin/login', request.url);
      adminLoginUrl.searchParams.set('redirect', pathname);
      return NextResponse.redirect(adminLoginUrl);
    }
  }

  // 4. Response with Security Headers
  supabaseResponse.headers.set('X-Frame-Options', 'DENY');
  supabaseResponse.headers.set('X-Content-Type-Options', 'nosniff');
  supabaseResponse.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');

  return supabaseResponse;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
