'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { repository } from '@/lib/db/supabase-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import {
  evaluateCheckInWindow,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import { getRazorpayRouteConfig } from '@/lib/payments/razorpay-route';

/**
 * Host Gate Check-In: Confirms arrival of driver's vehicle at the gate, marks booking active
 */
export async function hostCheckInAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  if (session.role !== 'provider') {
    return { error: 'Only Parking Owner (Host) accounts can perform host gate check-in.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  // Always hydrate authoritative booking from Supabase DB before mutating local store
  const prevBooking = (await repository.getBookingById(bookingId)) || store.getBookingById(bookingId);
  if (!prevBooking) {
    return { error: 'Booking reservation not found.' };
  }
  if (prevBooking.provider_id !== session.user.id) {
    return { error: 'Unauthorized to manage clearance for this booking.' };
  }

  // Idempotency guard: if customer or host already checked in, snap UI smoothly without error
  if (prevBooking.status === 'active' || prevBooking.checkout_status === 'CHECKED_IN') {
    realtimeBus.emit({
      domain: 'booking',
      action: 'CHECKED_IN',
      entityId: prevBooking.id,
      bookingId: prevBooking.id,
      spaceId: prevBooking.space_id,
      customerId: prevBooking.customer_id,
      providerId: prevBooking.provider_id,
    });
    return { success: true, alreadyCheckedIn: true, booking: prevBooking };
  }

  const checkInEval = evaluateCheckInWindow(prevBooking, Date.now());
  if (!checkInEval.allowed) {
    if (checkInEval.reason === 'expired' && isUncheckedInExpiredBooking(prevBooking)) {
      await overstayRepo.expireUncheckedInBooking(prevBooking);
      revalidatePath('/host/bookings');
      revalidatePath('/host');
      revalidatePath('/account/bookings');
      revalidatePath(`/account/bookings/${prevBooking.id}`);
      revalidatePath('/admin/bookings');
    }
    return { error: checkInEval.errorMessage || 'Check-in window is not active for this booking.' };
  }

  const snapshot = { ...prevBooking };
  store.createBooking(prevBooking, false);
  const result = store.hostCheckInBooking(prevBooking.id, session.user.id);

  if (!result.success) {
    return { error: result.error || 'Failed to check in driver.' };
  }

  const nowIso = new Date().toISOString();
  const updated =
    (await overstayRepo.updateBookingOverstayState(
      prevBooking.id,
      {
        status: 'active',
        checkout_status: 'CHECKED_IN',
        occupancy_status: 'occupied',
        gate_status: 'checked_in',
        check_in_at: nowIso,
      },
      {
        previousBooking: snapshot,
        actorId: session.user.id,
        actorRole: 'provider',
        reason: 'Host granted gate entry clearance',
      }
    )) || result.booking;

  // Notify customer immediately via In-App + FCM Push
  await notificationService.sendNotification({
    userId: prevBooking.customer_id,
    recipientRole: 'customer',
    eventType: 'GATE_CHECK_IN',
    title: 'Gate Entry Cleared — Checked In',
    message: `The parking host confirmed your arrival for ${prevBooking.booking_reference} (Slot ${prevBooking.space?.identifier || 'Assigned'}). Your parking session is now active.`,
    bookingId: prevBooking.id,
    link: `/account/bookings/${prevBooking.id}`,
    idempotencyKey: `gate_checkin_cust:${prevBooking.id}`,
  });

  revalidatePath('/host/bookings');
  revalidatePath('/host');
  revalidatePath('/admin/bookings');
  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${prevBooking.id}`);

  return { success: true, booking: (await repository.getBookingById(prevBooking.id)) || updated };
}

/**
 * Host Gate Check-Out: Remotely confirms vehicle departed, marks space vacant, frees slot
 */
export async function hostCheckOutAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await overstayRepo.confirmOccupancyRemotely({
    bookingId,
    actorId: session.user.id,
    actorRole: session.role,
    action: 'vehicle_left',
    notes: 'Host confirmed vehicle has departed',
    signalSource: 'owner_remote',
  });

  if (!res.success) {
    return { error: res.error || 'Failed to confirm vehicle departure.' };
  }

  revalidatePath('/host/bookings');
  revalidatePath('/host/spaces');
  revalidatePath('/host/earnings');
  revalidatePath('/host');
  revalidatePath('/admin/bookings');
  revalidatePath(`/account/bookings/${bookingId}`);
  revalidatePath('/search');

  return { success: true, booking: res.booking };
}

/**
 * Host Reports Overstay / Delayed Departure — confirms overstay & blocks conflicting bookings
 */
export async function hostReportOverstayAction(params: {
  bookingId: string;
  notes: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const res = await overstayRepo.confirmOccupancyRemotely({
    bookingId: params.bookingId,
    actorId: session.user.id,
    actorRole: session.role,
    action: 'still_parked',
    notes: params.notes || 'Vehicle remains parked past scheduled checkout time.',
    signalSource: 'owner_remote',
  });

  if (!res.success) {
    return { error: res.error || 'Failed to confirm overstay.' };
  }

  revalidatePath('/host/bookings');
  revalidatePath('/host');
  revalidatePath(`/account/bookings/${params.bookingId}`);
  revalidatePath('/admin/bookings');
  revalidatePath('/search');

  return { success: true, booking: res.booking };
}

/**
 * Host Banking & UPI Details Update
 */
export async function updateProviderBankingAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const bankName = (formData.get('bank_name') as string)?.trim() || null;
  const bankAccountNumber = (formData.get('bank_account_number') as string)?.trim() || null;
  const bankIfscCode = (formData.get('bank_ifsc_code') as string)?.trim().toUpperCase() || null;
  const bankAccountHolder = (formData.get('bank_account_holder') as string)?.trim() || null;
  const upiId = (formData.get('upi_id') as string)?.trim() || null;
  const payoutPreference = (formData.get('payout_preference') as 'bank_transfer' | 'upi') || 'bank_transfer';

  if (bankIfscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bankIfscCode)) {
    return { error: 'Please enter a valid 11-character Indian Bank IFSC code (e.g. HDFC0001234).' };
  }

  if (bankAccountNumber && bankAccountNumber.length < 8) {
    return { error: 'Please enter a valid bank account number.' };
  }

  if (upiId && !/^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(upiId)) {
    return { error: 'Please enter a valid UPI ID format (e.g. yourname@okhdfcbank).' };
  }

  const store = getLocalStore();
  const updated = store.updateProviderBankingDetails(session.user.id, {
    bank_name: bankName,
    bank_account_number: bankAccountNumber,
    bank_ifsc_code: bankIfscCode,
    bank_account_holder: bankAccountHolder,
    upi_id: upiId,
    payout_preference: payoutPreference,
  });

  const persisted = await repository.upsertProviderProfile({
    id: session.user.id,
    bank_name: bankName,
    bank_account_number: bankAccountNumber,
    bank_ifsc_code: bankIfscCode,
    bank_account_holder: bankAccountHolder,
    upi_id: upiId,
    payout_preference: payoutPreference,
  });

  if (!updated && !persisted) {
    return { error: 'Provider profile not found.' };
  }

  revalidatePath('/host/earnings');
  revalidatePath('/host');
  revalidatePath('/admin/hosts');
  revalidatePath('/admin/verifications');

  return { success: true, provider: persisted || updated };
}

/**
 * Host Request Payout Disbursement
 */
export async function requestHostPayoutAction(params: {
  amount: number;
  paymentMethod: 'NEFT' | 'IMPS' | 'UPI';
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const routeCfg = getRazorpayRouteConfig();
  if (!routeCfg.routeEnabled) {
    return {
      error:
        'Manual payout requests are disabled. Settlements are processed automatically via Razorpay Route once activated and after verified booking completion.',
    };
  }

  const routeAccount = await marketplacePaymentService.getOwnerRouteAccount(session.user.id);
  if (!routeAccount || routeAccount.activation_status !== 'ACTIVE') {
    return {
      error: `Your Razorpay Route Linked Account status is ${routeAccount?.activation_status || 'NOT_STARTED'}. Complete Route KYC activation before transfers can settle.`,
    };
  }

  // Only attempt release for held transfers belonging to this owner's already-completed bookings
  const [transfers, allBookings] = await Promise.all([
    marketplacePaymentService.getTransfersByOwnerId(session.user.id),
    repository.getAllBookings(),
  ]);
  const bookingMap = new Map(allBookings.map((b) => [b.id, b]));
  const eligible = transfers.filter((t) => {
    const bk = bookingMap.get(t.booking_id);
    return t.on_hold && t.transfer_status === 'pending' && bk?.status === 'completed';
  });

  if (eligible.length === 0) {
    return {
      error:
        'No held Route transfers for completed bookings are pending release. Ongoing bookings remain held until platform-verified completion, and released transfers settle automatically to your bank.',
    };
  }

  let releasedAmountPaise = 0;
  const releasedRefs: string[] = [];
  for (const trf of eligible) {
    const bk = bookingMap.get(trf.booking_id)!;
    const rel = await marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
      booking: bk,
      actorId: session.user.id,
      actorRole: 'provider',
      verificationSource: 'owner_confirmed_post_end',
    });
    if (rel.releasedCount > 0) {
      releasedAmountPaise += trf.amount_paise;
      if (trf.razorpay_transfer_id) releasedRefs.push(trf.razorpay_transfer_id);
    }
  }

  if (releasedRefs.length === 0) {
    return { error: 'Unable to release transfers yet. Please check Razorpay Route status or contact support.' };
  }

  revalidatePath('/host/earnings');
  revalidatePath('/host');
  revalidatePath('/admin/payments');

  return {
    success: true,
    reference: releasedRefs.join(', '),
    amount: releasedAmountPaise / 100,
    method: params.paymentMethod,
  };
}

/**
 * Host sends emergency gate notification to driver
 */
export async function hostSendEmergencyNoticeAction(params: {
  bookingId: string;
  message: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { bookingId, message } = params;
  if (!message || message.trim().length < 5) {
    return { error: 'Please provide a clear emergency message for the driver.' };
  }

  const store = getLocalStore();
  const booking = store.getBookingById(bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  if (booking.provider_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Unauthorized.' };
  }

  store.recordAuditLog({
    operator_email: session.profile?.email || 'host@parkbnb.in',
    action: 'EMERGENCY_DRIVER_NOTICE_DISPATCHED',
    category: 'booking',
    target_id: bookingId,
    target_name: booking.booking_reference,
    details: `Host dispatched emergency gate alert to driver of vehicle ${booking.vehicle?.registration_number || 'Plate'}: "${message}"`,
  });

  return { success: true, message: 'Emergency alert dispatched to driver in-app notification center.' };
}


/**
 * Host Onboarding & KYC Submission
 */
export async function submitHostOnboardingKYCAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required. Please sign in.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const business_name = (formData.get('business_name') as string)?.trim() || null;
  const provider_type = (formData.get('provider_type') as any) || 'individual_residential';
  const pan_number = (formData.get('pan_number') as string)?.trim()?.toUpperCase() || null;
  const gstin = (formData.get('gstin') as string)?.trim()?.toUpperCase() || null;
  const bank_name = (formData.get('bank_name') as string)?.trim() || null;
  const bank_account_number = (formData.get('bank_account_number') as string)?.trim() || null;
  const bank_account_holder = (formData.get('bank_account_holder') as string)?.trim() || session.profile?.full_name || null;
  const bank_ifsc_code = (formData.get('bank_ifsc_code') as string)?.trim()?.toUpperCase() || null;
  const upi_id = (formData.get('upi_id') as string)?.trim() || null;
  const payout_preference = (formData.get('payout_preference') as 'bank_transfer' | 'upi') || 'bank_transfer';
  const authority_evidence = (formData.get('authority_evidence') as string)?.trim();

  if (pan_number && !/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(pan_number)) {
    return { error: 'Please enter a valid 10-character Indian PAN number (e.g. ABCDE1234F).' };
  }

  if (gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gstin)) {
    return { error: 'Please enter a valid 15-character GSTIN number.' };
  }

  if (bank_account_number && !/^\d{9,18}$/.test(bank_account_number)) {
    return { error: 'Please enter a valid bank account number (9 to 18 digits).' };
  }

  if (bank_ifsc_code && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank_ifsc_code)) {
    return { error: 'Please enter a valid 11-digit IFSC code.' };
  }

  if (upi_id && !/^[\w.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(upi_id)) {
    return { error: 'Please enter a valid UPI ID (e.g. name@okhdfcbank).' };
  }

  const store = getLocalStore();
  const existingProvider = (await repository.getProviderProfile(session.user.id)) || store.getProviderProfile(session.user.id);

  const updatedProvider = {
    id: session.user.id,
    provider_type,
    business_name: business_name || existingProvider?.business_name || null,
    pan_number: pan_number || existingProvider?.pan_number || null,
    gstin: gstin || existingProvider?.gstin || null,
    verification_status:
      existingProvider?.verification_status === 'approved' ? ('approved' as const) : ('submitted' as const),
    rejection_reason: null,
    verified_at: existingProvider?.verified_at || null,
    bank_name: bank_name || existingProvider?.bank_name || null,
    bank_account_number: bank_account_number || existingProvider?.bank_account_number || null,
    bank_account_holder: bank_account_holder || existingProvider?.bank_account_holder || null,
    bank_ifsc_code: bank_ifsc_code || existingProvider?.bank_ifsc_code || null,
    upi_id: upi_id || existingProvider?.upi_id || null,
    payout_preference,
    commission_rate: existingProvider?.commission_rate ?? 0.1,
    created_at: existingProvider?.created_at || new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  await repository.upsertProviderProfile(updatedProvider);

  // Never log raw PAN/bank/KYC numbers into audit logs
  store.recordAuditLog({
    operator_email: session.profile?.email || 'host',
    action: 'HOST_KYC_SUBMITTED',
    category: 'host',
    target_id: session.user.id,
    target_name: business_name || session.profile?.full_name || 'Host',
    details: `Owner submitted onboarding verification. Type: ${provider_type}, PAN provided: ${Boolean(pan_number)}, Bank provided: ${Boolean(bank_account_number)}, Authority Notes: ${authority_evidence ? 'Submitted' : 'Standard'}`,
  });

  revalidatePath('/host');
  revalidatePath('/host/onboarding');
  revalidatePath('/admin/hosts');
  revalidatePath('/admin/verifications');

  return { success: true, provider: updatedProvider };
}

/**
 * Retrieves Calendar data for parking owner: Spaces, Bookings, Weekly Rules, Active Holds & Maintenance Blocks
 */
export async function getHostCalendarDataAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  const [spaces, bookings, blocks] = await Promise.all([
    repository.getSpacesByProvider(session.user.id),
    repository.getBookingsByProvider(session.user.id),
    availabilityRepo.getProviderBlocks(session.user.id),
  ]);

  const weeklyRulesBySpace: Record<string, any[]> = {};
  const holdsBySpace: Record<string, any[]> = {};
  const auditLogsBySpace: Record<string, any[]> = {};

  await Promise.all(
    spaces.map(async (s) => {
      const [rules, logs] = await Promise.all([
        availabilityRepo.getWeeklyRules(s.id),
        availabilityRepo.getSpaceAuditLogs(s.id),
      ]);
      weeklyRulesBySpace[s.id] = rules;
      holdsBySpace[s.id] = store.getActiveHoldsForSpace(s.id);
      auditLogsBySpace[s.id] = logs.slice(0, 20);
    })
  );

  return {
    success: true,
    spaces,
    bookings,
    blocks,
    weeklyRulesBySpace,
    holdsBySpace,
    auditLogsBySpace,
  };
}

/**
 * Creates an Availability / Maintenance Block on a parking space
 */
export async function createHostAvailabilityBlockAction(params: {
  spaceId: string;
  startTime: string;
  endTime: string;
  reason: string;
  privateNote?: string;
  blockType?: 'full_day' | 'time_range' | 'multi_day';
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { spaceId, startTime, endTime, reason, privateNote, blockType } = params;
  if (!spaceId || !startTime || !endTime) {
    return { error: 'Please specify the parking space and time range.' };
  }

  const result = await availabilityRepo.createAvailabilityBlock({
    spaceId,
    actorId: session.user.id,
    actorRole: session.role === 'admin' ? 'admin' : 'owner',
    startTime,
    endTime,
    blockType: blockType || 'time_range',
    reason: reason || 'Maintenance / Private use',
    privateNote,
  });

  if (!result.success) {
    return { error: result.error || 'Failed to create availability block.' };
  }

  revalidatePath('/host/calendar');
  revalidatePath('/host/spaces');
  revalidatePath('/search');

  return { success: true, block: result.block };
}

/**
 * Removes an Availability / Maintenance Block
 */
export async function deleteHostAvailabilityBlockAction(blockId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const result = await availabilityRepo.deleteAvailabilityBlock({
    blockId,
    actorId: session.user.id,
    actorRole: session.role === 'admin' ? 'admin' : 'owner',
  });

  if (!result.success) {
    return { error: result.error || 'Failed to remove block or unauthorized.' };
  }

  revalidatePath('/host/calendar');
  revalidatePath('/host/spaces');
  revalidatePath('/search');

  return { success: true };
}

/**
 * Retrieves full details for an individual space for host editing
 */
export async function getHostSpaceDetailAction(spaceId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  const space = store.getSpaceById(spaceId);

  if (!space || (space.provider_id !== session.user.id && session.role !== 'admin')) {
    return { error: 'Parking space not found or unauthorized.' };
  }

  const blocks = store.getAvailabilityBlocks(spaceId);
  const bookings = store.getAllBookings().filter(b => b.space_id === spaceId);

  return {
    success: true,
    space,
    blocks,
    activeBookingsCount: bookings.filter(b => b.status === 'confirmed' || b.status === 'active').length,
  };
}

/**
 * Updates full listing configuration (pricing, amenities, rules, access instructions)
 */
export async function updateHostSpaceFullAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const spaceId = formData.get('space_id') as string;
  if (!spaceId) {
    return { error: 'Missing parking space identifier.' };
  }

  const store = getLocalStore();
  const space = (await repository.getSpaceById(spaceId)) || store.getSpaceById(spaceId);
  if (!space || (space.provider_id !== session.user.id && session.role !== 'admin')) {
    return { error: 'Parking space not found or unauthorized.' };
  }

  // Optional Location Update validation & persistence
  const cityId = (formData.get('city_id') as string)?.trim() || undefined;
  const stateId = (formData.get('state_id') as string)?.trim() || undefined;
  const countryId = (formData.get('country_id') as string)?.trim() || undefined;
  const localityId = (formData.get('locality_id') as string)?.trim() || undefined;
  const cityInput = (formData.get('city') as string)?.trim() || undefined;
  const areaInput = (formData.get('area') as string)?.trim() || undefined;
  const addressLine1Input = (formData.get('address_line1') as string)?.trim() || undefined;
  const postalCodeInput = (formData.get('postal_code') as string)?.trim() || undefined;
  const latStr = formData.get('latitude') as string | null;
  const lngStr = formData.get('longitude') as string | null;

  if (cityId || cityInput || areaInput || addressLine1Input || postalCodeInput) {
    const locCheck = await locationRepo.validateOwnerLocationHierarchy({
      countryId,
      stateId,
      cityId,
      cityName: cityInput || space.property?.city,
      localityId,
    });
    if (!locCheck.valid) {
      return { error: locCheck.error || 'Selected city/state/locality relationship is invalid or inactive.' };
    }

    const latNum = latStr ? Number(latStr) : space.property?.latitude;
    const lngNum = lngStr ? Number(lngStr) : space.property?.longitude;

    await repository.updatePropertyLocation(space.property_id, {
      country_id: locCheck.countryId,
      state_id: locCheck.stateId,
      city_id: locCheck.city.id,
      locality_id: locCheck.locality?.id || null,
      city: locCheck.city.name,
      area: locCheck.locality?.name || areaInput || space.property?.area,
      address_line1: addressLine1Input || space.property?.address_line1,
      postal_code: postalCodeInput || space.property?.postal_code,
      latitude: latNum && !isNaN(latNum) ? latNum : space.property?.latitude,
      longitude: lngNum && !isNaN(lngNum) ? lngNum : space.property?.longitude,
      landmark: (formData.get('landmark') as string)?.trim() || space.landmark,
      google_maps_link: (formData.get('google_maps_link') as string)?.trim() || space.google_maps_link,
    });
  }

  const title = (formData.get('title') as string)?.trim();
  const description = (formData.get('description') as string)?.trim();
  const hourly_rate = Number(formData.get('hourly_rate'));
  const daily_rate = formData.get('daily_rate') ? Number(formData.get('daily_rate')) : null;
  const monthly_rate = formData.get('monthly_rate') ? Number(formData.get('monthly_rate')) : null;
  const access_instructions = (formData.get('access_instructions') as string)?.trim() || null;
  const height_limit_meters = formData.get('height_limit_meters') ? Number(formData.get('height_limit_meters')) : null;
  const has_ev_charging = formData.get('has_ev_charging') === 'true';
  const parking_type = (formData.get('parking_type') as any) || space.parking_type;

  const vehicleTypes = formData.getAll('vehicle_types') as any[];
  const securityFeatures = formData.getAll('security_features') as string[];

  if (isNaN(hourly_rate) || hourly_rate <= 0) {
    return { error: 'Hourly rate must be greater than ₹0.' };
  }

  const landmark = (formData.get('landmark') as string)?.trim() || space.landmark;
  const rawGoogleMapsLink = (formData.get('google_maps_link') as string)?.trim();
  const google_maps_link = rawGoogleMapsLink !== undefined ? (rawGoogleMapsLink || null) : space.google_maps_link;

  let photos = space.photos;
  const photosJson = formData.get('photos_json') as string | null;
  if (photosJson) {
    try {
      const parsed = JSON.parse(photosJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        photos = parsed.map((item: any, idx: number) => ({
          id: item.id || `p-${Math.random().toString(36).substring(2, 9)}`,
          space_id: spaceId,
          storage_path: typeof item === 'string' ? item : item.storage_path || item.url || '',
          is_primary: idx === 0 || Boolean(item.is_primary),
          display_order: idx,
          created_at: new Date().toISOString(),
        })).filter(p => Boolean(p.storage_path));
      }
    } catch {}
  }

  const updatedPayload = {
    title: title || space.title,
    description: description !== undefined ? description : space.description,
    landmark,
    google_maps_link,
    photos,
    hourly_rate,
    daily_rate,
    monthly_rate,
    access_instructions,
    height_limit_meters,
    has_ev_charging,
    parking_type,
    vehicle_types: vehicleTypes.length > 0 ? vehicleTypes : space.vehicle_types,
    security_features: securityFeatures.length > 0 ? securityFeatures : space.security_features,
  };

  const updated = store.updateSpace(spaceId, updatedPayload);
  await repository.updateParkingSpace(spaceId, updatedPayload);

  store.recordAuditLog({
    operator_email: session.profile?.email || 'host',
    action: 'SPACE_CONFIG_UPDATED',
    category: 'space',
    target_id: spaceId,
    target_name: updated?.title || space.title,
    details: `Owner updated space specs and pricing: ₹${hourly_rate}/hr.`,
  });

  revalidatePath('/host/spaces');
  revalidatePath(`/host/spaces/${spaceId}`);
  revalidatePath('/search');
  revalidatePath(`/parking/${spaceId}`);

  return { success: true, space: updated };
}

/**
 * Retrieves reviews for parking owner's spaces
 */
export async function getHostReviewsAction() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  const reviews = store.getReviewsByProvider(session.user.id);
  const totalReviews = reviews.length;
  const averageRating = totalReviews > 0
    ? Math.round((reviews.reduce((sum, r) => sum + r.rating, 0) / totalReviews) * 10) / 10
    : 0;

  return {
    success: true,
    reviews,
    totalReviews,
    averageRating,
  };
}

/**
 * Parking Owner replies to a customer review
 */
export async function replyToHostReviewAction(params: {
  reviewId: string;
  responseText: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { reviewId, responseText } = params;
  if (!responseText || responseText.trim().length < 3) {
    return { error: 'Please enter a response of at least 3 characters.' };
  }

  const store = getLocalStore();
  let review = store.getAllReviews().find(r => r.id === reviewId);
  if (!review) {
    const providerReviews = await repository.getReviewsByProvider(session.user.id);
    review = providerReviews.find(r => r.id === reviewId);
    if (review) {
      store.addReview(review);
    }
  }

  const result = store.addReviewResponse(reviewId, session.user.id, responseText.trim());

  if (!result.success) {
    return { error: result.error || 'Failed to submit review response.' };
  }

  revalidatePath('/host/reviews');
  revalidatePath('/host');
  if (review?.space_id) {
    revalidatePath(`/parking/${review.space_id}`);
    revalidatePath(`/host/spaces/${review.space_id}`);
  }

  return { success: true };
}

/**
 * Parking Owner reports an abusive or fraudulent review
 */
export async function reportHostReviewAction(params: {
  reviewId: string;
  reason: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { reviewId, reason } = params;
  if (!reason || reason.trim().length < 5) {
    return { error: 'Please explain why this review violates marketplace policies (min 5 characters).' };
  }

  const store = getLocalStore();
  let review = store.getAllReviews().find(r => r.id === reviewId);
  if (!review) {
    const providerReviews = await repository.getReviewsByProvider(session.user.id);
    review = providerReviews.find(r => r.id === reviewId);
    if (review) {
      store.addReview(review);
    }
  }

  const result = store.reportReview(reviewId, reason.trim());

  if (!result.success) {
    return { error: result.error || 'Failed to report review.' };
  }

  revalidatePath('/host/reviews');

  return { success: true };
}

/**
 * Updates Host Profile & Settlement Settings
 */
export async function updateHostSettingsAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const business_name = (formData.get('business_name') as string)?.trim() || null;
  const bank_name = (formData.get('bank_name') as string)?.trim() || null;
  const bank_account_number = (formData.get('bank_account_number') as string)?.trim() || null;
  const bank_account_holder = (formData.get('bank_account_holder') as string)?.trim() || null;
  const bank_ifsc_code = (formData.get('bank_ifsc_code') as string)?.trim()?.toUpperCase() || null;
  const upi_id = (formData.get('upi_id') as string)?.trim() || null;
  const payout_preference = (formData.get('payout_preference') as 'bank_transfer' | 'upi') || 'bank_transfer';

  if (bank_account_number && !/^\d{9,18}$/.test(bank_account_number)) {
    return { error: 'Please enter a valid bank account number (9 to 18 digits).' };
  }

  if (bank_ifsc_code && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank_ifsc_code)) {
    return { error: 'Please enter a valid 11-digit IFSC code.' };
  }

  if (upi_id && !/^[\w.\-_]{2,256}@[a-zA-Z]{2,64}$/.test(upi_id)) {
    return { error: 'Please enter a valid UPI ID (e.g. name@okhdfcbank).' };
  }

  const store = getLocalStore();
  const provider = (await repository.getProviderProfile(session.user.id)) || store.getProviderProfile(session.user.id);

  if (provider) {
    await repository.upsertProviderProfile({
      ...provider,
      business_name: business_name !== null ? business_name : provider.business_name,
      bank_name: bank_name || provider.bank_name,
      bank_account_number: bank_account_number || provider.bank_account_number,
      bank_account_holder: bank_account_holder || provider.bank_account_holder,
      bank_ifsc_code: bank_ifsc_code || provider.bank_ifsc_code,
      upi_id: upi_id || provider.upi_id,
      payout_preference,
      updated_at: new Date().toISOString(),
    });
  }

  revalidatePath('/host');
  revalidatePath('/host/settings');
  revalidatePath('/host/earnings');
  revalidatePath('/admin/verifications');

  return { success: true };
}
