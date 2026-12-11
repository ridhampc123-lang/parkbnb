import { NextResponse } from 'next/server';
import { getServerSession } from '@/lib/auth/session';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { BookingHold } from '@/types/database';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

async function fetchHoldRecord(holdId: string): Promise<BookingHold | null> {
  if (getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test') {
    const supabase = getSupabaseServiceRoleClient();
    if (supabase) {
      const { data } = await supabase.from('booking_holds').select('*').eq('id', holdId).maybeSingle();
      if (data) return data as BookingHold;
    }
  }
  return getLocalStore().getHoldById(holdId) || null;
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session.isAuthenticated || !session.user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const maintRes = await rejectIfMaintenanceForApi(session.role);
    if (maintRes) return maintRes;

    const { id } = await context.params;
    const hold = await fetchHoldRecord(id);
    if (!hold) {
      return NextResponse.json({ success: false, error: 'Hold not found' }, { status: 404 });
    }

    const isAdmin = ['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role);
    if (hold.customer_id !== session.user.id && !isAdmin) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    const remainingSeconds = Math.max(0, Math.floor((new Date(hold.expires_at).getTime() - Date.now()) / 1000));
    const expired = !hold.is_active || remainingSeconds <= 0 || hold.status === 'expired';
    if (expired && hold.is_active) {
      await quickBookService.markHoldExpired(hold);
    }

    return NextResponse.json(
      {
        success: true,
        hold: {
          ...hold,
          is_active: !expired,
          status: expired ? (hold.status === 'converted' ? 'converted' : 'expired') : hold.status || 'active',
        },
        remainingSeconds,
        expired,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || 'Hold check failed' }, { status: 500 });
  }
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session.isAuthenticated || !session.user) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    const maintRes = await rejectIfMaintenanceForApi(session.role);
    if (maintRes) return maintRes;

    const { id } = await context.params;
    const hold = await fetchHoldRecord(id);
    if (!hold) {
      return NextResponse.json({ success: false, error: 'Hold not found' }, { status: 404 });
    }

    const isAdmin = ['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role);
    if (hold.customer_id !== session.user.id && !isAdmin) {
      return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
    }

    await repository.releaseHold(hold.space_id, hold.customer_id);
    if (hold.booking_id) {
      const booking = await repository.getBookingById(hold.booking_id);
      if (booking && booking.status === 'hold_pending') {
        await repository.updateBookingStatus(booking.id, 'cancelled_by_customer', 'Customer released Quick Book hold');
      }
    }

    return NextResponse.json({ success: true, released: true }, { status: 200 });
  } catch (error: any) {
    return NextResponse.json({ success: false, error: error?.message || 'Failed to release hold' }, { status: 500 });
  }
}
