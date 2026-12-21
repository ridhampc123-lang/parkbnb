'use server';

import crypto from 'crypto';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { loginSchema, registerSchema } from '@/lib/validation/schemas';
import { getSupabaseServerClient } from '@/lib/supabase/server';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { legalRepository } from '@/lib/legal/legal-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import { Profile, ProviderProfile, CustomerVehicle, VehicleType } from '@/types/database';
import { signSessionToken, hashPassword, verifyPassword } from '@/lib/auth/session-token';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { generateCustomerPublicId, generateOwnerPublicId } from '@/lib/privacy/customer-privacy';
import { verifyOtpAction } from './otp-actions';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import { getRoleMismatchMessage, LoginPortalContext } from '@/lib/auth/rbac';

export async function loginAction(formData: FormData) {
  try {
  const email = (formData.get('email') as string)?.trim().toLowerCase();
  const password = formData.get('password') as string;
  const portalContext = ((formData.get('portalContext') as string) || 'general').trim() as LoginPortalContext;

  const validation = loginSchema.safeParse({ email, password });
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }

  const store = getLocalStore();
  let authenticatedProfile: Profile | null = null;
  let signedInWithSupabase = false;

  // 1. Primary: Attempt Supabase Auth if connected
  const supabase = await getSupabaseServerClient();
  if (supabase) {
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      if (!error && data?.user) {
        signedInWithSupabase = true;
        authenticatedProfile = (await repository.getProfileById(data.user.id)) || (await repository.getProfileByEmail(email));
        if (!authenticatedProfile) {
          authenticatedProfile = await repository.upsertProfile({
            id: data.user.id,
            customer_public_id: generateCustomerPublicId(),
            email,
            full_name: (data.user.user_metadata?.full_name as string) || email.split('@')[0],
            role: (data.user.user_metadata?.role as any) || 'customer',
            status: 'active',
            phone: data.user.phone || null,
            phone_verified: !!data.user.phone,
            created_at: data.user.created_at || new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }
      } else if (error) {
        console.info(`[Auth] Supabase signIn note: ${error.message}. Checking database verified credentials.`);
      }
    } catch (err) {
      console.warn('[Auth] Supabase signIn exception:', err);
    }
  }

  // 2. Verify with persistent Supabase PostgreSQL database profile credentials (or store cache)
  if (!authenticatedProfile) {
    try {
      const dbProfile = await repository.getProfileByEmail(email);
      if (dbProfile?.password_hash && dbProfile?.password_salt) {
        if (verifyPassword(password, dbProfile.password_hash, dbProfile.password_salt)) {
          authenticatedProfile = dbProfile;
          store.createProfile(dbProfile);
        }
      }
    } catch (err) {
      console.warn('[Auth] Database fallback profile query note:', err);
    }
  }

  // 3. Fallback: Check local credential cache
  if (!authenticatedProfile) {
    const { verified, profile } = store.verifyUserCredentials(email, password);
    if (verified && profile) {
      authenticatedProfile = profile;
    }
  }

  // 4. Reject if credentials do not match with clear, actionable warnings
  if (!authenticatedProfile) {
    const existingProfile = store.getProfileByEmail(email) || (await repository.getProfileByEmail(email));
    if (existingProfile) {
      const cred = store.getAuthCredential(email);
      const hasPassword = Boolean(cred?.passwordHash || existingProfile.password_hash);
      if (!hasPassword) {
        return {
          error: 'This account was created via Mobile OTP without a password. Please use Mobile OTP Sign In, or set a password below to continue.',
          code: 'NO_PASSWORD_SET',
          phone: existingProfile.phone || undefined,
        };
      }
      return {
        error: 'Incorrect password entered. If you forgot your password, you can sign in directly using Mobile OTP.',
        code: 'INVALID_PASSWORD',
        phone: existingProfile.phone || undefined,
      };
    }
    return {
      error: 'Invalid email or password. Please check your credentials or register for a new account.',
      code: 'ACCOUNT_NOT_FOUND',
    };
  }

  const clearRejectedAuthSession = async () => {
    if (signedInWithSupabase && supabase) {
      try {
        await supabase.auth.signOut();
      } catch {
        // Non-blocking
      }
    }
    try {
      const cs = await cookies();
      cs.set('parkbnb_auth_token', '', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 0,
        expires: new Date(0),
        path: '/',
      });
      cs.delete('parkbnb_auth_token');
      for (const c of cs.getAll()) {
        if (c.name.startsWith('sb-') && c.name.includes('-auth-token')) {
          cs.set(c.name, '', { maxAge: 0, expires: new Date(0), path: '/' });
          cs.delete(c.name);
        }
      }
    } catch {
      // Non-request context
    }
  };

  if (authenticatedProfile.status === 'suspended') {
    await clearRejectedAuthSession();
    return {
      error: 'Your account is suspended. Please contact ParkBnB Support for assistance.',
      code: 'ACCOUNT_SUSPENDED',
    };
  }

  // Enforce strict role-vs-portal boundary before issuing any session cookie
  const mismatch = getRoleMismatchMessage(authenticatedProfile.role, portalContext);
  if (mismatch) {
    await clearRejectedAuthSession();
    return {
      error: mismatch.message,
      code: mismatch.code,
      title: mismatch.title,
      accountRole: mismatch.actualRole,
      expectedPortalPath: mismatch.expectedPortalPath,
      expectedPortalLabel: mismatch.expectedPortalLabel,
    };
  }

  const maintBlock = await ensureServiceNotInMaintenance(authenticatedProfile.role);
  if (maintBlock) {
    await clearRejectedAuthSession();
    return maintBlock;
  }

  // 5. Set cryptographically signed session cookie (30 days persistent)
  const cookieStore = await cookies();
  const { token } = signSessionToken({
    sub: authenticatedProfile.id,
    email: authenticatedProfile.email || email,
    phone: authenticatedProfile.phone,
    name: authenticatedProfile.full_name,
    role: authenticatedProfile.role,
  });
  cookieStore.set('parkbnb_auth_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 30, // 30 days
    path: '/',
  });

  return { success: true, role: authenticatedProfile.role };
  } catch (err: any) {
    console.error('[Auth] loginAction unexpected error:', err);
    return { error: err?.message || 'Unable to sign in right now. Please try again.' };
  }
}

