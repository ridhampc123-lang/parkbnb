import { NextRequest, NextResponse } from 'next/server';
import { repository } from '@/lib/db/supabase-repository';
import { runFullBookingLifecycleSweep } from '@/lib/booking/pre-arrival-reminder';

export const dynamic = 'force-dynamic';

/**
 * Scheduled Checkout & Overstay Monitor Cron Endpoint.
 * Runs idempotently to dispatch 10-minute checkout reminders, enforce grace periods,
 * flag OVERDUE_UNCONFIRMED bookings, retry failed notifications, and clean expired holds.
 */
export async function GET(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers.get('authorization');

    if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized cron trigger' }, { status: 401 });
    }

    const { monitor, preArrivalEmailsDispatched } = await runFullBookingLifecycleSweep(Date.now());
    const stats = { ...monitor, preArrivalEmailsDispatched };

    await repository.recordAuditLog({
      operator_email: 'cron-checkout-monitor',
      action: 'CHECKOUT_MONITOR_EXECUTED',
      category: 'system',
      details: `Scanned=${stats.scannedBookings}, PreArrivalEmails=${preArrivalEmailsDispatched}, ExpiredNoShows=${stats.expiredNoShows}, Reminders10m=${stats.reminders10mSent}, DueSent=${stats.checkoutDueSent}, Overdue=${stats.markedOverdue}, ExpiredHolds=${stats.expiredHoldsCleaned}, Retried=${stats.retriedNotifications}, Errors=${stats.errors.length}`,
    });

    return NextResponse.json({
      status: 'ok',
      stats,
      timestamp: new Date().toISOString(),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  return GET(req);
}
