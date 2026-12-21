import { repository } from '@/lib/db/supabase-repository';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { overstayRepo } from '@/lib/overstay/overstay-repository';
import { cancellationRepo } from '@/lib/cancellation/cancellation-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';
import { notificationService } from '@/lib/notifications/notification-service';
import { realtimeBus } from '@/lib/realtime/event-bus';
import {
  commissionService,
  calculateMarketplaceSplitPaise,
  inrToPaise,
} from '@/lib/payments/commission-engine';
import {
  marketplacePaymentService,
  withFinancialLock,
} from '@/lib/payments/marketplace-payment-service';

/**
 * Idempotent Razorpay webhook event handler covering durable inbox storage,
 * initial bookings, duplicate payment detection, parking extensions,
 * refund webhooks, and Razorpay Route transfer/settlement/account events.
 */
export async function processRazorpayWebhookEvent(
  payload: any,
  options?: { signatureVerified?: boolean }
): Promise<{
  status: string;
  duplicate?: boolean;
}> {
  const event = (payload?.event as string) || 'unknown';
  const payment = payload?.payload?.payment?.entity;
  const refundEntity = payload?.payload?.refund?.entity;
  const transferEntity = payload?.payload?.transfer?.entity;
  const settlementEntity = payload?.payload?.settlement?.entity;
  const notes = payment?.notes || refundEntity?.notes || transferEntity?.notes || {};
  const entityId =
    refundEntity?.id ||
    transferEntity?.id ||
    settlementEntity?.id ||
    payment?.id ||
    payload?.account_id ||
    notes.extension_id ||
    notes.booking_id ||
    'unknown';
  const webhookEventId = payload?.id || `${event}:${entityId}`;

  const inbox = await marketplacePaymentService.acceptWebhookEvent({
    razorpayEventId: webhookEventId,
    eventType: event,
    entityId,
    payload: payload || {},
    signatureVerified: options?.signatureVerified ?? true,
  });

  if (inbox.duplicate) {
    return { status: 'duplicate_ignored', duplicate: true };
  }

  try {
    // Route transfer, settlement, and linked account lifecycle webhooks
    if (
      event.startsWith('transfer.') ||
      event.startsWith('settlement.') ||
      event.startsWith('product.route.') ||
      event.startsWith('account.')
    ) {
      const routeRes = await marketplacePaymentService.handleRazorpayRouteWebhook(payload);
      await marketplacePaymentService.finalizeWebhookEvent({
        razorpayEventId: webhookEventId,
        status: routeRes.handled ? 'processed' : 'ignored',
      });
      return { status: routeRes.status };
    }

    if (event === 'refund.created' || event === 'refund.processed' || event === 'refund.failed') {
      const res = await cancellationRepo.handleRazorpayRefundWebhook({
        event,
        refundEntity,
      });
      await marketplacePaymentService.finalizeWebhookEvent({
        razorpayEventId: webhookEventId,
        status: 'processed',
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
        await marketplacePaymentService.finalizeWebhookEvent({
          razorpayEventId: webhookEventId,
          status: res.success ? 'processed' : 'failed',
          lastError: res.error || null,
        });
        return { status: res.success ? 'extension_confirmed' : 'extension_rejected' };
      }

      // Branch B: Initial Booking Payment
      const bookingId = notes.booking_id;
      if (bookingId) {
        return await withFinancialLock(`confirm:${bookingId}`, async () => {
          const booking = await repository.getBookingById(bookingId);
          if (!booking) {
            await marketplacePaymentService.finalizeWebhookEvent({
              razorpayEventId: webhookEventId,
              status: 'ignored',
              lastError: `Booking ${bookingId} not found`,
            });
            return { status: 'booking_not_found' };
          }

          const capturedPaise =
            payment?.amount !== undefined && payment?.amount !== null
              ? Math.round(Number(payment.amount))
              : inrToPaise(booking.total_amount);
          const expectedPaise = booking.gross_amount_paise || inrToPaise(booking.total_amount);

          if (Math.abs(capturedPaise - expectedPaise) > 1) {
            await commissionService.recordFinancialAudit({
              actor_id: null,
              action: 'WEBHOOK_PAYMENT_AMOUNT_MISMATCH',
              entity_type: 'booking',
              entity_id: booking.id,
              new_values: { capturedPaise, expectedPaise, paymentId: payment?.id },
              reason: `Captured amount ${capturedPaise}p differs from booking ${expectedPaise}p`,
            });
            await marketplacePaymentService.finalizeWebhookEvent({
              razorpayEventId: webhookEventId,
              status: 'failed',
              lastError: `Amount mismatch: ${capturedPaise}p != ${expectedPaise}p`,
            });
            return { status: 'amount_mismatch' };
          }

          if (payment?.currency && String(payment.currency).toUpperCase() !== 'INR') {
            await marketplacePaymentService.finalizeWebhookEvent({
              razorpayEventId: webhookEventId,
              status: 'failed',
              lastError: `Invalid currency: ${payment.currency}`,
            });
            return { status: 'currency_mismatch' };
          }

          if (payment?.order_id) {
            const matchedOrder = await cancellationRepo.getPaymentOrderByRazorpayOrderId(payment.order_id);
            if (matchedOrder && matchedOrder.booking_id !== booking.id) {
              await commissionService.recordFinancialAudit({
                actor_id: null,
                action: 'WEBHOOK_ORDER_BOOKING_MISMATCH',
                entity_type: 'booking',
                entity_id: booking.id,
                new_values: { orderId: payment.order_id, orderBookingId: matchedOrder.booking_id },
                reason: 'Webhook payment order belongs to a different booking',
              });
              await marketplacePaymentService.finalizeWebhookEvent({
                razorpayEventId: webhookEventId,
                status: 'failed',
                lastError: 'Order ID booking mismatch',
              });
              return { status: 'order_mismatch' };
            }
          }

          const txRes = await cancellationRepo.recordCapturedPaymentTransaction({
            bookingId,
            razorpayOrderId: payment.order_id || `order_${bookingId.slice(0, 8)}`,
            razorpayPaymentId: payment.id,
            razorpaySignature: 'webhook_verified',
            amount: capturedPaise / 100,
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
            await marketplacePaymentService.finalizeWebhookEvent({
              razorpayEventId: webhookEventId,
              status: 'processed',
            });
            return { status: 'duplicate_payment_refund_queued' };
          }

          if (booking.status !== 'confirmed') {
            const isQuickBook = booking.source === 'quick_book' || booking.booking_type === 'instant';
            const capturedInr = capturedPaise / 100;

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
              await marketplacePaymentService.finalizeWebhookEvent({
                razorpayEventId: webhookEventId,
                status: 'failed',
                lastError: 'Missing policy acceptance',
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
              await marketplacePaymentService.finalizeWebhookEvent({
                razorpayEventId: webhookEventId,
                status: 'processed',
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
              await marketplacePaymentService.finalizeWebhookEvent({
                razorpayEventId: webhookEventId,
                status: 'processed',
              });
              return { status: 'conflict_blocked' };
            }

            const frozenCommissionPct =
              booking.commission_percentage ??
              (booking.commission_rate !== undefined && booking.commission_rate !== null
                ? Number((booking.commission_rate * 100).toFixed(2))
                : (await commissionService.resolveEffectiveCommissionForOwner(booking.provider_id)).commissionPercentage);
            const split = calculateMarketplaceSplitPaise(expectedPaise, frozenCommissionPct);

            try {
              await overstayRepo.updateBookingOverstayState(
                bookingId,
                {
                  status: 'confirmed',
                  booking_state: 'confirmed',
                  payment_status: 'captured',
                  refund_status: 'not_applicable',
                  captured_amount: split.grossAmountInr,
                  gross_amount_paise: split.grossAmountPaise,
                  commission_percentage: split.commissionPercentage,
                  commission_rate: split.commissionPercentage / 100,
                  platform_commission_paise: split.platformCommissionPaise,
                  owner_share_paise: split.ownerSharePaise,
                  platform_fee: split.platformCommissionInr,
                  tax_amount: 0,
                  provider_payout_amount: split.ownerShareInr,
                  commission_snapshot_at: booking.commission_snapshot_at || new Date().toISOString(),
                  commission_locked_at: booking.commission_locked_at || new Date().toISOString(),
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
                await marketplacePaymentService.finalizeWebhookEvent({
                  razorpayEventId: webhookEventId,
                  status: 'processed',
                });
                return { status: 'conflict_blocked' };
              }
              throw err;
            }

            const confirmedBooking = (await repository.getBookingById(bookingId)) || {
              ...booking,
              status: 'confirmed' as const,
              checkout_status: 'CONFIRMED' as const,
              commission_percentage: split.commissionPercentage,
              platform_commission_paise: split.platformCommissionPaise,
              owner_share_paise: split.ownerSharePaise,
              platform_fee: split.platformCommissionInr,
              tax_amount: 0,
              provider_payout_amount: split.ownerShareInr,
            };

            await marketplacePaymentService.recordMarketplacePaymentAndCreateTransfer({
              booking: confirmedBooking,
              razorpayOrderId: payment.order_id || `order_${bookingId.slice(0, 8)}`,
              razorpayPaymentId: payment.id,
              grossAmountPaise: split.grossAmountPaise,
              commissionPercentage: split.commissionPercentage,
              gatewayFeePaise: payment.fee ?? null,
              gatewayTaxPaise: payment.tax ?? null,
              entryKind: 'payment',
            });

            await repository.recordLedgerEntry({
              booking_id: bookingId,
              entry_type: 'CUSTOMER_PAYMENT',
              debit_account: 'GATEWAY_ESCROW',
              credit_account: 'PLATFORM_UNEARNED',
              amount: split.grossAmountInr,
              currency: 'INR',
              description: `Razorpay webhook payment captured: ${payment.id}`,
              reference_id: payment.id,
            });

            await repository.recordLedgerEntry({
              booking_id: bookingId,
              entry_type: 'PLATFORM_COMMISSION',
              debit_account: 'PLATFORM_UNEARNED',
              credit_account: 'PLATFORM_REVENUE',
              amount: split.platformCommissionInr,
              currency: 'INR',
              description: `ParkXora commission (${split.commissionPercentage}%) for booking ${booking.booking_reference}`,
              reference_id: booking.id,
            });

            await repository.recordLedgerEntry({
              booking_id: bookingId,
              entry_type: 'PROVIDER_PAYABLE',
              debit_account: 'PLATFORM_UNEARNED',
              credit_account: `PROVIDER_ESCROW:${booking.provider_id}`,
              amount: split.ownerShareInr,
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
          } else {
            // Ensure Route ledger & held transfer exist if sync confirmation already happened
            const confirmedPct =
              booking.commission_percentage ??
              (booking.commission_rate !== undefined && booking.commission_rate !== null
                ? Number((booking.commission_rate * 100).toFixed(2))
                : 10);
            await marketplacePaymentService.recordMarketplacePaymentAndCreateTransfer({
              booking,
              razorpayOrderId: payment.order_id || `order_${bookingId.slice(0, 8)}`,
              razorpayPaymentId: payment.id,
              grossAmountPaise: expectedPaise,
              commissionPercentage: confirmedPct,
              gatewayFeePaise: payment.fee ?? null,
              gatewayTaxPaise: payment.tax ?? null,
              entryKind: 'payment',
            });
          }

          await marketplacePaymentService.finalizeWebhookEvent({
            razorpayEventId: webhookEventId,
            status: 'processed',
          });
          return { status: 'ok' };
        });
      }
      await marketplacePaymentService.finalizeWebhookEvent({
        razorpayEventId: webhookEventId,
        status: 'processed',
      });
      return { status: 'ok' };
    }

    if (event === 'payment.failed') {
      if (notes.payment_purpose === 'booking_extension' && notes.extension_id) {
        await overstayRepo.failExtensionPayment({
          extensionId: notes.extension_id,
          reason: payment?.error_description || 'Extension payment failed on gateway',
        });
        await marketplacePaymentService.finalizeWebhookEvent({
          razorpayEventId: webhookEventId,
          status: 'processed',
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
          await notificationService
            .sendNotification({
              userId: booking.customer_id,
              recipientRole: 'customer',
              eventType: 'PAYMENT_FAILED',
              title: 'Payment Failed',
              message: `Your payment for booking ${booking.booking_reference} could not be completed. The temporary hold has been released—please retry booking.`,
              bookingId: booking.id,
              link: `/account/bookings/${booking.id}`,
              idempotencyKey: `cust_payment_failed:${booking.id}:${payment?.id || webhookEventId}`,
              skipPush: booking.source === 'quick_book' || booking.booking_type === 'instant',
            })
            .catch(() => {});
        }
      }
      await marketplacePaymentService.finalizeWebhookEvent({
        razorpayEventId: webhookEventId,
        status: 'processed',
      });
      return { status: 'failed_handled' };
    }

    await marketplacePaymentService.finalizeWebhookEvent({
      razorpayEventId: webhookEventId,
      status: 'ignored',
    });
    return { status: 'ignored' };
  } catch (err: any) {
    await marketplacePaymentService.finalizeWebhookEvent({
      razorpayEventId: webhookEventId,
      status: 'failed',
      lastError: err?.message || 'Unexpected webhook processing error',
    });
    throw err;
  }
}