export async function registerAction(formData: FormData) {
  try {
  const maintBlock = await ensureServiceNotInMaintenance();
  if (maintBlock) {
    return maintBlock;
  }
  const full_name = (formData.get('full_name') as string)?.trim();
  const email = (formData.get('email') as string)?.trim().toLowerCase();
  const password = formData.get('password') as string;
  const phone = ((formData.get('phone') as string) || '').replace(/\D/g, '').slice(-10);
  const role = ((formData.get('role') as string) || 'customer') as 'customer' | 'provider';
  const acceptLegalRaw = formData.get('accept_legal_policies');
  const acceptOwnerRaw = formData.get('accept_owner_responsibilities');
  const marketingRaw = formData.get('marketing_consent');

  const acceptLegal = acceptLegalRaw === 'true' || acceptLegalRaw === 'on';
  const acceptOwner = acceptOwnerRaw === 'true' || acceptOwnerRaw === 'on';
  const marketingConsent = marketingRaw === 'true' || marketingRaw === 'on';

  if (!acceptLegal) {
    return {
      error: 'You must explicitly accept the Privacy Policy and Terms & Conditions to register.',
    };
  }
  if (role === 'provider' && !acceptOwner) {
    return {
      error: 'Parking space hosts must acknowledge owner property authority and responsibilities.',
    };
  }

  const validation = registerSchema.safeParse({ full_name, email, password, phone, role });
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }

  const store = getLocalStore();
  const existing = store.getProfileByEmail(email) || (await repository.getProfileByEmail(email));
  if (existing) {
    return { error: 'An account with this email address already exists. Please sign in.' };
  }

  if (phone) {
    const existingPhone = store.getProfileByPhone(phone) || (await repository.getProfileByPhone(phone));
    if (existingPhone) {
      return {
        error: 'An account with this mobile number already exists. Please sign in with Mobile OTP or email.',
      };
    }
  }

  // Payout validation if host registration
  let bank_name: string | null = null;
  let bank_account_holder: string | null = null;
  let bank_account_number: string | null = null;
  let bank_ifsc_code: string | null = null;
  let upi_id: string | null = null;
  let payout_preference: 'bank_transfer' | 'upi' = 'bank_transfer';

  if (role === 'provider') {
    bank_name = (formData.get('bank_name') as string)?.trim() || null;
    bank_account_holder = (formData.get('bank_account_holder') as string)?.trim() || full_name;
    bank_account_number = (formData.get('bank_account_number') as string)?.trim() || null;
    const confirm_account_number = (formData.get('confirm_account_number') as string)?.trim() || null;
    bank_ifsc_code = (formData.get('bank_ifsc_code') as string)?.trim()?.toUpperCase() || null;
    upi_id = (formData.get('upi_id') as string)?.trim() || null;
    payout_preference = (formData.get('payout_preference') as 'bank_transfer' | 'upi') || 'bank_transfer';

    if (bank_account_number && confirm_account_number && bank_account_number !== confirm_account_number) {
      return { error: 'Bank account number and confirmation account number do not match.' };
    }
    if (bank_account_number && !/^\d{9,18}$/.test(bank_account_number)) {
      return { error: 'Please enter a valid Indian bank account number (9 to 18 digits).' };
    }
    if (bank_ifsc_code && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank_ifsc_code)) {
      return { error: 'Please enter a valid 11-digit IFSC code (e.g. SBIN0001234, HDFC0000240).' };
    }
    if (upi_id && !/^[\w.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(upi_id)) {
      return { error: 'Please enter a valid UPI ID (e.g. name@okhdfcbank or 9876543210@upi).' };
    }
  }

  // 1. Attempt Supabase user creation with auto-confirmation if service role key is available
  let supabaseUserId: string | null = null;
  const adminClient = getSupabaseServiceRoleClient();
  if (adminClient) {
    try {
      const { data: adminCreated, error: adminErr } = await adminClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name, role },
      });
      if (!adminErr && adminCreated?.user?.id) {
        supabaseUserId = adminCreated.user.id;
      } else if (adminErr) {
        console.info('[Auth] Service role admin createUser note:', adminErr.message);
        const msg = adminErr.message.toLowerCase();
        const isDuplicateAuthUser =
          adminErr.status === 422 ||
          msg.includes('already been registered') ||
          msg.includes('already exists') ||
          msg.includes('duplicate');
        if (isDuplicateAuthUser) {
          // Never overwrite password or role metadata on an existing auth.users account.
          return {
            error:
              'An account with this email address already exists. Please sign in or reset your password.',
          };
        }
      }
    } catch (err) {
      console.warn('[Auth] Service role admin auth exception:', err);
    }
  }

  if (!supabaseUserId) {
    const supabase = await getSupabaseServerClient();
    if (supabase) {
      try {
        const { data } = await supabase.auth.signUp({
          email,
          password,
          options: {
            data: { full_name, role },
          },
        });
        if (data?.user?.id) {
          supabaseUserId = data.user.id;
        }
      } catch (err) {
        console.warn('[Auth] Supabase signUp non-blocking notice:', err);
      }
    }
  }

  // Prevent orphan profile cookie when live Supabase is active (profiles.id references auth.users.id)
  if (!supabaseUserId && getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test') {
    return {
      error: 'Unable to provision your authentication account right now. If you already registered, please sign in instead.',
    };
  }

  // 2. Consistent UUID identifier
  const userId = supabaseUserId || crypto.randomUUID();
  const customerPublicId = generateCustomerPublicId();

  // 3. Save cryptographically hashed password credential with unique salt
  const { hash, salt } = hashPassword(password);
  store.saveAuthCredentials({
    userId,
    email,
    passwordHash: hash,
    salt,
    role,
    fullName: full_name,
    phone: phone || null,
    createdAt: new Date().toISOString(),
  });

  // 4. Save Customer/Host Profile with persistent password hash in database
  const newProfile: Profile = {
    id: userId,
    customer_public_id: customerPublicId,
    full_name,
    email,
    phone: phone || null,
    phone_verified: false,
    role,
    status: 'active',
    password_hash: hash,
    password_salt: salt,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  const savedProfile = await repository.upsertProfile(newProfile);

  let savedProvider: ProviderProfile | null = null;
  if (role === 'provider') {
    const newProvider: ProviderProfile = {
      id: userId,
      owner_public_id: generateOwnerPublicId(),
      provider_type: 'individual_residential',
      verification_status: 'approved',
      verified_at: new Date().toISOString(),
      bank_name: bank_name || null,
      bank_account_number: bank_account_number || null,
      bank_account_holder: bank_account_holder || full_name,
      bank_ifsc_code: bank_ifsc_code || null,
      upi_id: upi_id || null,
      payout_preference: payout_preference || 'bank_transfer',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    savedProvider = await repository.upsertProviderProfile(newProvider);
  }

  // Send welcome notification (non-blocking, deterministic idempotency key)
  try {
    await notificationService.sendNotification({
      userId,
      recipientRole: role === 'provider' ? 'provider' : 'customer',
      eventType: role === 'provider' ? 'OWNER_WELCOME' : 'CUSTOMER_WELCOME',
      title: role === 'provider' ? 'Welcome to ParkBnB Hosting!' : 'Welcome to ParkBnB!',
      message:
        role === 'provider'
          ? `Hi ${full_name}, your host account is ready. Add your parking space and start earning today.`
          : `Hi ${full_name}, your account is ready. Search verified parking spots and reserve in seconds.`,
      link: role === 'provider' ? '/host/spaces/new' : '/search',
      idempotencyKey: `welcome:${userId}`,
    });
  } catch {
    // Non-blocking: never fail registration because of notification dispatch
  }

  // Record explicit legal consent versions using server timestamps
  try {
    let ipAddress: string | null = null;
    let userAgent: string | null = null;
    try {
      const hdrs = await headers();
      ipAddress = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() || hdrs.get('x-real-ip') || null;
      userAgent = hdrs.get('user-agent') || null;
    } catch {
      // Non-request test context
    }

    const publishedDocs = await legalRepository.getAllPublishedDocuments();
    const userPublicRef = savedProvider?.owner_public_id || savedProfile.customer_public_id || null;
    const acceptancesToSave: Parameters<typeof legalRepository.recordBulkLegalAcceptances>[0] = [
      {
        userId,
        userPublicRef,
        documentId: publishedDocs.privacy_policy.id,
        documentType: 'privacy_policy',
        documentVersion: publishedDocs.privacy_policy.version,
        accepted: true,
        acceptanceContext: 'registration',
        marketingConsent,
        ipAddress,
        userAgent,
      },
      {
        userId,
        userPublicRef,
        documentId: publishedDocs.terms_and_conditions.id,
        documentType: 'terms_and_conditions',
        documentVersion: publishedDocs.terms_and_conditions.version,
        accepted: true,
        acceptanceContext: 'registration',
        marketingConsent,
        ipAddress,
        userAgent,
      },
    ];

    if (role === 'provider') {
      acceptancesToSave.push({
        userId,
        userPublicRef,
        documentId: publishedDocs.terms_and_conditions.id,
        documentType: 'owner_responsibilities',
        documentVersion: publishedDocs.terms_and_conditions.version,
        accepted: true,
        acceptanceContext: 'registration',
        marketingConsent,
        ipAddress,
        userAgent,
      });
    }

    if (marketingConsent) {
      acceptancesToSave.push({
        userId,
        userPublicRef,
        documentId: publishedDocs.privacy_policy.id,
        documentType: 'marketing_communications',
        documentVersion: publishedDocs.privacy_policy.version,
        accepted: true,
        acceptanceContext: 'registration',
        marketingConsent: true,
        ipAddress,
        userAgent,
      });
    }

    await legalRepository.recordBulkLegalAcceptances(acceptancesToSave);
  } catch (consentErr) {
    console.warn('[Auth] Legal acceptance recording notice:', consentErr);
  }

  // 5. Issue persistent 30-day session token cookie
  const cookieStore = await cookies();
  const { token } = signSessionToken({
    sub: userId,
    email,
    phone: phone || null,
    name: full_name,
    role,
  });
  cookieStore.set('parkbnb_auth_token', token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 60 * 60 * 24 * 30,
    path: '/',
  });

  return {
    success: true,
    role,
    userId,
    profile: {
      full_name: savedProfile.full_name,
      email: savedProfile.email,
      phone: savedProfile.phone,
      customer_public_id: savedProfile.customer_public_id,
      owner_public_id: savedProvider?.owner_public_id || null,
    },
  };
  } catch (err: any) {
    console.error('[Auth] registerAction unexpected error:', err);
    return { error: err?.message || 'Registration could not be completed. Please try again.' };
  }
}

