import { NextRequest, NextResponse } from 'next/server';
import { repository } from '@/lib/db/supabase-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';

export const dynamic = 'force-dynamic';

/**
 * Scheduled Cron Worker Endpoint
 * Cleans up expired temporary 10-minute holds, stale OTPs, AND reconciles checkout/overstay lifecycles.
 */
export async function GET(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers.get('authorization');

    if (cronSecret && authHeader !== `Bearer ${cronSecret}`) {
      return NextResponse.json({ error: 'Unauthorized cron trigger' }, { status: 401 });
    }

    const result = await repository.cleanupExpiredHoldsAndOtps();
    const monitor = await overstayRepo.runCheckoutAndOverstayReconciliation(Date.now());

    await repository.recordAuditLog({
      operator_email: 'cron-worker',
      action: 'CRON_CLEANUP_EXECUTED',
      category: 'system',
      details: `Released ${result.expiredHolds} holds, ${result.expiredBookings} bookings expired, purged ${result.expiredOtps} OTPs. OverstayMonitor: reminders=${monitor.reminders10mSent}, overdue=${monitor.markedOverdue}`,
    });

    return NextResponse.json({
      status: 'ok',
      cleaned: result,
      checkoutMonitor: monitor,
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
