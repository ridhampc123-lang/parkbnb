'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { legalRepository } from '@/lib/legal/legal-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';

export async function updateCustomerProfileAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required. Please sign in.' };
  }
  if (session.role !== 'customer') {
    return { error: 'Only Driver / Customer accounts can update driver profiles.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const fullName = (formData.get('full_name') as string)?.trim();
  const phone = (formData.get('phone') as string)?.trim();
  const preferredVehicleId = (formData.get('preferred_vehicle_id') as string)?.trim() || null;
  const inAppNotifications = formData.get('in_app_notifications') !== 'false';

  if (!fullName || fullName.length < 2) {
    return { error: 'Please enter a valid full name (minimum 2 characters).' };
  }

  const updates = {
    full_name: fullName,
    phone: phone || session.user.phone || null,
    preferred_vehicle_id: preferredVehicleId,
    privacy_settings: {
      in_app_notifications: inAppNotifications,
    },
  };

  const updated = await repository.updateProfile(session.user.id, updates);
  if (!updated) {
    return { error: 'Failed to update profile. Please try again.' };
  }

  revalidatePath('/account/profile');
  revalidatePath('/account');

  return { success: true, profile: updated };
}

export async function requestAccountDeletionAction(reason: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (!reason || reason.trim().length < 10) {
    return { error: 'Please provide a reason for the account deletion request (minimum 10 characters).' };
  }

  const res = await legalRepository.submitDeletionRequest({
    userId: session.user.id,
    userRole: session.role,
    userPublicRef: session.profile?.customer_public_id || null,
    reason,
    reauthenticatedAt: new Date().toISOString(),
  });

  if (!res.success || !res.request) {
    return { error: res.error || 'Could not submit account deletion request.' };
  }

  revalidatePath('/account');
  revalidatePath('/account/profile');
  revalidatePath('/admin/legal');

  return {
    success: true,
    request: res.request,
    message: `Account deletion request (${res.request.request_reference}) submitted for compliance review.`,
  };
}
