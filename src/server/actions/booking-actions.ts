'use server';

import crypto from 'crypto';
import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { locationRepo } from '@/lib/location/location-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { generateCustomerPublicId, generateOwnerPublicId } from '@/lib/privacy/customer-privacy';
import { Booking, CustomerVehicle, VehicleType } from '@/types/database';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { realtimeBus } from '@/lib/realtime/event-bus';
import {
  getRazorpayServerCredentials,
  verifyRazorpayPaymentSignature,
} from '@/lib/cancellation/razorpay-gateway';

export async function initiateBookingHoldAction(params: {
  spaceId: string;
  vehicleId?: string;
  vehiclePlate?: string;
  vehicleType?: VehicleType;
  startTime: string;
  endTime: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required. Please verify your mobile number to reserve.' };
  }

  const { spaceId, vehicleId, vehiclePlate, vehicleType, startTime, endTime } = params;

  if (!spaceId || (!vehicleId && !vehiclePlate) || !startTime || !endTime) {
    return { error: 'Missing required reservation parameters.' };
  }

  const space = await repository.getSpaceById(spaceId);
  if (!space || space.status !== 'approved' || !space.is_active) {
    return { error: 'This parking space is currently not available for reservation.' };
  }

  // Enforce active city check so bookings cannot be created in deactivated cities
  if (space.property?.city || space.property?.city_id) {
    const activeCities = await locationRepo.getCities({ activeOnly: true });
    if (activeCities.length > 0) {
      const cityActive = activeCities.some(
        (c) =>
          (space.property?.city_id && c.id === space.property.city_id) ||
          (space.property?.city && c.name.toLowerCase() === space.property.city.trim().toLowerCase())
      );
      if (!cityActive) {
        return { error: `Parking reservations in ${space.property?.city || 'this city'} are currently paused.` };
      }
    }
  }

  // Validate reservation duration
  const startMs = new Date(startTime).getTime();
  const endMs = new Date(endTime).getTime();
  if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
    return { error: 'Departure time must be strictly after arrival time.' };
  }

  const durationHours = Math.max(1, Math.ceil((endMs - startMs) / (1000 * 60 * 60)));
  if (space.min_duration_hours && durationHours < space.min_duration_hours) {
    return { error: `Minimum parking duration is ${space.min_duration_hours} hour(s).` };
  }

  // Resolve customer vehicle in smart memory
  const store = getLocalStore();
  let resolvedVehicle: CustomerVehicle | undefined;
  if (vehicleId) {
    resolvedVehicle = store.getVehicleById(vehicleId);
  }
  if (!resolvedVehicle && vehiclePlate) {
    const cleanPlate = vehiclePlate.trim().toUpperCase();
    resolvedVehicle = store.findVehicleByPlate(session.user.id, cleanPlate);

    if (!resolvedVehicle) {
      // Create and save vehicle into customer memory
      const customerVehicles = await repository.getVehiclesByCustomer(session.user.id);
      resolvedVehicle = {
        id: crypto.randomUUID(),
        customer_id: session.user.id,
        vehicle_type: vehicleType || 'car_sedan',
        registration_number: cleanPlate,
        is_default: customerVehicles.length === 0,
        created_at: new Date().toISOString(),
      };
      await repository.createVehicle(resolvedVehicle);
    }
  }

  if (!resolvedVehicle) {
    return { error: 'Please select or enter a valid vehicle for parking access.' };
  }

  // Central availability evaluation (listing open/closed, weekly rules, blocks, bookings, active holds, vehicle compatibility)
  const evaluation = await availabilityRepo.evaluateSpace(spaceId, startTime, endTime, {
    excludingCustomerId: session.user.id,
    vehicleType: resolvedVehicle.vehicle_type,
  });
  if (!evaluation.available) {
    return {
      error: evaluation.customerMessage || 'This time slot is unavailable for reservation.',
      reasonCode: evaluation.reasonCode,
    };
  }

  // Concurrency-locked & atomic 10-minute temporary inventory reservation
  const hold = await repository.createHold(spaceId, session.user.id, startTime, endTime, 10);
  if (!hold) {
    return { error: 'This time slot is no longer available. Another driver has reserved or is booking it.' };
  }

  // Calculate server-side pricing independently using admin-configured global/host commission policy
  const pricing = await repository.calculatePricingWithPolicy(space, startTime, endTime);

  // Create temporary booking in hold_pending status
  const bookingId = crypto.randomUUID();
  const bookingRef =
    'PKB-' +
    new Date().toISOString().slice(0, 10).replace(/-/g, '') +
    '-' +
    Math.random().toString(36).substring(2, 6).toUpperCase();

  const [providerProfile, customerProfile] = await Promise.all([
    repository.getProviderProfile(space.provider_id),
    repository.getProfileById(session.user.id),
  ]);

  if (
    providerProfile?.verification_status === 'suspended' ||
    providerProfile?.booking_restriction_status === 'suspended' ||
    providerProfile?.booking_restriction_status === 'restricted'
  ) {
    await repository.releaseHold(spaceId, session.user.id);
    return {
      error: 'This parking space is temporarily restricted from accepting new reservations.',
    };
  }

  const ownerPublicId =
    space.owner_public_id ||
    providerProfile?.owner_public_id ||
    generateOwnerPublicId();

  const customerPublicId =
    session.profile?.customer_public_id ||
    customerProfile?.customer_public_id ||
    generateCustomerPublicId();

  const spacePublicId = space.space_public_id || space.id;

  const booking: Booking = {
    id: bookingId,
    booking_reference: bookingRef,
    booking_customer_reference: 'PBN-REF-' + Math.random().toString(36).substring(2, 10).toUpperCase(),
    customer_display_name: session.profile?.full_name ? session.profile.full_name.split(' ')[0] + ' ' + (session.profile.full_name.split(' ')[1]?.[0] || '') + '.' : 'Verified Guest',
    customer_public_id: customerPublicId,
    owner_public_id: ownerPublicId,
    space_public_id: spacePublicId,
    space_id: spaceId,
    customer_id: session.user.id,
    provider_id: space.provider_id,
    vehicle_id: resolvedVehicle.id,
    start_time: startTime,
    end_time: endTime,
    scheduled_start_at: startTime,
    scheduled_end_at: endTime,
    status: 'hold_pending',
    booking_state: 'pending_payment',
    payment_status: 'pending',
    cancellation_status: null,
    refund_status: 'not_applicable',
    captured_amount: 0,
    refunded_amount: 0,
    checkout_status: 'PENDING',
    occupancy_status: 'reserved',
    customer_response_status: 'none',
    total_hours: pricing.totalHours,
    base_amount: pricing.baseAmount,
    platform_fee: pricing.platformFee,
    tax_amount: pricing.taxAmount,
    total_amount: pricing.totalAmount,
    provider_payout_amount: pricing.providerPayoutAmount,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  await repository.createBooking(booking);

  await repository.recordAuditLog({
    operator_email: session.user.email || 'customer',
    action: 'BOOKING_HOLD_CREATED',
    category: 'booking',
    target_id: bookingId,
    target_name: bookingRef,
    details: `10-minute hold created for space ${space.title}. Amount: ₹${pricing.totalAmount}`,
  });

  return {
    success: true,
    bookingId,
    bookingRef,
    pricing,
    expiresAt: hold.expires_at,
    vehicle: resolvedVehicle,
  };
}

