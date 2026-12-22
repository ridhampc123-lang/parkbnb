'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission } from '@/lib/auth/rbac';
import { verifyPassword } from '@/lib/auth/session-token';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import { legalRepository } from '@/lib/legal/legal-repository';
import { executeApprovedAccountDeletion } from '@/lib/legal/deletion-service';
import { verifyOtpAction } from './otp-actions';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import { realtimeBus } from '@/lib/realtime/event-bus';
import {
  ContactCategory,
  ContactSubmission,
  DeletionRequestStatus,
  LegalAcceptanceContext,
  LegalAcceptanceType,
  LegalBusinessSettings,
  LegalDocumentType,
} from '@/types/database';

function isAuthorizedLegalAdmin(
  session: Awaited<ReturnType<typeof getServerSession>>
): boolean {
  if (!session.isAuthenticated || !session.user) return false;
  return (
    ['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role) ||
    hasPermission(session, 'admin:full_access')
  );
}

async function getRequestClientMeta(): Promise<{ ipAddress: string | null; userAgent: string | null }> {
  try {
    const hdrs = await headers();
    const ipAddress =
      hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      hdrs.get('x-real-ip') ||
      null;
    const userAgent = hdrs.get('user-agent') || null;
    return { ipAddress, userAgent };
  } catch {
    return { ipAddress: null, userAgent: null };
  }
}

export async function getPublicLegalBundleAction() {
  const [settings, docs, activeCancelPolicy] = await Promise.all([
    legalRepository.getBusinessSettings(),
    legalRepository.getAllPublishedDocuments(),
    cancellationRepo.getActivePolicy('standard_parking'),
  ]);
  return {
    success: true,
    settings,
    docs,
    activeCancelPolicy,
  };
}

export async function submitContactFormAction(params: {
  name: string;
  email: string;
  phone?: string;
  category: ContactCategory;
  bookingReference?: string;
  subject: string;
  message: string;
  honeypot?: string;
}) {
  const session = await getServerSession();
  const maintBlock = await ensureServiceNotInMaintenance(session.isAuthenticated ? session.role : null);
  if (maintBlock) return { success: false, error: maintBlock.error };
  const { ipAddress } = await getRequestClientMeta();

  const res = await legalRepository.createContactSubmission({
    userId: session.isAuthenticated && session.user ? session.user.id : null,
    name: params.name,
    email: params.email,
    phone: params.phone,
    category: params.category,
    bookingReference: params.bookingReference,
    subject: params.subject,
    message: params.message,
    ipAddress,
    honeypot: params.honeypot,
  });

  if (!res.success || !res.submission) {
    return { error: res.error || 'Could not submit your message.' };
  }

  revalidatePath('/admin/legal');
  return {
    success: true,
    referenceNumber: res.submission.reference_number,
  };
}

export async function getActiveCheckoutPoliciesAction() {
  const [docs, activeCancelPolicy] = await Promise.all([
    legalRepository.getAllPublishedDocuments(),
    cancellationRepo.getActivePolicy('standard_parking'),
  ]);
  return {
    success: true,
    termsVersion: docs.terms_and_conditions.version,
    termsId: docs.terms_and_conditions.id,
    privacyVersion: docs.privacy_policy.version,
    cancellationVersion:
      activeCancelPolicy?.policy_version || docs.cancellation_refund.version,
    cancellationId: activeCancelPolicy?.id || docs.cancellation_refund.id,
  };
}

export async function acceptPolicyUpdateConsentAction(params: {
  documentTypes: LegalAcceptanceType[];
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const docs = await legalRepository.getAllPublishedDocuments();
  const { ipAddress, userAgent } = await getRequestClientMeta();
  const items = params.documentTypes
    .map((docType) => {
      const doc =
        docType === 'privacy_policy' || docType === 'terms_and_conditions' || docType === 'cancellation_refund' || docType === 'data_deletion'
          ? docs[docType]
          : null;
      if (!doc) return null;
      return {
        userId: session.user!.id,
        userPublicRef: session.profile?.customer_public_id || null,
        documentId: doc.id,
        documentType: docType,
        documentVersion: doc.version,
        accepted: true,
        acceptanceContext: 'policy_update' as LegalAcceptanceContext,
        ipAddress,
        userAgent,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));

  if (items.length === 0) {
    return { error: 'No valid policy versions specified.' };
  }

  const res = await legalRepository.recordBulkLegalAcceptances(items);
  if (!res.success) {
    return { error: res.error || 'Unable to record consent.' };
  }

  revalidatePath('/account/profile');
  revalidatePath('/host/settings');
  return { success: true };
}

// ============================================================================
// CUSTOMER & OWNER ACCOUNT DELETION WORKFLOWS
// ============================================================================

export async function getMyDeletionPortalDataAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const [obligations, requests, acceptances] = await Promise.all([
    legalRepository.evaluateUserDeletionObligations(session.user.id),
    legalRepository.getUserDeletionRequests(session.user.id),
    legalRepository.getUserLegalAcceptances(session.user.id),
  ]);

  return {
    success: true,
    obligations,
    requests,
    acceptances,
    hasPasswordSet: Boolean(
      session.profile?.password_hash ||
        (session.profile?.email && getLocalStore().getAuthCredential(session.profile.email))
    ),
  };
}

export async function submitAccountDeletionRequestAction(params: {
  reason: string;
  confirmationText: string;
  password?: string;
  otpCode?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user || !session.profile) {
    return { error: 'Authentication required. Please sign in again.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (params.confirmationText.trim().toUpperCase() !== 'DELETE MY ACCOUNT') {
    return {
      error: 'Please type DELETE MY ACCOUNT exactly to confirm your deletion request.',
    };
  }

  const profile = (await repository.getProfileById(session.user.id)) || session.profile;

  // Recent re-authentication verification
  let reauthenticatedAt: string | null = null;
  const hasPassword = Boolean(
    profile.password_hash && profile.password_salt
  ) || Boolean(profile.email && getLocalStore().getAuthCredential(profile.email));

  if (params.password && params.password.length >= 6) {
    let passwordOk = false;
    if (profile.password_hash && profile.password_salt) {
      passwordOk = verifyPassword(params.password, profile.password_hash, profile.password_salt);
    }
    if (!passwordOk && profile.email) {
      const storeCred = getLocalStore().verifyUserCredentials(profile.email, params.password);
      passwordOk = storeCred.verified;
    }
    if (!passwordOk && profile.email) {
      const supabase = await getSupabaseServerClient();
      if (supabase) {
        const { error } = await supabase.auth.signInWithPassword({
          email: profile.email,
          password: params.password,
        });
        passwordOk = !error;
      }
    }
    if (!passwordOk) {
      return { error: 'Re-authentication failed: incorrect current password.' };
    }
    reauthenticatedAt = new Date().toISOString();
  } else if (params.otpCode && profile.phone) {
    const otpRes = await verifyOtpAction({
      phone: profile.phone,
      otp: params.otpCode.trim(),
    });
    if (otpRes.error) {
      return { error: `Re-authentication failed: ${otpRes.error}` };
    }
    reauthenticatedAt = new Date().toISOString();
  } else if (hasPassword) {
    return {
      error: 'For your security, please re-enter your account password or verify via mobile OTP before submitting.',
    };
  } else {
    // Authenticated session without password (OTP-created account without phone or test context)
    if (profile.phone) {
      return {
        error: 'Please verify a 6-digit OTP code sent to your registered mobile number to re-authenticate.',
      };
    }
    reauthenticatedAt = new Date().toISOString();
  }

  let publicRef = profile.customer_public_id || null;
  if (profile.role === 'provider') {
    const prov = await repository.getProviderProfile(profile.id);
    publicRef = prov?.owner_public_id || publicRef;
  }

  const res = await legalRepository.submitDeletionRequest({
    userId: session.user.id,
    userRole: session.role,
    userPublicRef: publicRef,
    reason: params.reason,
    reauthenticatedAt,
  });

  if (!res.success || !res.request) {
    return { error: res.error || 'Could not submit account deletion request.' };
  }

  try {
    await notificationService.sendNotification({
      userId: session.user.id,
      recipientRole: session.role === 'provider' ? 'provider' : 'customer',
      eventType: 'account_deletion_requested',
      title: 'Account Deletion Request Received',
      message: `Your account deletion request (${res.request.request_reference}) has been logged for compliance review.`,
      link: session.role === 'provider' ? '/host/settings#delete-account' : '/account/profile#delete-account',
      idempotencyKey: `del_req:${res.request.id}:submitted`,
    });
  } catch {
    // Non-blocking notification failure
  }

  revalidatePath('/account/profile');
  revalidatePath('/host/settings');
  revalidatePath('/admin/legal');

  return {
    success: true,
    request: res.request,
    message: `Account deletion request ${res.request.request_reference} submitted. An administrator will review any active obligations and retention requirements.`,
  };
}

// ============================================================================
// ADMIN LEGAL & COMPLIANCE CONSOLE ACTIONS
// ============================================================================

export async function adminGetLegalWorkspaceAction(filters?: {
  deletionRole?: 'all' | 'customer' | 'provider';
  deletionStatus?: DeletionRequestStatus | 'all';
  deletionSearch?: string;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session)) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const [
    businessSettings,
    documents,
    deletionRequests,
    acceptances,
    contactSubmissions,
    retentionRecords,
    auditLogs,
  ] = await Promise.all([
    legalRepository.getBusinessSettings(),
    legalRepository.listAllDocuments(),
    legalRepository.listDeletionRequestsForAdmin({
      userRole: filters?.deletionRole,
      status: filters?.deletionStatus,
      search: filters?.deletionSearch,
    }),
    legalRepository.listLegalAcceptancesForAdmin({ limit: 150 }),
    legalRepository.listContactSubmissionsForAdmin({}),
    legalRepository.listDataRetentionRecordsForAdmin(),
    legalRepository.listLegalAuditLogsForAdmin(150),
  ]);

  return {
    success: true,
    businessSettings,
    documents,
    deletionRequests,
    acceptances,
    contactSubmissions,
    retentionRecords,
    auditLogs,
  };
}

export async function adminUpdateLegalBusinessSettingsAction(
  updates: Partial<Omit<LegalBusinessSettings, 'id' | 'created_at' | 'updated_at'>>
) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session) || !session.user) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const res = await legalRepository.updateBusinessSettings({
    updates,
    adminId: session.user.id,
    adminRole: session.role,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/privacy-policy');
  revalidatePath('/terms-and-conditions');
  revalidatePath('/cancellation-refund');
  revalidatePath('/data-deletion');
  revalidatePath('/contact');
  revalidatePath('/about');
  revalidatePath('/admin/legal');

  realtimeBus.emit({
    domain: 'legal',
    action: 'LEGAL_BUSINESS_SETTINGS_UPDATED',
    isPublic: true,
    patch: updates as Record<string, unknown>,
  });

  return { success: true, settings: res.settings };
}

export async function adminCreateLegalDocumentDraftAction(params: {
  documentType: LegalDocumentType;
  title: string;
  version: string;
  summary?: string;
  content: string;
  requiresReconsent?: boolean;
  effectiveAt?: string | null;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session) || !session.user) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const res = await legalRepository.createDocumentDraft({
    ...params,
    adminId: session.user.id,
    adminRole: session.role,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/admin/legal');
  realtimeBus.emit({
    domain: 'legal',
    action: 'LEGAL_DOCUMENT_DRAFT_CREATED',
    entityId: res.document?.id,
  });
  return { success: true, document: res.document };
}

export async function adminUpdateLegalDocumentDraftAction(params: {
  documentId: string;
  title: string;
  summary?: string;
  content: string;
  requiresReconsent?: boolean;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session) || !session.user) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const res = await legalRepository.updateDraftDocument({
    ...params,
    adminId: session.user.id,
    adminRole: session.role,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/admin/legal');
  realtimeBus.emit({
    domain: 'legal',
    action: 'LEGAL_DOCUMENT_DRAFT_UPDATED',
    entityId: params.documentId,
  });
  return { success: true, document: res.document };
}

export async function adminPublishLegalDocumentAction(documentId: string) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session) || !session.user) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const res = await legalRepository.publishDocumentVersion({
    documentId,
    adminId: session.user.id,
    adminRole: session.role,
  });

  if (!res.success) return { error: res.error };

  revalidatePath('/privacy-policy');
  revalidatePath('/terms-and-conditions');
  revalidatePath('/cancellation-refund');
  revalidatePath('/data-deletion');
  revalidatePath('/contact');
  revalidatePath('/about');
  revalidatePath('/admin/legal');

  realtimeBus.emit({
    domain: 'legal',
    action: 'LEGAL_DOCUMENT_PUBLISHED',
    entityId: documentId,
    isPublic: true,
    patch: { documentType: res.document?.document_type, version: res.document?.version },
  });

  return { success: true, document: res.document };
}

