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
import {
  getRazorpayServerCredentials,
  verifyRazorpayPaymentSignature,
} from '@/lib/cancellation/razorpay-gateway';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { DEFAULT_PARKING_TIMEZONE, getLocalPartsInTimezone } from '@/lib/availability/timezone';
import { sendBookingReceiptAndPassEmail } from '@/lib/email/booking-email';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import {
  evaluateCheckInWindow,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';
import {
  dispatchPreArrivalEmailForBooking,
  ensureBookingLifecycleScheduler,
} from '@/lib/booking/pre-arrival-reminder';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import {
  calculateMarketplaceSplitPaise,
  commissionService,
  inrToPaise,
  paiseToInr,
} from '@/lib/payments/commission-engine';
import {
  marketplacePaymentService,
  withFinancialLock,
} from '@/lib/payments/marketplace-payment-service';
import { checkFinancialRateLimit } from '@/lib/payments/rate-limit';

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
    return { error: 'Authentication required. Please sign in with your email (or mobile) to reserve.' };
  }
  if (session.role !== 'customer') {
    return {
      error:
        session.role === 'provider'
          ? 'Parking Owner (Host) accounts cannot book parking spaces. Please sign in with a Driver / Customer account.'
          : 'Staff / Admin accounts cannot book parking from the Driver booking panel. Please sign in with a Driver / Customer account.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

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

  // Expire any stale unpaid hold_pending bookings by this customer on this space before creating the new hold
  const priorCustomerBookings = await repository.getBookingsByCustomer(session.user.id);
  for (const prev of priorCustomerBookings) {
    if (prev.space_id === spaceId && prev.status === 'hold_pending') {
      await repository.updateBookingStatus(
        prev.id,
        'expired',
        'Superseded by new checkout hold attempt'
      );
    }
  }

  // Concurrency-locked & atomic 10-minute temporary inventory reservation
  const hold = await repository.createHold(spaceId, session.user.id, startTime, endTime, 10, {
    vehicleId: resolvedVehicle.id,
    bookingType: 'scheduled',
    source: 'scheduled',
  });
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
    gross_amount_paise: pricing.grossAmountPaise,
    commission_percentage: pricing.commissionPercentage,
    platform_commission_paise: pricing.platformCommissionPaise,
    owner_share_paise: pricing.ownerSharePaise,
    commission_source: pricing.commissionSource,
    booking_type: 'scheduled',
    source: 'scheduled',
    hold_id: hold.id,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  try {
    await repository.createBooking(booking);
  } catch (err) {
    await repository.releaseHold(spaceId, session.user.id);
    return {
      error:
        err instanceof Error
          ? err.message
          : 'Unable to lock booking reservation in database. Please try again.',
    };
  }

  // Link booking_id onto the hold so expiry & release keep hold + booking in sync
  store.updateHoldRecord(hold.id, { booking_id: bookingId });
  if (getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test') {
    const svc = getSupabaseServiceRoleClient();
    if (svc) {
      try {
        await svc.from('booking_holds').update({ booking_id: bookingId }).eq('id', hold.id);
      } catch {
        // Non-blocking if pre-migration
      }
    }
  }

  realtimeBus.emit({
    domain: 'booking',
    action: 'booking_hold_created',
    spaceId,
    bookingId,
    customerId: session.user.id,
    isPublic: true,
  });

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
    pricing: {
      totalHours: pricing.totalHours,
      baseAmount: pricing.baseAmount,
      platformFee: 0,
      taxAmount: 0,
      totalAmount: pricing.totalAmount,
      customerConvenienceFee: 0,
    },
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
  if (session.role === 'provider' || (session.role !== 'customer' && !['admin', 'super_admin'].includes(session.role))) {
    return {
      error: 'Only Driver / Customer accounts can confirm booking payments.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const rl = checkFinancialRateLimit(`confirm_pay:${session.user.id}:${params.bookingId}`, 12, 60_000);
  if (!rl.allowed) {
    return { error: `Too many payment confirmation attempts. Try again in ${rl.retryAfterSeconds}s.` };
  }

  if (!params.paymentId || !params.paymentId.trim()) {
    return { error: 'Missing verified payment reference.' };
  }

  const userId = session.user.id;
  const userEmail = session.user.email || 'customer';

  return withFinancialLock(`confirm:${params.bookingId}`, async () => {
    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { error: 'Booking record not found.' };
    }

    if (booking.customer_id !== userId && !['admin', 'super_admin'].includes(session.role)) {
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

    const creds = getRazorpayServerCredentials();
    if (!creds.isConfigured && process.env.NODE_ENV !== 'test') {
      return { error: 'Payment gateway credentials are not configured on the server.' };
    }

    // Verify order ownership & prevent booking ID substitution
    if (params.orderId) {
      const orderRecord = await cancellationRepo.getPaymentOrderByRazorpayOrderId(params.orderId);
      if (orderRecord && orderRecord.booking_id !== booking.id) {
        return { error: 'Order ID does not belong to this booking.' };
      }
    }

    // Verify Razorpay signature when gateway secret is configured (or when signature is provided)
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

    const expectedGrossPaise = booking.gross_amount_paise || inrToPaise(booking.total_amount);

    // Verify payment ID, order ID, amount, currency, and captured status directly with Razorpay API
    const paymentVerification = await marketplacePaymentService.verifyRazorpayCapturedPayment({
      bookingId: booking.id,
      expectedOrderId: params.orderId,
      paymentId: params.paymentId,
      expectedAmountPaise: expectedGrossPaise,
    });
    if (!paymentVerification.valid) {
      await repository.updateBookingStatus(
        booking.id,
        'payment_failed',
        paymentVerification.reason || 'Gateway payment verification failed'
      );
      return { error: paymentVerification.reason || 'Payment verification failed on Razorpay gateway.' };
    }

    const resolvedOrderId = paymentVerification.verifiedOrderId || params.orderId || `order_${booking.id.slice(0, 8)}`;

    // Record payment transaction & check for duplicate capture
    const txRes = await cancellationRepo.recordCapturedPaymentTransaction({
      bookingId: booking.id,
      razorpayOrderId: resolvedOrderId,
      razorpayPaymentId: params.paymentId,
      razorpaySignature: params.signature || 'verified_server_session',
      amount: paiseToInr(expectedGrossPaise),
      method: paymentVerification.method || params.method || 'razorpay',
    });

    // Duplicate payment protection: if booking already confirmed with another payment ID, queue duplicate refund safely
    if (booking.status === 'confirmed' && txRes.isDuplicatePaymentForBooking) {
      await repository.recordAuditLog({
        operator_email: userEmail,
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

    // Idempotency: If already confirmed with same payment, return safely without mutating snapshot
    if (booking.status === 'confirmed') {
      return { success: true, booking };
    }

    const isQuickBook = booking.source === 'quick_book' || booking.booking_type === 'instant';

    // Authoritative hold validation (especially critical for 5-minute Quick Book holds)
    const holdCheck = await quickBookService.validateActiveHoldForBooking(booking);
    if (!holdCheck.valid) {
      await quickBookService.handleLatePaymentAfterHoldExpiry({
        booking,
        paymentId: params.paymentId,
        amountInr: paiseToInr(expectedGrossPaise),
        reason: holdCheck.reason || 'Hold expired before payment confirmation',
      });
      return {
        error:
          holdCheck.reason ||
          'Your reservation hold expired before payment confirmation. No booking was created and payment reconciliation has been logged.',
        code: 'HOLD_EXPIRED',
        refundQueued: true,
      };
    }

    // Re-validate availability right before confirmation
    const recheck = await availabilityRepo.evaluateSpace(booking.space_id, booking.start_time, booking.end_time, {
      excludingCustomerId: booking.customer_id,
      enforceLeadTime: false,
      isQuickBook,
    });
    if (!recheck.available) {
      await quickBookService.handleLatePaymentAfterHoldExpiry({
        booking,
        paymentId: params.paymentId,
        amountInr: paiseToInr(expectedGrossPaise),
        reason: recheck.customerMessage || 'Space became unavailable before payment confirmation',
      });
      await repository.releaseHold(booking.space_id, booking.customer_id);
      return {
        error: recheck.customerMessage || 'This parking space is no longer available for confirmation. No reservation was finalized.',
        reasonCode: recheck.reasonCode,
        refundQueued: true,
      };
    }

    // Freeze effective commission snapshot exclusively at payment confirmation
    const effectiveCommission = await commissionService.resolveEffectiveCommissionForOwner(booking.provider_id);
    const frozenSplit = calculateMarketplaceSplitPaise(expectedGrossPaise, effectiveCommission.commissionPercentage);
    const snapshotAt = new Date().toISOString();

    // Update status atomically to confirmed (enforces DB GiST exclusion constraint)
    try {
      await overstayRepo.updateBookingOverstayState(
        booking.id,
        {
          status: 'confirmed',
          booking_state: 'confirmed',
          payment_status: 'captured',
          refund_status: 'not_applicable',
          captured_amount: frozenSplit.grossAmountInr,
          base_amount: frozenSplit.grossAmountInr,
          platform_fee: frozenSplit.platformCommissionInr,
          tax_amount: 0,
          total_amount: frozenSplit.grossAmountInr,
          provider_payout_amount: frozenSplit.ownerShareInr,
          gross_amount_paise: frozenSplit.grossAmountPaise,
          commission_percentage: frozenSplit.commissionPercentage,
          platform_commission_paise: frozenSplit.platformCommissionPaise,
          owner_share_paise: frozenSplit.ownerSharePaise,
          commission_source: effectiveCommission.source,
          commission_snapshot_at: snapshotAt,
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
          actorId: userId,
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
      amount: frozenSplit.grossAmountInr,
      currency: 'INR',
      description: `Customer payment for booking ${booking.booking_reference}`,
      reference_id: params.paymentId,
    });

    await repository.recordLedgerEntry({
      booking_id: booking.id,
      entry_type: 'PLATFORM_COMMISSION',
      debit_account: 'PLATFORM_UNEARNED',
      credit_account: 'PLATFORM_REVENUE',
      amount: frozenSplit.platformCommissionInr,
      currency: 'INR',
      description: `ParkXora commission (${frozenSplit.commissionPercentage}%) for booking ${booking.booking_reference}`,
      reference_id: booking.id,
    });

    await repository.recordLedgerEntry({
      booking_id: booking.id,
      entry_type: 'PROVIDER_PAYABLE',
      debit_account: 'PLATFORM_UNEARNED',
      credit_account: `PROVIDER_ESCROW:${booking.provider_id}`,
      amount: frozenSplit.ownerShareInr,
      currency: 'INR',
      description: `Owner share (${(100 - frozenSplit.commissionPercentage).toFixed(2)}%) held for booking ${booking.booking_reference}`,
      reference_id: booking.id,
    });

    // Record payment_ledger + held Razorpay Route transfer (on_hold = true until completion)
    const updatedBookingForTransfer: Booking = {
      ...booking,
      status: 'confirmed',
      payment_status: 'captured',
      gross_amount_paise: frozenSplit.grossAmountPaise,
      commission_percentage: frozenSplit.commissionPercentage,
      platform_commission_paise: frozenSplit.platformCommissionPaise,
      owner_share_paise: frozenSplit.ownerSharePaise,
      platform_fee: frozenSplit.platformCommissionInr,
      provider_payout_amount: frozenSplit.ownerShareInr,
      total_amount: frozenSplit.grossAmountInr,
    };
    await marketplacePaymentService.recordMarketplacePaymentAndCreateTransfer({
      booking: updatedBookingForTransfer,
      razorpayOrderId: resolvedOrderId,
      razorpayPaymentId: params.paymentId,
      grossAmountPaise: frozenSplit.grossAmountPaise,
      commissionPercentage: frozenSplit.commissionPercentage,
      gatewayFeePaise: paymentVerification.gatewayFeePaise ?? null,
      gatewayTaxPaise: paymentVerification.gatewayTaxPaise ?? null,
      entryKind: 'payment',
    });

    // Convert or release temporary hold
    if (booking.hold_id) {
      await quickBookService.markHoldConverted(booking.hold_id, booking.id, params.paymentId);
    }
    await repository.releaseHold(booking.space_id, booking.customer_id);

    await repository.recordAuditLog({
      operator_email: userEmail,
      action: 'BOOKING_PAYMENT_CONFIRMED',
      category: 'booking',
      target_id: booking.id,
      target_name: booking.booking_reference,
      details: `Booking confirmed with payment ID: ${params.paymentId}. Gross: ₹${frozenSplit.grossAmountInr}, Commission (${frozenSplit.commissionPercentage}%): ₹${frozenSplit.platformCommissionInr}, Owner Share: ₹${frozenSplit.ownerShareInr}`,
    });

    revalidatePath('/account/bookings');
    revalidatePath(`/account/bookings/${booking.id}`);
    revalidatePath('/account/notifications');
    revalidatePath('/host/bookings');
    revalidatePath('/host/earnings');
    revalidatePath('/host/notifications');
    revalidatePath('/admin/bookings');
    revalidatePath('/admin/payments');

    const confirmedBooking = (await repository.getBookingById(booking.id)) || {
      ...updatedBookingForTransfer,
      checkout_status: 'CONFIRMED' as const,
    };

    realtimeBus.emit({
      domain: 'booking',
      action: 'booking_confirmed',
      bookingId: confirmedBooking.id,
      spaceId: confirmedBooking.space_id,
      customerId: confirmedBooking.customer_id,
      providerId: confirmedBooking.provider_id,
      isPublic: true,
    });

    // Notify customer & owner
    const policy = await overstayRepo.getOwnerOverstayPolicy(confirmedBooking.provider_id);
    await notificationService.scheduleCheckoutJobsForBooking(
      confirmedBooking,
      policy.overstay_grace_minutes
    );

    await notificationService.sendNotification({
      userId: confirmedBooking.customer_id,
      recipientRole: 'customer',
      eventType: 'BOOKING_CONFIRMED',
      title: isQuickBook ? 'Quick Book Confirmed & Gate Pass Ready' : 'Booking Confirmed & Gate Pass Ready',
      message: `Your parking reservation ${confirmedBooking.booking_reference} is confirmed. Open your digital pass for bay access instructions.`,
      bookingId: confirmedBooking.id,
      link: `/account/bookings/${confirmedBooking.id}`,
      idempotencyKey: `cust_booking_confirmed:${confirmedBooking.id}`,
      skipPush: isQuickBook,
    });

    await notificationService.sendNotification({
      userId: confirmedBooking.provider_id,
      recipientRole: 'provider',
      eventType: 'NEW_BOOKING',
      title: `${isQuickBook ? 'New Quick Book' : 'New Confirmed Booking'} (${confirmedBooking.booking_reference})`,
      message: `A new verified ${isQuickBook ? 'instant Park Now ' : ''}booking (${confirmedBooking.booking_customer_reference || confirmedBooking.booking_reference}) has been confirmed for your parking slot.`,
      bookingId: confirmedBooking.id,
      link: '/host/bookings',
      idempotencyKey: `owner_new_booking:${confirmedBooking.id}`,
      skipPush: isQuickBook,
    });

    try {
      const customerProfile = await repository.getProfileById(confirmedBooking.customer_id);
      const space = confirmedBooking.space || (await repository.getSpaceById(confirmedBooking.space_id));
      await sendBookingReceiptAndPassEmail({
        booking: confirmedBooking,
        customer: customerProfile,
        space,
        paymentId: params.paymentId,
      });
      await dispatchPreArrivalEmailForBooking({
        ...confirmedBooking,
        customer: customerProfile || confirmedBooking.customer,
        space: space || confirmedBooking.space,
      });
      ensureBookingLifecycleScheduler();
    } catch (emailErr) {
      console.warn('[Booking Email] Non-blocking dispatch note:', emailErr);
    }

    return { success: true, booking: confirmedBooking };
  });
}

export async function resendBookingReceiptEmailAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in to email your receipt and gate pass.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const booking = await repository.getBookingById(bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  const isStaff = ['admin', 'super_admin', 'operations_manager', 'support_agent'].includes(session.role);
  if (booking.customer_id !== session.user.id && !isStaff) {
    return { error: 'Permission denied.' };
  }

  const allowedStatuses = [
    'confirmed',
    'active',
    'checked_in',
    'completed',
    'checked_out',
    'overstay_pending',
  ];
  if (!allowedStatuses.includes(booking.status) && booking.checkout_status !== 'CONFIRMED') {
    return { error: 'Payment must be confirmed before sending a gate pass and tax receipt.' };
  }

  const customerProfile = await repository.getProfileById(booking.customer_id);
  const space = booking.space || (await repository.getSpaceById(booking.space_id));
  const result = await sendBookingReceiptAndPassEmail({
    booking,
    customer: customerProfile,
    space,
    paymentId: null,
  });

  if (!result.sent) {
    return {
      error:
        result.error ||
        result.skippedReason ||
        'Email delivery is not configured yet on this server.',
    };
  }

  return {
    success: true,
    recipient: result.recipient,
    provider: result.provider,
  };
}

export async function cancelBookingAction(bookingId: string, reason: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Unauthorized.' };
  }
  if (session.role === 'provider' || (session.role !== 'customer' && !['admin', 'super_admin'].includes(session.role))) {
    return {
      error: 'Only Driver / Customer accounts can confirm booking payments.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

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
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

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
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  ensureBookingLifecycleScheduler();

  const store = getLocalStore();
  const prevBooking = (await repository.getBookingById(bookingId)) || store.getBookingById(bookingId);
  if (!prevBooking) {
    return { error: 'Booking reservation not found.' };
  }
  if (prevBooking.customer_id !== session.user.id) {
    return { error: 'Unauthorized to check in this reservation.' };
  }

  const checkInEval = evaluateCheckInWindow(prevBooking, Date.now());
  if (!checkInEval.allowed) {
    if (checkInEval.reason === 'expired' && isUncheckedInExpiredBooking(prevBooking)) {
      await overstayRepo.expireUncheckedInBooking(prevBooking);
      revalidatePath('/account/bookings');
      revalidatePath(`/account/bookings/${bookingId}`);
      revalidatePath('/host/bookings');
      revalidatePath('/admin/bookings');
      revalidatePath('/search');
    }
    return { error: checkInEval.errorMessage || 'Check-in is not allowed for this booking.' };
  }

  store.createBooking(prevBooking, false);
  const result = store.customerCheckInBooking(prevBooking.id, session.user.id);

  if (!result.success) {
    return { error: result.error || 'Failed to check in.' };
  }

  await overstayRepo.updateBookingOverstayState(
    bookingId,
    {
      status: 'active',
      checkout_status: 'CHECKED_IN',
      occupancy_status: 'occupied',
      gate_status: 'checked_in',
      check_in_at: new Date().toISOString(),
    },
    prevBooking
      ? {
          previousBooking: prevBooking,
          actorId: session.user.id,
          actorRole: 'customer',
          reason: 'Customer checked in to parking space',
        }
      : undefined
  );

  await repository.recordAuditLog({
    operator_email: session.user.email || 'customer',
    action: 'GATE_CHECK_IN',
    category: 'booking',
    target_id: bookingId,
    details: 'Customer verified gate arrival and checked in.',
  });

  revalidatePath('/account/bookings');
  revalidatePath(`/account/bookings/${bookingId}`);
  revalidatePath('/host/bookings');
  revalidatePath('/admin/bookings');
  revalidatePath('/search');

  return { success: true, booking: (await repository.getBookingById(bookingId)) || result.booking };
}

export async function customerCheckOutAction(bookingId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Please sign in to declare departure.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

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
  if (session.role === 'provider' || (session.role !== 'customer' && !['admin', 'super_admin'].includes(session.role))) {
    return {
      error: 'Only Driver / Customer accounts can confirm booking payments.',
      code: 'CUSTOMER_ROLE_REQUIRED',
    };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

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
    realtimeBus.emit({
      domain: 'booking',
      action: 'booking_hold_released',
      spaceId: booking.space_id,
      bookingId: booking.id,
      customerId: booking.customer_id,
      isPublic: true,
    });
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

  let effectiveCustomerId = customerId;
  if (!effectiveCustomerId) {
    try {
      const session = await getServerSession();
      if (session.isAuthenticated && session.user) {
        effectiveCustomerId = session.user.id;
      }
    } catch {
      // Outside request context
    }
  }

  const evaluation = await availabilityRepo.evaluateSpace(spaceId, startTime, endTime, {
    excludingCustomerId: effectiveCustomerId,
    vehicleType,
  });
  const localDateStr = getLocalPartsInTimezone(startMs, evaluation.timezone || DEFAULT_PARKING_TIMEZONE).dateStr;
  const intervals = await availabilityRepo.getPublicBusyIntervals(spaceId, localDateStr);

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