export async function confirmBookingPaymentAction(params: {
  bookingId: string;
  paymentId: string;
  orderId?: string;
  signature?: string;
  method?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }

  if (!params.paymentId || !params.paymentId.trim()) {
    return { error: 'Missing verified payment reference.' };
  }

  const booking = await repository.getBookingById(params.bookingId);
  if (!booking) {
    return { error: 'Booking record not found.' };
  }

  if (booking.customer_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Access forbidden.' };
  }

  // Server-side mandatory cancellation policy acceptance check
  const policyAcceptance = await cancellationRepo.getPolicyAcceptanceForBooking(
    booking.id,
    booking.customer_id
  );
  if (!policyAcceptance || !policyAcceptance.accepted) {
    return {
      error:
        'Cancellation policy acceptance is required on the server before payment confirmation. Please confirm the pre-booking warning and policy checkbox.',
      code: 'POLICY_ACCEPTANCE_REQUIRED',
    };
  }

  // Verify Razorpay signature when gateway secret is configured (or when signature is provided)
  const creds = getRazorpayServerCredentials();
  if (creds.keySecret) {
    if (!params.orderId || !params.signature) {
      return { error: 'Missing Razorpay order ID or payment signature.' };
    }
    const sigCheck = verifyRazorpayPaymentSignature({
      orderId: params.orderId,
      paymentId: params.paymentId,
      signature: params.signature,
      secretOverride: creds.keySecret,
    });
    if (!sigCheck.valid) {
      await repository.updateBookingStatus(booking.id, 'payment_failed', sigCheck.reason || 'Invalid payment signature');
      return { error: sigCheck.reason || 'Invalid payment signature. Payment verification failed.' };
    }
  } else if (params.signature && params.orderId && process.env.RAZORPAY_KEY_SECRET) {
    const sigCheck = verifyRazorpayPaymentSignature({
      orderId: params.orderId,
      paymentId: params.paymentId,
      signature: params.signature,
    });
    if (!sigCheck.valid) {
      return { error: 'Invalid payment signature. Payment verification failed.' };
    }
  }

  // Record payment transaction & check for duplicate capture
  const txRes = await cancellationRepo.recordCapturedPaymentTransaction({
    bookingId: booking.id,
    razorpayOrderId: params.orderId || `order_${booking.id.slice(0, 8)}`,
    razorpayPaymentId: params.paymentId,
    razorpaySignature: params.signature || 'verified_server_session',
    amount: booking.total_amount,
    method: params.method || 'razorpay',
  });

  // Duplicate payment protection: if booking already confirmed with another payment ID, queue duplicate refund safely
  if (booking.status === 'confirmed' && txRes.isDuplicatePaymentForBooking) {
    await repository.recordAuditLog({
      operator_email: session.user.email || 'system',
      action: 'DUPLICATE_PAYMENT_DETECTED',
      category: 'financial',
      target_id: booking.id,
      target_name: booking.booking_reference,
      details: `Duplicate payment ${params.paymentId} detected for already confirmed booking ${booking.booking_reference}. Queued duplicate refund reconciliation.`,
    });
    await cancellationRepo.initiateProviderRefund({
      booking,
      amountInr: txRes.transaction.amount,
      refundType: 'duplicate_payment',
      reason: `Duplicate payment capture detected (${params.paymentId})`,
      adminId: booking.customer_id,
      adminEmail: 'system-duplicate-guard@parkbnb.in',
      idempotencyKey: `dup_pay:${booking.id}:${params.paymentId}`,
      paymentTransaction: txRes.transaction,
    });
    return {
      success: true,
      duplicatePaymentHandled: true,
      booking,
    };
  }

  // Idempotency: If already confirmed with same payment, return safely
  if (booking.status === 'confirmed') {
    return { success: true, booking };
  }

  // Re-validate availability right before confirmation (prevents confirming after listing closure, blocks, or expired hold race)
  const recheck = await availabilityRepo.evaluateSpace(booking.space_id, booking.start_time, booking.end_time, {
    excludingCustomerId: booking.customer_id,
    enforceLeadTime: false,
  });
  if (!recheck.available) {
    await repository.updateBookingStatus(booking.id, 'payment_failed', 'Slot became unavailable before confirmation');
    await repository.releaseHold(booking.space_id, booking.customer_id);
    return {
      error: recheck.customerMessage || 'This parking space is no longer available for confirmation. No reservation was finalized.',
      reasonCode: recheck.reasonCode,
    };
  }

  // Update status atomically to confirmed (enforces DB GiST exclusion constraint)
  try {
    await overstayRepo.updateBookingOverstayState(
      booking.id,
      {
        status: 'confirmed',
        booking_state: 'confirmed',
        payment_status: 'captured',
        refund_status: 'not_applicable',
        captured_amount: booking.total_amount,
        accepted_policy_id: policyAcceptance.policy_id,
        accepted_policy_version: policyAcceptance.policy_version,
        policy_accepted_at: policyAcceptance.accepted_at,
        checkout_status: 'CONFIRMED',
        occupancy_status: 'reserved',
        scheduled_start_at: booking.scheduled_start_at || booking.start_time,
        scheduled_end_at: booking.scheduled_end_at || booking.end_time,
      },
      {
        previousBooking: booking,
        actorId: session.user.id,
        actorRole: 'customer',
        reason: `Booking confirmed via payment ${params.paymentId} (Policy ${policyAcceptance.policy_version})`,
      }
    );
  } catch (err: any) {
    if (err?.message === 'BOOKING_CONFLICT_DETECTED') {
      await repository.updateBookingStatus(booking.id, 'payment_failed', 'Database booking overlap detected');
      await repository.releaseHold(booking.space_id, booking.customer_id);
      return {
        error: 'This time slot was just confirmed by another driver. Your reservation could not be completed.',
        reasonCode: 'BOOKING_CONFLICT',
      };
    }
    throw err;
  }

  // Record double-entry financial ledger entries (idempotent)
  await repository.recordLedgerEntry({
    booking_id: booking.id,
    entry_type: 'CUSTOMER_PAYMENT',
    debit_account: 'GATEWAY_ESCROW',
    credit_account: 'PLATFORM_UNEARNED',
    amount: booking.total_amount,
    currency: 'INR',
    description: `Customer payment for booking ${booking.booking_reference}`,
    reference_id: params.paymentId,
  });

  await repository.recordLedgerEntry({
    booking_id: booking.id,
    entry_type: 'PLATFORM_COMMISSION',
    debit_account: 'PLATFORM_UNEARNED',
    credit_account: 'PLATFORM_REVENUE',
    amount: Math.round((booking.platform_fee + booking.tax_amount) * 100) / 100,
    currency: 'INR',
    description: `Platform fee + GST for booking ${booking.booking_reference}`,
    reference_id: booking.id,
  });

  await repository.recordLedgerEntry({
    booking_id: booking.id,
    entry_type: 'PROVIDER_PAYABLE',
    debit_account: 'PLATFORM_UNEARNED',
    credit_account: `PROVIDER_ESCROW:${booking.provider_id}`,
    amount: booking.provider_payout_amount,
    currency: 'INR',
    description: `Net payable to provider for booking ${booking.booking_reference}`,
    reference_id: booking.id,
  });

  // Release temporary hold
  await repository.releaseHold(booking.space_id, booking.customer_id);

  await repository.recordAuditLog({
    operator_email: session.user.email || 'customer',
    action: 'BOOKING_PAYMENT_CONFIRMED',
    category: 'booking',
    target_id: booking.id,
    target_name: booking.booking_reference,
    details: `Booking confirmed with payment ID: ${params.paymentId}. Net payable: ₹${booking.provider_payout_amount}`,
  });

  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${booking.id}`);
  revalidatePath('/account/notifications');
  revalidatePath('/host/bookings');
  revalidatePath('/host/notifications');
  revalidatePath('/admin/bookings');

  const confirmedBooking = (await repository.getBookingById(booking.id)) || {
    ...booking,
    status: 'confirmed' as const,
    checkout_status: 'CONFIRMED' as const,
  };

  // Notify customer & owner (In-App Realtime + Firebase FCM Push) and schedule checkout lifecycle jobs
  const policy = await overstayRepo.getOwnerOverstayPolicy(confirmedBooking.provider_id);
  await notificationService.scheduleCheckoutJobsForBooking(
    confirmedBooking,
    policy.overstay_grace_minutes
  );

  await notificationService.sendNotification({
    userId: confirmedBooking.customer_id,
    recipientRole: 'customer',
    eventType: 'BOOKING_CONFIRMED',
    title: 'Booking Confirmed & Gate Pass Ready',
    message: `Your parking reservation ${confirmedBooking.booking_reference} is confirmed. Open your digital pass for bay access instructions.`,
    bookingId: confirmedBooking.id,
    link: `/account/bookings/${confirmedBooking.id}`,
    idempotencyKey: `cust_booking_confirmed:${confirmedBooking.id}`,
  });

  await notificationService.sendNotification({
    userId: confirmedBooking.provider_id,
    recipientRole: 'provider',
    eventType: 'NEW_BOOKING',
    title: `New Confirmed Booking (${confirmedBooking.booking_reference})`,
    message: `A new verified booking (${confirmedBooking.booking_customer_reference || confirmedBooking.booking_reference}) has been confirmed for your parking slot.`,
    bookingId: confirmedBooking.id,
    link: '/host/bookings',
    idempotencyKey: `owner_new_booking:${confirmedBooking.id}`,
  });

  repository.invalidateAdminMetricsCache();
  realtimeBus.emit({
    domain: 'booking',
    action: 'confirmed',
    entityId: confirmedBooking.id,
    bookingId: confirmedBooking.id,
    spaceId: confirmedBooking.space_id,
    customerId: confirmedBooking.customer_id,
    providerId: confirmedBooking.provider_id,
    isPublic: true,
  });

  return { success: true, booking: confirmedBooking };
}

export async function cancelBookingAction(bookingId: string, reason: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }

  const booking = await repository.getBookingById(bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  const isStaffAdmin = ['admin', 'super_admin', 'operations_manager', 'finance_manager'].includes(session.role);
  if (booking.customer_id !== session.user.id && booking.provider_id !== session.user.id && !isStaffAdmin) {
    return { error: 'Permission denied.' };
  }

  // Customers and Owners cannot directly cancel confirmed bookings or auto-issue refunds.
  // They must go through the Cancellation Request & Admin Review workflow.
  if (!isStaffAdmin) {
    const isOwner = booking.provider_id === session.user.id;
    const reqRes = await cancellationRepo.submitCancellationRequest({
      bookingId: booking.id,
      actorUserId: session.user.id,
      requesterRole: isOwner ? 'provider' : 'customer',
      requestType: isOwner ? 'owner_unavailable' : 'customer_request',
      reason: reason || (isOwner ? 'Owner reported parking unavailable' : 'Customer requested exceptional cancellation'),
    });

    if (!reqRes.success) {
      return { error: reqRes.error || 'Could not submit cancellation request.' };
    }

    revalidatePath('/account/bookings');
    revalidatePath(`/account/bookings/${booking.id}`);
    revalidatePath('/host/bookings');
    revalidatePath('/admin/cancellations');

    realtimeBus.emit({
      domain: 'cancellation',
      action: 'submitted',
      entityId: reqRes.request?.id,
      bookingId: booking.id,
      customerId: booking.customer_id,
      providerId: booking.provider_id,
    });

    return {
      success: true,
      requestSubmitted: true,
      request: reqRes.request,
      message:
        'Confirmed bookings cannot be self-cancelled. Your cancellation request has been submitted for admin review.',
    };
  }

  // Authorized Admin execution path
  const adminRes = await cancellationRepo.approveCancellationAndRefund({
    bookingId: booking.id,
    adminId: session.user.id,
    adminEmail: session.profile?.email || 'admin@parkbnb.in',
    decisionReason: reason || 'Administrative cancellation approved',
    refundMode: 'full',
  });

  if (!adminRes.success) {
    return { error: adminRes.error || 'Failed to cancel booking.' };
  }

  revalidatePath('/account/bookings');
  revalidatePath('/host/bookings');
  revalidatePath('/admin/bookings');
  revalidatePath('/admin/cancellations');

  repository.invalidateAdminMetricsCache();
  realtimeBus.emit({
    domain: 'booking',
    action: 'admin_cancelled',
    entityId: booking.id,
    bookingId: booking.id,
    spaceId: booking.space_id,
    customerId: booking.customer_id,
    providerId: booking.provider_id,
    isPublic: true,
  });

  return { success: true, request: adminRes.request, refund: adminRes.refund };
}

export async function extendBookingAction(params: {
  bookingId: string;
  additionalHours: number;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in to extend your booking.' };
  }

  const additionalMinutes = Math.round((params.additionalHours || 0) * 60);
  const eligibility = await overstayRepo.evaluateExtensionEligibility({
    bookingId: params.bookingId,
    customerId: session.user.id,
    additionalMinutes,
  });

  if (!eligibility.eligible) {
    return { error: eligibility.reason || 'Requested extension is unavailable.' };
  }

  return {
    error: 'Direct unpaid extension is disabled. Please confirm payment to extend your reservation.',
    requiresPayment: true,
    pricing: eligibility.pricing,
    requestedEndTime: eligibility.requestedEndTime,
  };
}

export async function customerCheckInAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in to check in to your reserved parking spot.' };
  }

  const store = getLocalStore();
  const prevBooking = (await repository.getBookingById(bookingId)) || store.getBookingById(bookingId);
  if (!prevBooking) {
    return { error: 'Booking reservation not found.' };
  }
  if (prevBooking.customer_id !== session.user.id) {
    return { error: 'Unauthorized to check in this reservation.' };
  }

  // Idempotency guard: if host or customer already checked in, keep state synchronized seamlessly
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

  if (prevBooking.status !== 'confirmed') {
    return { error: `Only confirmed reservations can be checked in (current status: ${prevBooking.status}).` };
  }

  const snapshot = { ...prevBooking };
  store.createBooking(prevBooking, false);
  const result = store.customerCheckInBooking(prevBooking.id, session.user.id);

  if (!result.success) {
    return { error: result.error || 'Failed to check in.' };
  }

  const nowIso = new Date().toISOString();
  await overstayRepo.updateBookingOverstayState(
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
      actorRole: 'customer',
      reason: 'Customer checked in to parking space',
    }
  );

  await notificationService.sendNotification({
    userId: prevBooking.provider_id,
    recipientRole: 'provider',
    eventType: 'GATE_CHECK_IN',
    title: `Driver Checked In (${prevBooking.booking_customer_reference || prevBooking.booking_reference})`,
    message: `The driver has arrived and checked in to Slot ${prevBooking.space?.identifier || 'Assigned'}. Gate occupancy is now active.`,
    bookingId: prevBooking.id,
    link: '/host/bookings',
    idempotencyKey: `gate_checkin_owner:${prevBooking.id}`,
  });

  await repository.recordAuditLog({
    operator_email: session.user.email || 'customer',
    action: 'GATE_CHECK_IN',
    category: 'booking',
    target_id: prevBooking.id,
    details: 'Customer verified gate arrival and checked in.',
  });

  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${prevBooking.id}`);
  revalidatePath('/host/bookings');
  revalidatePath('/host');
  revalidatePath('/admin/bookings');
  revalidatePath('/search');

  return { success: true, booking: (await repository.getBookingById(prevBooking.id)) || result.booking };
}