export async function adminGetDeletionRequestDetailAction(requestId: string) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session)) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const request = await legalRepository.getDeletionRequestById(requestId);
  if (!request) {
    return { error: 'Deletion request not found.' };
  }

  const [liveObligations, adminNotes] = await Promise.all([
    request.user_id
      ? legalRepository.evaluateUserDeletionObligations(request.user_id)
      : Promise.resolve(request.obligations_snapshot || null),
    legalRepository.getDeletionAdminNotes(requestId),
  ]);

  return {
    success: true,
    request,
    liveObligations,
    adminNotes,
  };
}

export async function adminReviewDeletionRequestAction(params: {
  requestId: string;
  decision: 'under_review' | 'approved' | 'rejected';
  rejectionReason?: string;
  retentionReason?: string;
  internalNote?: string;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session) || !session.user) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const res = await legalRepository.reviewDeletionRequest({
    ...params,
    adminId: session.user.id,
    adminRole: session.role,
  });

  if (!res.success || !res.request) {
    return { error: res.error || 'Could not update deletion request.' };
  }

  if (res.request.user_id) {
    try {
      await notificationService.sendNotification({
        userId: res.request.user_id,
        recipientRole: res.request.user_role === 'provider' ? 'provider' : 'customer',
        eventType: 'account_deletion_reviewed',
        title: `Deletion Request ${params.decision === 'approved' ? 'Approved' : params.decision === 'rejected' ? 'Declined' : 'Under Review'}`,
        message:
          params.decision === 'rejected'
            ? `Your deletion request (${res.request.request_reference}) was declined: ${params.rejectionReason}`
            : `Your deletion request (${res.request.request_reference}) status is now ${params.decision.replace(/_/g, ' ')}.`,
        link:
          res.request.user_role === 'provider'
            ? '/host/settings#delete-account'
            : '/account/profile#delete-account',
        idempotencyKey: `del_rev:${res.request.id}:${params.decision}`,
      });
    } catch {
      // Non-blocking
    }
  }

  revalidatePath('/admin/legal');
  revalidatePath('/account/profile');
  revalidatePath('/host/settings');
  realtimeBus.emit({
    domain: 'legal',
    action: 'DELETION_REQUEST_REVIEWED',
    entityId: params.requestId,
    userId: res.request.user_id || null,
    patch: { decision: params.decision },
  });
  return { success: true, request: res.request };
}

