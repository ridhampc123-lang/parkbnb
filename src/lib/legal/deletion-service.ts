import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { AccountDeletionRequest, Profile } from '@/types/database';
import { legalRepository } from './legal-repository';

export interface DeletionExecutionResult {
  success: boolean;
  retryable?: boolean;
  mode?: 'hard_deleted' | 'anonymized_with_retention';
  request?: AccountDeletionRequest;
  summary?: Record<string, unknown>;
  error?: string;
}

export interface DeletionServiceHooks {
  deleteStorageObjects?: (userId: string) => Promise<{ deletedCount: number }>;
  revokeAuthUser?: (opts: {
    userId: string;
    hardDelete: boolean;
    anonymizedEmail: string;
  }) => Promise<void>;
}

/**
 * Trusted server-side safe data deletion & anonymization service.
 * NEVER import or invoke from browser/client code.
 */
export async function executeApprovedAccountDeletion(
  params: {
    requestId: string;
    adminId: string;
    adminRole: string;
  },
  hooks?: DeletionServiceHooks
): Promise<DeletionExecutionResult> {
  if (typeof window !== 'undefined') {
    throw new Error('executeApprovedAccountDeletion must run strictly on the server.');
  }

  const req = await legalRepository.getDeletionRequestById(params.requestId);
  if (!req) {
    return { success: false, error: 'Deletion request not found.' };
  }

  if (req.status === 'completed') {
    return {
      success: true,
      request: req,
      summary: req.processing_summary || {},
    };
  }

  if (req.status !== 'approved' && req.status !== 'processing') {
    return {
      success: false,
      error: `Deletion request must be approved before execution (current status: ${req.status}).`,
    };
  }

  if (!req.user_id) {
    return {
      success: false,
      error: 'Target user reference is missing or has already been purged.',
    };
  }

  const userId = req.user_id;
  const validUserId = ensureValidUuid(userId);
  const nowIso = new Date().toISOString();

  // Re-evaluate live obligations before mutating any state
  const obligations = await legalRepository.evaluateUserDeletionObligations(userId);
  if (obligations.hasBlockingObligations) {
    return {
      success: false,
      error: `Cannot execute deletion while active obligations remain: ${obligations.blockingReasons.join(' ')}`,
    };
  }

  // Transition cleanly to 'processing' so retries are idempotent
  const existingSummary = (req.processing_summary || {}) as Record<string, unknown>;
  await legalRepository.updateDeletionRequestProcessingState({
    requestId: req.id,
    status: 'processing',
    processingSummary: {
      ...existingSummary,
      lastStartedAt: nowIso,
      startedBy: params.adminId,
    },
  });

  const isLive = getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  const supabase = isLive ? getSupabaseServiceRoleClient() : null;
  if (isLive && !supabase) {
    return {
      success: false,
      retryable: true,
      error: 'Server service-role credentials are unavailable for deletion execution.',
    };
  }

  const summary: Record<string, unknown> = {
    ...existingSummary,
    lastAttemptAt: nowIso,
    userRole: req.user_role,
  };

  try {
    // -----------------------------------------------------------------
    // STEP 1: Deactivate Owner Listings (if provider) without cancelling past records
    // -----------------------------------------------------------------
    if (req.user_role === 'provider') {
      const spaces = await repository.getSpacesByProvider(userId);
      let deactivatedCount = 0;
      for (const sp of spaces) {
        if (sp.is_active || sp.availability_status !== 'closed') {
          await repository.updateParkingSpace(sp.id, {
            is_active: false,
            availability_status: 'closed',
            updated_at: nowIso,
          });
          deactivatedCount += 1;
        }
        if (supabase) {
          try {
            await supabase
              .from('quick_booking_settings')
              .update({ is_enabled: false, admin_disabled: true, updated_at: nowIso })
              .eq('listing_id', ensureValidUuid(sp.id));
          } catch {
            // Non-blocking if quick_booking_settings not present
          }
        }
      }
      summary.deactivatedListingsCount = deactivatedCount;
    }

    // -----------------------------------------------------------------
    // STEP 2: Storage Object Cleanup (retry-safe, no partial corruption)
    // -----------------------------------------------------------------
    if (!summary.storageCleanupCompleted) {
      let deletedStorageCount = 0;
      if (hooks?.deleteStorageObjects) {
        const storageRes = await hooks.deleteStorageObjects(userId);
        deletedStorageCount = storageRes.deletedCount;
      } else if (supabase && !obligations.retentionRequired) {
        const folderPrefixes = [`spaces/${validUserId}`, `spaces/${userId}`];
        for (const prefix of folderPrefixes) {
          const { data: objects, error: listErr } = await supabase.storage
            .from('parking-photos')
            .list(prefix, { limit: 100 });
          if (listErr) {
            throw new Error(`STORAGE_CLEANUP_FAILED: ${listErr.message}`);
          }
          if (objects && objects.length > 0) {
            const paths = objects.map((o) => `${prefix}/${o.name}`);
            const { error: removeErr } = await supabase.storage
              .from('parking-photos')
              .remove(paths);
            if (removeErr) {
              throw new Error(`STORAGE_REMOVE_FAILED: ${removeErr.message}`);
            }
            deletedStorageCount += paths.length;
          }
        }
      }
      summary.storageCleanupCompleted = true;
      summary.deletedStorageObjects = deletedStorageCount;
    }

    // -----------------------------------------------------------------
    // STEP 3: Delete Eligible Non-Retained Personal Records
    // -----------------------------------------------------------------
    const store = getLocalStore();
    if (supabase) {
      // Remove push notification devices, notification preferences, expired/non-confirmed holds
      await supabase.from('notification_devices').delete().eq('user_id', validUserId);
      await supabase.from('notification_preferences').delete().eq('user_id', validUserId);
      await supabase.from('notification_records').delete().eq('user_id', validUserId);
      await supabase
        .from('booking_holds')
        .delete()
        .eq('customer_id', validUserId)
        .in('status', ['expired', 'released', 'cancelled']);

      // Identify vehicle IDs referenced by retained bookings so FK integrity is preserved
      const { data: userBookingVehicles } = await supabase
        .from('bookings')
        .select('vehicle_id')
        .eq('customer_id', validUserId);
      const retainedVehicleIds = new Set(
        (userBookingVehicles || []).map((r: any) => r.vehicle_id).filter(Boolean)
      );

      const { data: allVehicles } = await supabase
        .from('customer_vehicles')
        .select('id')
        .eq('customer_id', validUserId);
      for (const veh of allVehicles || []) {
        if (!retainedVehicleIds.has(veh.id)) {
          await supabase.from('customer_vehicles').delete().eq('id', veh.id);
        } else {
          // Minimize non-essential descriptive vehicle fields on retained references
          await supabase
            .from('customer_vehicles')
            .update({ make_model: null, color: null })
            .eq('id', veh.id);
        }
      }
    } else {
      const custBookings = store.getBookingsByCustomer(userId);
      const retainedVehIds = new Set(custBookings.map((b) => b.vehicle_id));
      for (const v of store.getVehiclesByCustomer(userId)) {
        if (!retainedVehIds.has(v.id)) {
          store.deleteVehicle(v.id, userId);
        }
      }
    }
    summary.nonRetainedPersonalDataCleaned = true;

    // -----------------------------------------------------------------
    // STEP 4: Record Statutory Retention Entries When Financial/Booking Data Exists
    // -----------------------------------------------------------------
    const subjectRef =
      req.user_public_ref ||
      `ANON-${crypto.createHash('sha256').update(userId).digest('hex').slice(0, 10).toUpperCase()}`;
    const reviewDateIso = new Date(Date.now() + 8 * 365 * 24 * 60 * 60 * 1000).toISOString();

    if (obligations.retentionRequired && !summary.retentionLogged) {
      if (obligations.historicalPaymentsCount > 0) {
        await legalRepository.recordDataRetentionEntry({
          deletionRequestId: req.id,
          subjectRef,
          dataCategory: 'payment_transactions',
          legalBasis:
            'Indian GST, Income Tax, and Razorpay payment reconciliation statutory retention',
          retentionReviewDate: reviewDateIso,
          notes: `Retained ${obligations.historicalPaymentsCount} payment-linked booking record(s) under restricted access.`,
        });
      }
      if (obligations.historicalBookingsCount > 0) {
        await legalRepository.recordDataRetentionEntry({
          deletionRequestId: req.id,
          subjectRef,
          dataCategory: 'booking_records',
          legalBasis: 'Marketplace audit trail, consumer protection, and dispute defense',
          retentionReviewDate: reviewDateIso,
          notes: `Retained ${obligations.historicalBookingsCount} historical booking record(s) with anonymized profile identifiers.`,
        });
      }
      await legalRepository.recordDataRetentionEntry({
        deletionRequestId: req.id,
        subjectRef,
        dataCategory: 'consent_evidence',
        legalBasis: 'Proof of prior legal policy acceptance under Indian contract & data law',
        retentionReviewDate: reviewDateIso,
        notes: 'Historical legal acceptance timestamps and versions preserved.',
      });
      summary.retentionLogged = true;
    }

    // -----------------------------------------------------------------
    // STEP 5: Anonymize or Hard-Delete Profile + Revoke Authentication Access
    // -----------------------------------------------------------------
    const shortHash = crypto.createHash('sha256').update(userId).digest('hex').slice(0, 12);
    const anonymizedEmail = `deleted+${shortHash}@anonymized.parkbnb.in`;
    const shouldHardDelete =
      !obligations.retentionRequired &&
      obligations.historicalBookingsCount === 0 &&
      obligations.historicalPaymentsCount === 0 &&
      obligations.activeListingsCount === 0;

    if (shouldHardDelete) {
      if (hooks?.revokeAuthUser) {
        await hooks.revokeAuthUser({
          userId: validUserId,
          hardDelete: true,
          anonymizedEmail,
        });
      } else if (supabase) {
        const { error: authDelErr } = await supabase.auth.admin.deleteUser(validUserId);
        if (authDelErr && !String(authDelErr.message).toLowerCase().includes('not found')) {
          throw new Error(`AUTH_DELETE_FAILED: ${authDelErr.message}`);
        }
        await supabase.from('profiles').delete().eq('id', validUserId);
      }

      // Remove from in-memory store
      const existingProfile = store.getProfileById(userId);
      if (existingProfile) {
        store.updateProfile(userId, {
          full_name: 'Deleted User',
          email: anonymizedEmail,
          phone: null,
          phone_verified: false,
          avatar_url: null,
          password_hash: null,
          password_salt: null,
          status: 'deleted',
          deleted_at: nowIso,
          anonymized_at: nowIso,
        });
      }
      summary.executionMode = 'hard_deleted';
    } else {
      // Anonymize personal identifiers while preserving FK integrity for financial/booking ledger
      const profileUpdates: Partial<Profile> = {
        full_name: 'Deleted User',
        email: anonymizedEmail,
        phone: null,
        phone_verified: false,
        avatar_url: null,
        password_hash: null,
        password_salt: null,
        preferred_vehicle_id: null,
        preferred_city: null,
        preferred_city_id: null,
        status: 'deleted',
        deleted_at: nowIso,
        anonymized_at: nowIso,
        privacy_settings: {
          in_app_notifications: false,
        },
        updated_at: nowIso,
      };

      if (supabase) {
        const { error: profErr } = await supabase
          .from('profiles')
          .update(profileUpdates)
          .eq('id', validUserId);
        if (profErr) {
          throw new Error(`PROFILE_ANONYMIZATION_FAILED: ${profErr.message}`);
        }

        if (req.user_role === 'provider') {
          await supabase
            .from('provider_profiles')
            .update({
              business_name: 'Deleted Host',
              pan_number: null,
              gstin: null,
              bank_name: null,
              bank_account_number: null,
              bank_account_holder: null,
              bank_ifsc_code: null,
              upi_id: null,
              verification_status: 'suspended',
              updated_at: nowIso,
            })
            .eq('id', validUserId);
        }
      }

      store.updateProfile(userId, profileUpdates);
      if (req.user_role === 'provider') {
        const prov = store.getProviderProfile(userId);
        if (prov) {
          store.saveProviderProfile({
            ...prov,
            business_name: 'Deleted Host',
            pan_number: null,
            gstin: null,
            bank_name: null,
            bank_account_number: null,
            bank_account_holder: null,
            bank_ifsc_code: null,
            upi_id: null,
            verification_status: 'suspended',
            updated_at: nowIso,
          });
        }
      }

      // Revoke Supabase Auth sessions and disable sign-in
      if (hooks?.revokeAuthUser) {
        await hooks.revokeAuthUser({
          userId: validUserId,
          hardDelete: false,
          anonymizedEmail,
        });
      } else if (supabase) {
        const randomPassword = crypto.randomBytes(24).toString('hex') + '!Aa1';
        await supabase.auth.admin.updateUserById(validUserId, {
          email: anonymizedEmail,
          password: randomPassword,
          ban_duration: '876000h',
          user_metadata: {
            deleted: true,
            anonymized_at: nowIso,
          },
        });
        try {
          await (supabase.auth.admin as any).signOut(validUserId, 'global');
        } catch {
          // Older supabase-js versions may not expose admin.signOut
        }
      }

      summary.executionMode = 'anonymized_with_retention';
    }

    // Revoke in-memory auth credentials cache so email/password cannot authenticate
    const currentEmail = store.getProfileById(userId)?.email;
    if (currentEmail) {
      store.saveAuthCredentials({
        userId,
        email: anonymizedEmail,
        passwordHash: crypto.randomBytes(32).toString('hex'),
        salt: crypto.randomBytes(16).toString('hex'),
        role: req.user_role as any,
        fullName: 'Deleted User',
        phone: null,
        createdAt: nowIso,
      });
    }

    summary.authAccessRevoked = true;
    summary.completedAt = nowIso;

    // -----------------------------------------------------------------
    // STEP 6: Finalize Request & Record Audit Trail
    // -----------------------------------------------------------------
    await legalRepository.updateDeletionRequestProcessingState({
      requestId: req.id,
      status: 'completed',
      processingSummary: summary,
      retentionReason: obligations.retentionRequired
        ? obligations.retentionReasons.join(' ')
        : 'No statutory retention required; account permanently deleted.',
      completedAt: nowIso,
      clearUserId: shouldHardDelete,
    });

    await legalRepository.recordLegalAuditLog({
      actorId: params.adminId,
      actorRole: params.adminRole,
      action: 'ACCOUNT_DELETION_COMPLETED',
      entityType: 'deletion_request',
      entityId: req.id,
      targetUserId: shouldHardDelete ? null : validUserId,
      details: `Completed deletion request ${req.request_reference} via ${summary.executionMode}.`,
      metadata: {
        requestReference: req.request_reference,
        executionMode: summary.executionMode,
        retentionRequired: obligations.retentionRequired,
      },
    });

    const finalReq = await legalRepository.getDeletionRequestById(req.id);
    return {
      success: true,
      mode: summary.executionMode as 'hard_deleted' | 'anonymized_with_retention',
      request: finalReq || req,
      summary,
    };
  } catch (err: any) {
    const message = err?.message || 'Unexpected error during deletion processing.';
    summary.lastError = message;
    summary.lastErrorAt = new Date().toISOString();

    await legalRepository.updateDeletionRequestProcessingState({
      requestId: req.id,
      status: 'processing',
      processingSummary: summary,
    });

    await legalRepository.recordLegalAuditLog({
      actorId: params.adminId,
      actorRole: params.adminRole,
      action: 'ACCOUNT_DELETION_PARTIAL_ERROR',
      entityType: 'deletion_request',
      entityId: req.id,
      targetUserId: validUserId,
      details: `Deletion processing paused safely for retry on ${req.request_reference}: ${message}`,
    });

    return {
      success: false,
      retryable: true,
      summary,
      error: message,
    };
  }
}