export async function customerCheckOutAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in to declare departure.' };
  }

  const res = await overstayRepo.submitCustomerCheckoutResponse({
    bookingId,
    customerId: session.user.id,
    response: 'left',
  });

  if (!res.success) {
    return { error: res.error || 'Failed to submit departure declaration.' };
  }

  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${bookingId}`);
  revalidatePath('/host/bookings');
  revalidatePath('/admin/bookings');
  revalidatePath('/search');

  return {
    success: true,
    booking: res.booking,
    overstayMinutes: res.booking?.overstay_minutes || 0,
    overstayAmount: res.booking?.overstay_amount || 0,
  };
}

export async function releaseBookingHoldOnFailureAction(params: {
  bookingId: string;
  reason?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }

  const booking = await repository.getBookingById(params.bookingId);
  if (!booking) return { success: true };

  if (booking.customer_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Access forbidden.' };
  }

  if (booking.status === 'hold_pending') {
    await repository.updateBookingStatus(
      booking.id,
      'payment_failed',
      params.reason || 'Payment cancelled or failed before confirmation'
    );
    await repository.releaseHold(booking.space_id, booking.customer_id);
    revalidatePath(`/parking/${booking.space_id}`);
  }

  return { success: true };
}

export async function checkSpaceAvailabilityAction(params: {
  spaceId: string;
  startTime: string;
  endTime: string;
  customerId?: string;
  vehicleType?: VehicleType;
}) {
  const { spaceId, startTime, endTime, customerId, vehicleType } = params;
  if (!spaceId || !startTime || !endTime) {
    return { available: false, error: 'Missing parameters for availability check.' };
  }

  const startMs = new Date(startTime).getTime();
  const endMs = new Date(endTime).getTime();
  if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
    return { available: false, error: 'Departure time must be strictly after arrival time.' };
  }

  const evaluation = await availabilityRepo.evaluateSpace(spaceId, startTime, endTime, {
    excludingCustomerId: customerId,
    vehicleType,
  });
  const intervals = await availabilityRepo.getPublicBusyIntervals(spaceId, startTime.slice(0, 10));

  return {
    available: evaluation.available,
    reasonCode: evaluation.reasonCode,
    intervals,
    error: evaluation.available ? undefined : evaluation.customerMessage,
  };
}

export async function checkBatchAvailabilityAction(params: {
  spaceIds: string[];
  startTime: string;
  endTime: string;
  vehicleType?: VehicleType;
}) {
  const { spaceIds, startTime, endTime, vehicleType } = params;
  if (!spaceIds || spaceIds.length === 0 || !startTime || !endTime) {
    return { availabilityMap: {}, detailsMap: {} };
  }

  const startMs = new Date(startTime).getTime();
  const endMs = new Date(endTime).getTime();
  if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
    return { availabilityMap: {}, detailsMap: {} };
  }

  const detailsMap = await availabilityRepo.evaluateBatchSpaces(spaceIds, startTime, endTime, vehicleType);
  const availabilityMap: Record<string, boolean> = {};
  for (const id of spaceIds) {
    availabilityMap[id] = Boolean(detailsMap[id]?.available);
  }

  return { availabilityMap, detailsMap };
}

export async function getSpaceBookedIntervalsAction(params: {
  spaceId: string;
  date?: string;
}) {
  const { spaceId, date } = params;
  if (!spaceId) return { intervals: [] };
  const intervals = await availabilityRepo.getPublicBusyIntervals(spaceId, date);
  return { intervals };
}