export async function adminExecuteDeletionRequestAction(requestId: string) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session) || !session.user) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const res = await executeApprovedAccountDeletion({
    requestId,
    adminId: session.user.id,
    adminRole: session.role,
  });

  if (!res.success) {
    return { error: res.error || 'Deletion processing paused or failed.', retryable: res.retryable };
  }

  revalidatePath('/admin/legal');
  revalidatePath('/admin/users');
  revalidatePath('/admin/hosts');
  revalidatePath('/admin/listings');
  repository.invalidateAdminMetricsCache();

  realtimeBus.emit({
    domain: 'legal',
    action: 'DELETION_REQUEST_EXECUTED',
    entityId: requestId,
    userId: res.request?.user_id || null,
  });

  return {
    success: true,
    mode: res.mode,
    request: res.request,
    summary: res.summary,
  };
}

export async function adminUpdateContactSubmissionStatusAction(params: {
  submissionId: string;
  status: ContactSubmission['status'];
}) {
  const session = await getServerSession();
  if (!isAuthorizedLegalAdmin(session) || !session.user) {
    return { error: 'Forbidden: Administrator authorization required.' };
  }

  const res = await legalRepository.updateContactSubmissionStatus({
    submissionId: params.submissionId,
    status: params.status,
    adminId: session.user.id,
    adminRole: session.role,
  });

  revalidatePath('/admin/legal');
  realtimeBus.emit({
    domain: 'legal',
    action: 'CONTACT_SUBMISSION_UPDATED',
    entityId: params.submissionId,
    patch: { status: params.status },
  });
  return res;
}
