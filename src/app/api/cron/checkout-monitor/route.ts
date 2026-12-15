import { NextRequest, NextResponse } from 'next/server';
import { repository } from '@/lib/db/supabase-repository';
import { runFullBookingLifecycleSweep } from '@/lib/booking/pre-arrival-reminder';
import { authorizeCronRequest } from '@/lib/cron/auth';

export const dynamic = 'force-dynamic';

function cronAuthResponse(req: NextRequest): NextResponse | null {
  const result = authorizeCronRequest(req.headers.get('authorization'));
  if (result.authorized) return null;

  if (result.status === 503) {
    console.error('[Checkout Monitor] CRON_SECRET is not configured.');
  }

  return NextResponse.json(
    { error: result.error },
    { status: result.status, headers: { 'Cache-Control': 'no-store' } }
  );
}

/**
 * Scheduled Checkout & Overstay Monitor Cron Endpoint.
 * Runs idempotently to dispatch 10-minute checkout reminders, enforce grace periods,
 * flag OVERDUE_UNCONFIRMED bookings, retry failed notifications, and clean expired holds.
 */
export async function GET(req: NextRequest) {
  const authResponse = cronAuthResponse(req);
  if (authResponse) return authResponse;

  try {
    const { monitor, preArrivalEmailsDispatched } = await runFullBookingLifecycleSweep(Date.now());
    const stats = { ...monitor, preArrivalEmailsDispatched };

    if (stats.errors.length > 0) {
      console.error('[Checkout Monitor] Lifecycle reconciliation errors:', stats.errors);
    }

    await repository.recordAuditLog({
      operator_email: 'cron-checkout-monitor',
      action: 'CHECKOUT_MONITOR_EXECUTED',
      category: 'system',
      details: `Scanned=${stats.scannedBookings}, PreArrivalEmails=${preArrivalEmailsDispatched}, ExpiredNoShows=${stats.expiredNoShows}, Reminders10m=${stats.reminders10mSent}, DueSent=${stats.checkoutDueSent}, Overdue=${stats.markedOverdue}, ExpiredHolds=${stats.expiredHoldsCleaned}, Retried=${stats.retriedNotifications}, Errors=${stats.errors.length}`,
    });

    return NextResponse.json(
      {
        status: stats.errors.length === 0 ? 'ok' : 'error',
        stats,
        timestamp: new Date().toISOString(),
      },
      {
        status: stats.errors.length === 0 ? 200 : 500,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error: unknown) {
    console.error('[Checkout Monitor] Failed to run lifecycle sweep:', error);
    return NextResponse.json(
      { error: 'Checkout and overstay reconciliation failed' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
