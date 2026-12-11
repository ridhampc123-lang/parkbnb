'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { DEFAULT_PARKING_TIMEZONE } from '@/lib/availability/timezone';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { AvailabilityBlockType, AvailabilityScheduleMode } from '@/types/database';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';

function revalidateAvailabilityPaths(spaceId?: string) {
  revalidatePath('/host/calendar');
  revalidatePath('/host/spaces');
  revalidatePath('/admin/listings');
  revalidatePath('/search', 'page');
  revalidatePath('/(marketplace)/search', 'page');
  revalidatePath('/', 'page');
  if (spaceId) {
    revalidatePath(`/parking/${spaceId}`);
  }
}

export async function ownerToggleQuickAvailabilityAction(params: {
  spaceId: string;
  availabilityStatus: 'open' | 'closed';
  reason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { spaceId, availabilityStatus, reason } = params;
  if (!spaceId || (availabilityStatus !== 'open' && availabilityStatus !== 'closed')) {
    return { error: 'Invalid availability status request.' };
  }

  const res = await availabilityRepo.setListingAvailabilityStatus({
    spaceId,
    actorId: session.user.id,
    actorRole: session.role === 'admin' ? 'admin' : 'owner',
    availabilityStatus,
    reason,
    isAdminOverride: false,
  });

  if (!res.success) {
    return { error: res.error || 'Failed to update listing availability.' };
  }

  await repository.recordAuditLog({
    operator_email: session.profile?.email || session.user.email || 'host@parkbnb.in',
    action: availabilityStatus === 'open' ? 'LISTING_OPENED_BY_OWNER' : 'LISTING_CLOSED_BY_OWNER',
    category: 'space',
    target_id: spaceId,
    target_name: res.space?.title || spaceId,
    details: reason || `Listing set to ${availabilityStatus} by owner.`,
  });

  revalidateAvailabilityPaths(spaceId);

  return {
    success: true,
    space: res.space,
    conflictingBookingsCount: res.upcomingConfirmedCount || 0,
  };
}

export async function ownerBulkToggleAvailabilityAction(params: {
  availabilityStatus: 'open' | 'closed';
  reason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const spaces = await repository.getSpacesByProvider(session.user.id);
  const owned = spaces.filter((s) => s.provider_id === session.user!.id);
  if (owned.length === 0) {
    return { error: 'No parking listings found for this owner account.' };
  }

  let updatedCount = 0;
  let totalConfirmedConflicts = 0;

  for (const sp of owned) {
    const res = await availabilityRepo.setListingAvailabilityStatus({
      spaceId: sp.id,
      actorId: session.user.id,
      actorRole: session.role === 'admin' ? 'admin' : 'owner',
      availabilityStatus: params.availabilityStatus,
      reason: params.reason || `Bulk owner ${params.availabilityStatus} action`,
    });
    if (res.success) {
      updatedCount += 1;
      totalConfirmedConflicts += res.upcomingConfirmedCount || 0;
    }
  }

  revalidateAvailabilityPaths();

  return {
    success: true,
    updatedCount,
    conflictingBookingsCount: totalConfirmedConflicts,
  };
}

export async function ownerSaveWeeklyScheduleAction(params: {
  spaceId: string;
  scheduleMode: AvailabilityScheduleMode;
  timezone?: string;
  rules: Array<{
    day_of_week: number;
    start_time: string;
    end_time: string;
    is_available: boolean;
  }>;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { spaceId, scheduleMode, timezone, rules } = params;
  if (!spaceId || (scheduleMode !== 'every_day' && scheduleMode !== 'custom_weekly')) {
    return { error: 'Invalid schedule configuration.' };
  }

  const res = await availabilityRepo.saveWeeklySchedule({
    spaceId,
    actorId: session.user.id,
    actorRole: session.role === 'admin' ? 'admin' : 'owner',
    scheduleMode,
    timezone: timezone || DEFAULT_PARKING_TIMEZONE,
    rules: (rules || []).map((r) => ({
      day_of_week: r.day_of_week,
      start_time: r.start_time,
      end_time: r.end_time,
      is_enabled: r.is_available,
    })),
  });

  if (!res.success) {
    return { error: res.error || 'Failed to save weekly schedule.' };
  }

  await repository.recordAuditLog({
    operator_email: session.profile?.email || session.user.email || 'host@parkbnb.in',
    action: 'WEEKLY_SCHEDULE_UPDATED',
    category: 'space',
    target_id: spaceId,
    target_name: spaceId,
    details: `Saved ${scheduleMode} schedule (${res.rules?.length || 0} windows) in ${timezone || DEFAULT_PARKING_TIMEZONE}.`,
  });

  revalidateAvailabilityPaths(spaceId);
  return { success: true, rules: res.rules };
}

export async function ownerCreateBlockAction(params: {
  spaceId: string;
  startTime: string;
  endTime: string;
  blockType?: AvailabilityBlockType;
  reason: string;
  privateNote?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await availabilityRepo.createAvailabilityBlock({
    spaceId: params.spaceId,
    actorId: session.user.id,
    actorRole: session.role === 'admin' ? 'admin' : 'owner',
    startTime: params.startTime,
    endTime: params.endTime,
    blockType: params.blockType || 'time_range',
    reason: params.reason,
    privateNote: params.privateNote,
  });

  if (!res.success) {
    return { error: res.error || 'Failed to create availability block.' };
  }

  revalidateAvailabilityPaths(params.spaceId);
  return { success: true, block: res.block };
}

export async function ownerDeleteBlockAction(blockId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await availabilityRepo.deleteAvailabilityBlock({
    blockId,
    actorId: session.user.id,
    actorRole: session.role === 'admin' ? 'admin' : 'owner',
  });

  if (!res.success) {
    return { error: res.error || 'Failed to remove availability block.' };
  }

  revalidateAvailabilityPaths();
  return { success: true };
}

export async function adminAvailabilityOverrideAction(params: {
  spaceId: string;
  overrideStatus: 'none' | 'force_closed';
  reason: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user || session.role !== 'admin') {
    return { error: 'Forbidden: Administrator role required.' };
  }

  if (!params.reason || params.reason.trim().length < 3) {
    return { error: 'Please provide an audit reason (min 3 characters).' };
  }

  const res = await availabilityRepo.setListingAvailabilityStatus({
    spaceId: params.spaceId,
    actorId: session.user.id,
    actorRole: 'admin',
    availabilityStatus: params.overrideStatus === 'force_closed' ? 'closed' : 'open',
    reason: params.reason.trim(),
    isAdminOverride: true,
  });

  if (!res.success) {
    return { error: res.error || 'Failed to apply admin availability override.' };
  }

  await repository.recordAuditLog({
    operator_email: session.profile?.email || session.user.email || 'admin@parkbnb.in',
    action: params.overrideStatus === 'force_closed' ? 'ADMIN_FORCE_CLOSE_LISTING' : 'ADMIN_CLEAR_FORCE_CLOSE',
    category: 'space',
    target_id: params.spaceId,
    target_name: res.space?.title || params.spaceId,
    details: params.reason.trim(),
  });

  revalidateAvailabilityPaths(params.spaceId);

  return {
    success: true,
    space: res.space,
    conflictingBookingsCount: res.upcomingConfirmedCount || 0,
  };
}

export async function getSpaceAvailabilityDetailsAction(spaceId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const space = await repository.getSpaceById(spaceId);
  if (!space) {
    return { error: 'Parking space not found.' };
  }

  if (space.provider_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Unauthorized to inspect availability controls for this listing.' };
  }

  const [weeklyRules, blocks, auditLogs, allBookings] = await Promise.all([
    availabilityRepo.getWeeklyRules(spaceId),
    availabilityRepo.getSpaceBlocks(spaceId),
    availabilityRepo.getSpaceAuditLogs(spaceId),
    repository.getAllBookings(300),
  ]);

  const now = Date.now();
  const spaceBookings = allBookings.filter(
    (b) =>
      b.space_id === spaceId &&
      ['confirmed', 'active', 'hold_pending'].includes(b.status) &&
      new Date(b.end_time).getTime() >= now - 24 * 60 * 60 * 1000
  );

  const activeHolds = getLocalStore().getActiveHoldsForSpace(spaceId);

  return {
    success: true,
    space,
    weeklyRules,
    blocks,
    auditLogs: auditLogs.slice(0, 30),
    bookings: spaceBookings,
    activeHolds,
  };
}
