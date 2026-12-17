import { NextRequest, NextResponse } from 'next/server';
import { repository } from '@/lib/db/supabase-repository';
import { runFullBookingLifecycleSweep } from '@/lib/booking/pre-arrival-reminder';
import { authorizeCronRequest } from '@/lib/cron/auth';
import { notificationService } from '@/lib/notifications/notification-service';

export const dynamic = 'force-dynamic';

function cronAuthResponse(req: NextRequest): NextResponse | null {
  const result = authorizeCronRequest(req.headers.get('authorization'));
  if (result.authorized) return null;

  if (result.status === 503) {
    console.error('[Cron Cleanup] CRON_SECRET is not configured.');
  }

  return NextResponse.json(
    { error: result.error },
    { status: result.status, headers: { 'Cache-Control': 'no-store' } }
  );
}

/**
 * Scheduled Cron Worker Endpoint
 * Cleans up expired temporary 10-minute holds, stale OTPs, AND reconciles checkout/overstay lifecycles.
 */
export async function GET(req: NextRequest) {
  const authResponse = cronAuthResponse(req);
  if (authResponse) return authResponse;

  try {
    const result = await repository.cleanupExpiredHoldsAndOtps();
    const [{ monitor, preArrivalEmailsDispatched }, notifCleanup] = await Promise.all([
      runFullBookingLifecycleSweep(Date.now()),
      notificationService.cleanupOldNotifications(7),
    ]);

    if (monitor.errors.length > 0) {
      console.error('[Cron Cleanup] Lifecycle reconciliation errors:', monitor.errors);
    }

    await repository.recordAuditLog({
      operator_email: 'cron-worker',
      action: 'CRON_CLEANUP_EXECUTED',
      category: 'system',
      details: `Released ${result.expiredHolds} holds, ${result.expiredBookings} bookings expired, purged ${result.expiredOtps} OTPs, deleted ${notifCleanup.deletedCount} notifications (>7d). OverstayMonitor: preArrivalEmails=${preArrivalEmailsDispatched}, expiredNoShows=${monitor.expiredNoShows}, reminders=${monitor.reminders10mSent}, overdue=${monitor.markedOverdue}`,
    });

    return NextResponse.json(
      {
        status: monitor.errors.length === 0 ? 'ok' : 'error',
        cleaned: {
          ...result,
          expiredNotifications: notifCleanup.deletedCount,
        },
        checkoutMonitor: monitor,
        timestamp: new Date().toISOString(),
      },
      {
        status: monitor.errors.length === 0 ? 200 : 500,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error: unknown) {
    console.error('[Cron Cleanup] Failed to run cleanup and lifecycle sweep:', error);
    return NextResponse.json(
      { error: 'Cron cleanup and lifecycle reconciliation failed' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
