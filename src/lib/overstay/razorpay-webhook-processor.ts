import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { notificationService } from '@/lib/notifications/notification-service';
import { realtimeBus } from '@/lib/realtime/event-bus';

const processedWebhookIds = new Set<string>();

/**
 * Idempotent Razorpay webhook event handler covering initial bookings,
 * duplicate payment detection, parking extensions, and refund webhooks.
 */
export async function processRazorpayWebhookEvent(payload: any): Promise<{
  status: string;
  duplicate?: boolean;
}> {
  const event = payload?.event as string;
  const payment = payload?.payload?.payment?.entity;
  const refundEntity = payload?.payload?.refund?.entity;
  const notes = payment?.notes || refundEntity?.notes || {};
  const webhookEventId =
    payload?.id ||
    `${event}:${refundEntity?.id || payment?.id || notes.extension_id || notes.booking_id || 'unknown'}`;

  if (processedWebhookIds.has(webhookEventId)) {
    return { status: 'duplicate_ignored', duplicate: true };
  }

  // Persist idempotency key in Supabase payment_webhook_events when configured
  if (getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test') {
    const supabase = getSupabaseServiceRoleClient();
    if (supabase) {
      try {
        const { error: webhookErr } = await supabase.from('payment_webhook_events').insert({
          event_id: webhookEventId,
          event_type: event || 'unknown',
          payload,
        });
        if (webhookErr && webhookErr.code === '23505') {
          processedWebhookIds.add(webhookEventId);
          return { status: 'duplicate_ignored', duplicate: true };
        }
      } catch {
        // Continue with in-process idempotency guard
      }
    }
  }

  processedWebhookIds.add(webhookEventId);

  if (event === 'refund.created' || event === 'refund.processed' || event === 'refund.failed') {
    const res = await cancellationRepo.handleRazorpayRefundWebhook({
      event,
      refundEntity,
    });
    return { status: res.status };
  }

  if (event === 'payment.captured') {
    // Branch A: Parking Extension Payment (webhook signature already verified at route boundary)
    if (notes.payment_purpose === 'booking_extension' && notes.extension_id) {
      const res = await overstayRepo.confirmExtensionPayment({
        extensionId: notes.extension_id,
        paymentId: payment.id,
        orderId: payment.order_id,
        verifiedByWebhook: true,
      });
      return { status: res.success ? 'extension_confirmed' : 'extension_rejected' };
    }

    // Branch B: Initial Booking Payment
    const bookingId = notes.booking_id;
    if (bookingId) {
      const booking = await repository.getBookingById(bookingId);
      if (booking) {
        const txRes = await cancellationRepo.recordCapturedPaymentTransaction({
          bookingId,
          razorpayOrderId: payment.order_id || `order_${bookingId.slice(0, 8)}`,
          razorpayPaymentId: payment.id,
          razorpaySignature: 'webhook_verified',
          amount: Number(payment.amount ? Number(payment.amount) / 100 : booking.total_amount),
          method: payment.method || 'razorpay',
        });

        // Duplicate capture protection: if booking already confirmed with a different payment, queue duplicate refund
        if (booking.status === 'confirmed' && txRes.isDuplicatePaymentForBooking) {
          await repository.recordAuditLog({
            operator_email: 'webhook-razorpay',
            action: 'DUPLICATE_PAYMENT_WEBHOOK_DETECTED',
            category: 'financial',
            target_id: bookingId,
            target_name: booking.booking_reference,
            details: `Duplicate Razorpay capture ${payment.id} received for already confirmed booking ${booking.booking_reference}.`,
          });
          await cancellationRepo.initiateProviderRefund({
            booking,
            amountInr: txRes.transaction.amount,
            refundType: 'duplicate_payment',
            reason: `Duplicate payment capture via webhook (${payment.id})`,
            adminId: booking.customer_id,
            adminEmail: 'webhook-razorpay@parkbnb.in',
            idempotencyKey: `dup_pay:${booking.id}:${payment.id}`,
            paymentTransaction: txRes.transaction,
          });
          return { status: 'duplicate_payment_refund_queued' };
        }

        if (booking.status !== 'confirmed') {
          const isQuickBook = booking.source === 'quick_book' || booking.booking_type === 'instant';
          const capturedInr = Number(payment.amount ? Number(payment.amount) / 100 : booking.total_amount);

          const policyAcceptance = await cancellationRepo.getPolicyAcceptanceForBooking(
            bookingId,
            booking.customer_id
          );
          if (!policyAcceptance || !policyAcceptance.accepted) {
            await repository.recordAuditLog({
              operator_email: 'webhook-razorpay',
              action: 'WEBHOOK_PAYMENT_MISSING_POLICY_ACCEPTANCE',
              category: 'financial',
              target_id: bookingId,
              target_name: booking.booking_reference,
              details: `Payment ${payment.id} rejected because server-side policy acceptance was missing.`,
            });
            return { status: 'policy_acceptance_missing' };
          }

          const holdCheck = await quickBookService.validateActiveHoldForBooking(booking);
          if (!holdCheck.valid) {
            await quickBookService.handleLatePaymentAfterHoldExpiry({
              booking,
              paymentId: payment.id,
              amountInr: capturedInr,
              reason: holdCheck.reason || 'Hold expired before Razorpay webhook capture',
            });
            return { status: 'hold_expired_refund_queued' };
          }

          const recheck = await availabilityRepo.evaluateSpace(
            booking.space_id,
            booking.start_time,
            booking.end_time,
            {
              excludingCustomerId: booking.customer_id,
              enforceLeadTime: false,
              isQuickBook,
            }
          );
          if (!recheck.available) {
            await quickBookService.handleLatePaymentAfterHoldExpiry({
              booking,
              paymentId: payment.id,
              amountInr: capturedInr,
              reason: `Slot unavailable at webhook confirmation (${recheck.reasonCode || 'CONFLICT'})`,
            });
            await repository.releaseHold(booking.space_id, booking.customer_id);
        realtimeBus.emit({
          domain: 'booking',
          action: 'booking_hold_released',
          spaceId: booking.space_id,
          bookingId: booking.id,
          customerId: booking.customer_id,
          isPublic: true,
        });
            await repository.recordAuditLog({
              operator_email: 'webhook-razorpay',
              action: 'WEBHOOK_PAYMENT_CONFLICT_BLOCKED',
              category: 'booking',
              target_id: bookingId,
              target_name: booking.booking_reference,
              details: `Payment ${payment.id} rejected from confirmation due to unavailability (${recheck.reasonCode}). Refund/reconciliation queued.`,
            });
            return { status: 'conflict_blocked' };
          }

          try {
            await overstayRepo.updateBookingOverstayState(
              bookingId,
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
                actorRole: 'webhook',
                reason: `Webhook payment captured: ${payment.id}`,
              }
            );
          } catch (err: any) {
            if (err?.message === 'BOOKING_CONFLICT_DETECTED') {
              await repository.updateBookingStatus(
                bookingId,
                'payment_failed',
                'Database conflict on webhook confirmation'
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
              return { status: 'conflict_blocked' };
            }
            throw err;
          }

          await repository.recordLedgerEntry({
            booking_id: bookingId,
            entry_type: 'CUSTOMER_PAYMENT',
            debit_account: 'GATEWAY_ESCROW',
            credit_account: 'PLATFORM_UNEARNED',
            amount: booking.total_amount,
            currency: 'INR',
            description: `Razorpay webhook payment captured: ${payment.id}`,
            reference_id: payment.id,
          });

          await repository.recordLedgerEntry({
            booking_id: bookingId,
            entry_type: 'PLATFORM_COMMISSION',
            debit_account: 'PLATFORM_UNEARNED',
            credit_account: 'PLATFORM_REVENUE',
            amount: Math.round((booking.platform_fee + booking.tax_amount) * 100) / 100,
            currency: 'INR',
            description: `Platform fee + GST for booking ${booking.booking_reference}`,
            reference_id: booking.id,
          });

          await repository.recordLedgerEntry({
            booking_id: bookingId,
            entry_type: 'PROVIDER_PAYABLE',
            debit_account: 'PLATFORM_UNEARNED',
            credit_account: `PROVIDER_ESCROW:${booking.provider_id}`,
            amount: booking.provider_payout_amount,
            currency: 'INR',
            description: `Net payable to provider for booking ${booking.booking_reference}`,
            reference_id: booking.id,
          });

          if (booking.hold_id) {
            await quickBookService.markHoldConverted(booking.hold_id, bookingId, payment.id);
          }
          await repository.releaseHold(booking.space_id, booking.customer_id);
        realtimeBus.emit({
          domain: 'booking',
          action: 'booking_hold_released',
          spaceId: booking.space_id,
          bookingId: booking.id,
          customerId: booking.customer_id,
          isPublic: true,
        });

          const confirmedBooking = (await repository.getBookingById(bookingId)) || {
            ...booking,
            status: 'confirmed' as const,
            checkout_status: 'CONFIRMED' as const,
          };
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
            message: `Your parking reservation ${confirmedBooking.booking_reference} is confirmed via verified payment.`,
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
            message: `A new verified ${isQuickBook ? 'instant Park Now ' : ''}booking (${confirmedBooking.booking_customer_reference || confirmedBooking.booking_reference}) has been confirmed.`,
            bookingId: confirmedBooking.id,
            link: '/host/bookings',
            idempotencyKey: `owner_new_booking:${confirmedBooking.id}`,
            skipPush: isQuickBook,
          });

          await repository.recordAuditLog({
            operator_email: 'webhook-razorpay',
            action: 'WEBHOOK_PAYMENT_CAPTURED',
            category: 'booking',
            target_id: bookingId,
            target_name: booking.booking_reference,
            details: `Webhook payment ${payment.id} processed. Booking confirmed.`,
          });

          realtimeBus.emit({
            domain: 'booking',
            action: 'booking_confirmed',
            bookingId: confirmedBooking.id,
            spaceId: confirmedBooking.space_id,
            customerId: confirmedBooking.customer_id,
            providerId: confirmedBooking.provider_id,
            isPublic: true,
          });
        }
      }
    }
    return { status: 'ok' };
  }

  if (event === 'payment.failed') {
    if (notes.payment_purpose === 'booking_extension' && notes.extension_id) {
      await overstayRepo.failExtensionPayment({
        extensionId: notes.extension_id,
        reason: payment?.error_description || 'Extension payment failed on gateway',
      });
      return { status: 'extension_failed_handled' };
    }

    const bookingId = notes.booking_id;
    if (bookingId) {
      const booking = await repository.getBookingById(bookingId);
      if (booking && booking.status === 'hold_pending') {
        await repository.updateBookingStatus(
          bookingId,
          'payment_failed',
          'Payment failed on gateway'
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
        await repository.recordAuditLog({
          operator_email: 'webhook-razorpay',
          action: 'WEBHOOK_PAYMENT_FAILED_HOLD_RELEASED',
          category: 'booking',
          target_id: bookingId,
          target_name: booking.booking_reference,
          details: `Hold released on space ${booking.space_id} after Razorpay payment.failed webhook.`,
        });
      }
    }
    return { status: 'failed_handled' };
  }

  return { status: 'ignored' };
}