export async function logoutAction() {
  const supabase = await getSupabaseServerClient();
  if (supabase) {
    try {
      await supabase.auth.signOut();
    } catch {
      // Ignore
    }
  }

  const cookieStore = await cookies();
  cookieStore.set('parkbnb_auth_token', '', {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge: 0,
    expires: new Date(0),
    path: '/',
  });
  cookieStore.delete('parkbnb_auth_token');

  // Also clear any Supabase session cookies
  const allCookies = cookieStore.getAll();
  for (const c of allCookies) {
    if (c.name.startsWith('sb-') && c.name.includes('-auth-token')) {
      cookieStore.set(c.name, '', { maxAge: 0, expires: new Date(0), path: '/' });
      cookieStore.delete(c.name);
    }
  }

  redirect('/');
}

export async function updateHostPayoutDetailsAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required. Please sign in as a host.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const bank_name = (formData.get('bank_name') as string)?.trim() || null;
  const bank_account_holder = (formData.get('bank_account_holder') as string)?.trim() || null;
  const bank_account_number = (formData.get('bank_account_number') as string)?.trim() || null;
  const confirm_account_number = (formData.get('confirm_account_number') as string)?.trim() || null;
  const bank_ifsc_code = (formData.get('bank_ifsc_code') as string)?.trim()?.toUpperCase() || null;
  const upi_id = (formData.get('upi_id') as string)?.trim() || null;
  const payout_preference = (formData.get('payout_preference') as 'bank_transfer' | 'upi') || 'bank_transfer';

  if (bank_account_number && confirm_account_number && bank_account_number !== confirm_account_number) {
    return { error: 'Bank account number and confirmation account number do not match.' };
  }
  if (bank_account_number && !/^\d{9,18}$/.test(bank_account_number)) {
    return { error: 'Please enter a valid Indian bank account number (9 to 18 digits).' };
  }
  if (bank_ifsc_code && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank_ifsc_code)) {
    return { error: 'Please enter a valid 11-digit IFSC code (e.g. SBIN0001234, HDFC0000240).' };
  }
  if (upi_id && !/^[\w.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(upi_id)) {
    return { error: 'Please enter a valid UPI ID (e.g. name@okhdfcbank or 9876543210@upi).' };
  }

  const store = getLocalStore();
  const existingProvider = store.getProviderProfile(session.user.id);
  if (!existingProvider) {
    store.saveProviderProfile({
      id: session.user.id,
      provider_type: 'individual_residential',
      verification_status: 'draft',
      bank_name,
      bank_account_holder: bank_account_holder || session.profile?.full_name || null,
      bank_account_number,
      bank_ifsc_code,
      upi_id,
      payout_preference,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
  } else {
    store.updateProviderPayoutDetails(session.user.id, {
      bank_name,
      bank_account_holder: bank_account_holder || existingProvider.bank_account_holder || session.profile?.full_name || null,
      bank_account_number,
      bank_ifsc_code,
      upi_id,
      payout_preference,
    });
  }

  store.recordAuditLog({
    operator_email: session.profile?.email || 'host@parkbnb.in',
    action: 'HOST_PAYOUT_DETAILS_UPDATED',
    category: 'host',
    target_id: session.user.id,
    target_name: session.profile?.full_name || 'Host',
    details: `Host updated payout settlement account details. IFSC: ${bank_ifsc_code || 'None'}, UPI: ${upi_id || 'None'}, Route: ${payout_preference}`,
  });

  revalidatePath('/host');
  revalidatePath('/host/earnings');
  revalidatePath('/host/spaces/new');
  revalidatePath('/admin/hosts');

  return { success: true };
}

/**
 * Direct Mobile OTP Customer Login Action
 */
export async function customerLoginWithOtpAction(params: {
  phone: string;
  otp: string;
  portalContext?: LoginPortalContext;
}) {
  const maintBlock = await ensureServiceNotInMaintenance();
  if (maintBlock) return { error: maintBlock.error };
  const result = await verifyOtpAction({
    phone: params.phone,
    otp: params.otp,
    portalContext: params.portalContext,
  });
  if (result.error) {
    return {
      error: result.error,
      code: (result as any).code,
      title: (result as any).title,
      accountRole: (result as any).accountRole,
      expectedPortalPath: (result as any).expectedPortalPath,
      expectedPortalLabel: (result as any).expectedPortalLabel,
    };
  }
  return {
    success: true,
    role: result.profile?.role || 'customer',
    userId: result.profile?.id,
  };
}

/**
 * Set or Reset Account Password via Mobile OTP Verification
 */
export async function setAccountPasswordWithOtpAction(params: {
  phone: string;
  otp: string;
  newPassword: string;
  email?: string;
  portalContext?: LoginPortalContext;
}) {
  const maintBlock = await ensureServiceNotInMaintenance();
  if (maintBlock) return { error: maintBlock.error };
  const { phone, otp, newPassword, email, portalContext } = params;

  if (!newPassword || newPassword.length < 6) {
    return { error: 'Password must be at least 6 characters long.' };
  }

  // 1. Verify OTP first
  const otpRes = await verifyOtpAction({
    phone,
    otp,
    customerDetails: email ? { email } : undefined,
    portalContext,
  });

  if (otpRes.error || !otpRes.profile) {
    return {
      error: otpRes.error || 'Failed to verify mobile OTP.',
      code: (otpRes as any).code,
      title: (otpRes as any).title,
      accountRole: (otpRes as any).accountRole,
      expectedPortalPath: (otpRes as any).expectedPortalPath,
      expectedPortalLabel: (otpRes as any).expectedPortalLabel,
    };
  }

  // 2. Hash and save password
  const store = getLocalStore();
  const { hash, salt } = hashPassword(newPassword);
  const targetEmail = (email || otpRes.profile.email || `${phone.replace(/\D/g, '').slice(-10)}@phone.parkbnb.in`).toLowerCase().trim();

  store.saveAuthCredentials({
    userId: otpRes.profile.id,
    email: targetEmail,
    passwordHash: hash,
    salt,
    role: otpRes.profile.role,
    fullName: otpRes.profile.full_name,
    phone: otpRes.profile.phone,
    createdAt: new Date().toISOString(),
  });

  // Ensure profile email is updated if new email was provided
  if (email && otpRes.profile.email !== targetEmail) {
    await repository.updateProfile(otpRes.profile.id, { email: targetEmail });
  }

  store.recordAuditLog({
    operator_email: targetEmail,
    action: 'PASSWORD_SET_VIA_OTP',
    category: 'auth',
    target_id: otpRes.profile.id,
    target_name: otpRes.profile.full_name,
    details: 'Customer established account password via mobile OTP verification.',
  });

  return { success: true, role: otpRes.profile.role };
}

/**
 * Complete Customer Onboarding from Checkout (Full Name, Email, Password & Vehicle)
 */
export async function completeCustomerOnboardingAction(params: {
  fullName: string;
  email?: string;
  password?: string;
  vehiclePlate: string;
  vehicleType?: VehicleType;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required. Please verify your mobile number.' };
  }
  if (session.role !== 'customer') {
    return {
      error:
        session.role === 'provider'
          ? 'Parking Owner (Host) accounts cannot complete Driver booking onboarding.'
          : 'Staff / Admin accounts cannot complete Driver booking onboarding.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { fullName, email, password, vehiclePlate, vehicleType } = params;

  if (!fullName || fullName.trim().length < 2) {
    return { error: 'Please enter your full legal name.' };
  }

  if (!vehiclePlate || vehiclePlate.trim().length < 4) {
    return { error: 'Please enter a valid vehicle license plate number.' };
  }

  const store = getLocalStore();

  // 1. Update customer profile details
  const updates: Partial<Profile> = {
    full_name: fullName.trim(),
  };
  if (email && email.trim()) {
    updates.email = email.trim().toLowerCase();
  }
  await repository.updateProfile(session.user.id, updates);

  // 2. If password provided, save credentials for email sign-in
  if (password && password.length >= 6) {
    const credEmail = (email?.trim() || session.profile?.email || `${session.user.phone}@phone.parkbnb.in`).toLowerCase();
    const { hash, salt } = hashPassword(password);
    store.saveAuthCredentials({
      userId: session.user.id,
      email: credEmail,
      passwordHash: hash,
      salt,
      role: 'customer',
      fullName: fullName.trim(),
      phone: session.user.phone || null,
      createdAt: new Date().toISOString(),
    });

    store.recordAuditLog({
      operator_email: credEmail,
      action: 'PASSWORD_SET_ON_CHECKOUT',
      category: 'auth',
      target_id: session.user.id,
      target_name: fullName.trim(),
      details: 'Customer created account password during booking checkout.',
    });
  }

  // 3. Save vehicle into customer smart memory
  const cleanPlate = vehiclePlate.trim().toUpperCase();
  const existingVehicles = await repository.getVehiclesByCustomer(session.user.id);
  const vehicleId = crypto.randomUUID();
  const newVehicle: CustomerVehicle = {
    id: vehicleId,
    customer_id: session.user.id,
    vehicle_type: vehicleType || 'car_sedan',
    registration_number: cleanPlate,
    is_default: existingVehicles.length === 0,
    created_at: new Date().toISOString(),
  };
  await repository.createVehicle(newVehicle);

  return { success: true, vehicle: newVehicle };
}
