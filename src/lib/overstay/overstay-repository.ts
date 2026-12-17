import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { ensureValidUuid, repository } from '@/lib/db/supabase-repository';
import { availabilityRepo, withSpaceConcurrencyLock } from '@/lib/availability/availability-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import {
  Booking,
  BookingCheckoutEvent,
  BookingExtension,
  BookingStatus,
  BookingStatusHistoryEntry,
  CheckoutLifecycleStatus,
  NotificationEvent,
  OccupancyConfirmation,
  OccupancyStatus,
  OwnerOverstayPolicy,
  ParkingSpace,
  ProviderProfile,
} from '@/types/database';
import {
  calculateExtensionPricing,
  calculateOverstayFee,
  DEFAULT_OVERSTAY_POLICY,
  ExtensionPricingBreakdown,
  formatUtcForParkingTimezone,
  MAX_EXTENSION_MINUTES,
  MIN_EXTENSION_MINUTES,
  resolveOwnerOverstayPolicy,
} from './overstay-engine';
import { notificationService } from '@/lib/notifications/notification-service';
import { FcmTransportFn } from '@/lib/notifications/fcm-v1';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { commissionService, inrToPaise } from '@/lib/payments/commission-engine';
import { marketplacePaymentService } from '@/lib/payments/marketplace-payment-service';
import {
  isPreArrivalReminderDue,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';
import {
  createRazorpayOrder,
  fetchRazorpayOrderPayments,
  getRazorpayServerCredentials,
  verifyRazorpayPaymentSignature,
} from '@/lib/cancellation/razorpay-gateway';

export type NotificationDispatchResult = {
  created: boolean;
  event: NotificationEvent;
};

class OverstayRepository {
  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private async getAdminClient() {
    if (!this.isLivePostgres()) return null;
    return getSupabaseServiceRoleClient();
  }

  // -------------------------------------------------------------
  // 1. PERSISTENCE HELPERS (BOOKING FIELDS, HISTORY, EVENTS)
  // -------------------------------------------------------------
  async updateBookingOverstayState(
    bookingId: string,
    updates: Partial<Booking>,
    history?: {
      previousBooking: Booking;
      actorId?: string | null;
      actorRole: string;
      reason: string;
      metadata?: Record<string, unknown>;
    }
  ): Promise<Booking | null> {
    const validId = ensureValidUuid(bookingId);
    const store = getLocalStore();

    // Update DB first when live
    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const dbPayload: Record<string, unknown> = {
          updated_at: new Date().toISOString(),
        };
        const allowedColumns: Array<keyof Booking> = [
          'status',
          'end_time',
          'total_hours',
          'base_amount',
          'platform_fee',
          'tax_amount',
          'total_amount',
          'provider_payout_amount',
          'check_in_at',
          'check_out_at',
          'gate_status',
          'overstay_minutes',
          'overstay_amount',
          'scheduled_start_at',
          'scheduled_end_at',
          'checkout_status',
          'occupancy_status',
          'customer_response_status',
          'customer_response_at',
          'checkout_reminder_sent_at',
          'checkout_due_notice_sent_at',
          'grace_period_ends_at',
          'overstay_started_at',
          'departure_declared_at',
          'departure_confirmed_at',
          'departure_confirmed_by',
          'extension_requested_at',
          'extension_approved_at',
          'extension_count',
          'overstay_fee_settled',
          'booking_state',
          'payment_status',
          'cancellation_status',
          'refund_status',
          'captured_amount',
          'refunded_amount',
          'accepted_policy_id',
          'accepted_policy_version',
          'policy_accepted_at',
          'gross_amount_paise',
          'commission_percentage',
          'platform_commission_paise',
          'owner_share_paise',
          'commission_source',
          'commission_snapshot_at',
          'completed_verified_by',
          'completed_verified_at',
          'cancellation_reason',
          'cancelled_at',
        ];
        for (const col of allowedColumns) {
          if (updates[col] !== undefined) {
            dbPayload[col as string] = updates[col];
          }
        }
        if (updates.end_time && updates.start_time) {
          dbPayload.booking_duration_range = `[${updates.start_time}, ${updates.end_time}]`;
        } else if (updates.end_time && history?.previousBooking?.start_time) {
          dbPayload.booking_duration_range = `[${history.previousBooking.start_time}, ${updates.end_time}]`;
        }

        let { error } = await supabase.from('bookings').update(dbPayload).eq('id', validId);
        let pgrstAttempts = 0;
        while (error && error.code === 'PGRST204' && pgrstAttempts < 6) {
          pgrstAttempts += 1;
          const missingColMatch = error.message?.match(/Could not find the '([^']+)' column/);
          if (missingColMatch?.[1] && missingColMatch[1] in dbPayload) {
            delete dbPayload[missingColMatch[1]];
            const retry = await supabase.from('bookings').update(dbPayload).eq('id', validId);
            error = retry.error;
          } else {
            break;
          }
        }
        if (error) {
          if (error.code === '23P01') {
            throw new Error('BOOKING_CONFLICT_DETECTED');
          }
          console.error('[OverstayRepo] updateBookingOverstayState DB error:', error.message);
        }
      } catch (err: any) {
        if (err?.message === 'BOOKING_CONFLICT_DETECTED') {
          throw err;
        }
        console.warn('[OverstayRepo] updateBookingOverstayState notice:', err?.message);
      }
    }

    const updated =
      store.updateBookingFields(bookingId, updates) ||
      store.updateBookingFields(validId, updates);

    if (history) {
      await this.recordStatusHistory({
        booking_id: bookingId,
        previous_status: history.previousBooking.status,
        new_status: updates.status || history.previousBooking.status,
        previous_checkout_status: history.previousBooking.checkout_status || null,
        new_checkout_status: updates.checkout_status || history.previousBooking.checkout_status || null,
        previous_occupancy_status: history.previousBooking.occupancy_status || null,
        new_occupancy_status: updates.occupancy_status || history.previousBooking.occupancy_status || null,
        actor_id: history.actorId || null,
        actor_role: history.actorRole,
        reason: history.reason,
        metadata: history.metadata || null,
      });
    }

    const target = updated || history?.previousBooking;
    if (target) {
      const action =
        updates.checkout_status ||
        (updates.status ? updates.status.toUpperCase() : 'BOOKING_UPDATED');
      realtimeBus.emit({
        domain: 'booking',
        action,
        entityId: target.id,
        bookingId: target.id,
        spaceId: target.space_id,
        customerId: target.customer_id,
        providerId: target.provider_id,
        patch: updates as Record<string, unknown>,
      });
    }

    return updated;
  }

  async recordCheckoutEvent(params: {
    bookingId: string;
    eventType: string;
    eventKey: string;
    actorId?: string | null;
    actorRole: string;
    payload?: Record<string, unknown>;
  }): Promise<boolean> {
    const evt: BookingCheckoutEvent = {
      id: crypto.randomUUID(),
      booking_id: params.bookingId,
      event_type: params.eventType,
      event_key: params.eventKey,
      actor_id: params.actorId || null,
      actor_role: params.actorRole,
      payload: params.payload || null,
      created_at: new Date().toISOString(),
    };

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const { error } = await supabase.from('booking_checkout_events').insert({
          id: evt.id,
          booking_id: ensureValidUuid(evt.booking_id),
          event_type: evt.event_type,
          event_key: evt.event_key,
          actor_id: evt.actor_id ? ensureValidUuid(evt.actor_id) : null,
          actor_role: evt.actor_role,
          payload: evt.payload,
        });
        if (error && error.code === '23505') {
          getLocalStore().recordCheckoutEvent(evt);
          return false; // Duplicate event_key already recorded
        }
        if (error) {
          throw new Error(error.message);
        }
      } catch (e) {
        console.error('[OverstayRepo] Failed to persist checkout event:', e);
        throw new Error('Failed to persist checkout event');
      }
      getLocalStore().recordCheckoutEvent(evt);
      return true;
    }

    return getLocalStore().recordCheckoutEvent(evt);
  }

  async recordStatusHistory(entry: Omit<BookingStatusHistoryEntry, 'id' | 'created_at'>): Promise<void> {
    const store = getLocalStore();
    const record: BookingStatusHistoryEntry = {
      id: crypto.randomUUID(),
      ...entry,
      created_at: new Date().toISOString(),
    };
    store.recordBookingStatusHistory(record, true);

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('booking_status_history').insert({
          id: record.id,
          booking_id: ensureValidUuid(record.booking_id),
          previous_status: record.previous_status,
          new_status: record.new_status,
          previous_checkout_status: record.previous_checkout_status,
          new_checkout_status: record.new_checkout_status,
          previous_occupancy_status: record.previous_occupancy_status,
          new_occupancy_status: record.new_occupancy_status,
          actor_id: record.actor_id ? ensureValidUuid(record.actor_id) : null,
          actor_role: record.actor_role,
          reason: record.reason,
          metadata: record.metadata,
        });
      } catch (e) {
        console.warn('[OverstayRepo] recordStatusHistory notice:', e);
      }
    }
  }

  async recordOccupancyConfirmation(
    entry: Omit<OccupancyConfirmation, 'id' | 'created_at'>
  ): Promise<OccupancyConfirmation> {
    const store = getLocalStore();
    const record: OccupancyConfirmation = {
      id: crypto.randomUUID(),
      ...entry,
      created_at: new Date().toISOString(),
    };
    store.recordOccupancyConfirmation(record);

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('occupancy_confirmations').insert({
          id: record.id,
          booking_id: ensureValidUuid(record.booking_id),
          space_id: ensureValidUuid(record.space_id),
          signal_source: record.signal_source,
          signal_state: record.signal_state,
          actor_id: record.actor_id ? ensureValidUuid(record.actor_id) : null,
          actor_role: record.actor_role,
          notes: record.notes || null,
          metadata: record.metadata || null,
        });
      } catch (e) {
        console.warn('[OverstayRepo] recordOccupancyConfirmation notice:', e);
      }
    }
    return record;
  }

  // -------------------------------------------------------------
  // 2. RELIABLE, IDEMPOTENT NOTIFICATIONS (IN-APP REALTIME + FCM PUSH ONLY)
  // -------------------------------------------------------------
  async dispatchNotification(params: {
    bookingId?: string | null;
    recipientId: string;
    recipientRole: 'customer' | 'provider' | 'admin';
    channel?: 'in_app' | 'push';
    eventType: string;
    title: string;
    message: string;
    link?: string;
    actions?: Array<{ label: string; action: string }>;
    idempotencyKey: string;
    pushTransport?: FcmTransportFn;
  }): Promise<NotificationDispatchResult> {
    const store = getLocalStore();
    const nowIso = new Date().toISOString();

    const linkedBooking = params.bookingId ? await repository.getBookingById(params.bookingId) : undefined;
    const isQuickBook = Boolean(linkedBooking && (linkedBooking.source === 'quick_book' || linkedBooking.booking_type === 'instant'));

    const dispatchRes = await notificationService.sendNotification({
      bookingId: params.bookingId || null,
      userId: params.recipientId,
      recipientRole: params.recipientRole,
      eventType: params.eventType,
      title: params.title,
      message: params.message,
      link: params.link || null,
      actions: params.actions || null,
      idempotencyKey: params.idempotencyKey,
      pushTransport: params.pushTransport,
      skipPush: isQuickBook,
    });

    const pushHadFailure = dispatchRes.pushAttempted > 0 && dispatchRes.pushFailed === dispatchRes.pushAttempted;
    const deliveryStatus: NotificationEvent['delivery_status'] = pushHadFailure ? 'failed' : 'sent';
    const lastError = pushHadFailure ? 'FCM push delivery failed for active device(s)' : null;

    const event: NotificationEvent = {
      id: dispatchRes.notification?.id || crypto.randomUUID(),
      booking_id: params.bookingId || null,
      recipient_id: params.recipientId,
      recipient_role: params.recipientRole,
      channel: dispatchRes.pushAttempted > 0 ? 'push' : 'in_app',
      event_type: params.eventType,
      title: params.title,
      message: params.message,
      link: params.link || null,
      actions_json: params.actions || null,
      delivery_status: deliveryStatus,
      attempts: 1,
      last_error: lastError,
      idempotency_key: params.idempotencyKey,
      is_read: false,
      read_at: null,
      delivered_at: pushHadFailure ? null : nowIso,
      created_at: nowIso,
    };

    const saved = store.saveNotificationEvent(event);
    return saved;
  }

  async retryFailedNotifications(
    pushTransport?: FcmTransportFn
  ): Promise<{ retried: number; succeeded: number; failed: number }> {
    return notificationService.retryFailedPushDeliveries(pushTransport);
  }

  // -------------------------------------------------------------
  // 3. OWNER OVERSTAY POLICY
  // -------------------------------------------------------------
  async getOwnerOverstayPolicy(providerId: string): Promise<OwnerOverstayPolicy> {
    const prov =
      (await repository.getProviderProfile(providerId)) || getLocalStore().getProviderProfile(providerId);
    return resolveOwnerOverstayPolicy(prov);
  }

  async updateOwnerOverstayPolicy(params: {
    providerId: string;
    actorId: string;
    actorRole: string;
    policy: Partial<OwnerOverstayPolicy>;
  }): Promise<{ success: boolean; policy?: OwnerOverstayPolicy; error?: string }> {
    const isAdmin = ['admin', 'super_admin', 'operations_manager'].includes(params.actorRole);
    if (!isAdmin && params.providerId !== params.actorId) {
      return { success: false, error: 'Unauthorized to update this host policy.' };
    }

    const store = getLocalStore();
    const existing =
      (await repository.getProviderProfile(params.providerId)) || store.getProviderProfile(params.providerId);
    if (!existing) {
      return { success: false, error: 'Provider profile not found.' };
    }

    const grace =
      params.policy.overstay_grace_minutes !== undefined
        ? Math.min(60, Math.max(0, Number(params.policy.overstay_grace_minutes)))
        : existing.overstay_grace_minutes ?? 10;

    const multiplier =
      params.policy.overstay_hourly_multiplier !== undefined
        ? Math.min(5, Math.max(1, Number(params.policy.overstay_hourly_multiplier)))
        : existing.overstay_hourly_multiplier ?? 1.5;

    const allowNewUnconfirmed = Boolean(params.policy.allow_new_booking_on_unconfirmed_departure);
    const ackAt = allowNewUnconfirmed
      ? params.policy.overstay_policy_acknowledged_at || existing.overstay_policy_acknowledged_at || new Date().toISOString()
      : null;

    if (allowNewUnconfirmed && !ackAt) {
      return {
        success: false,
        error: 'Explicit acknowledgment is required before enabling bookings while departure is unconfirmed.',
      };
    }

    const updatedProv: ProviderProfile = {
      ...existing,
      overstay_grace_minutes: grace,
      overstay_hourly_multiplier: multiplier,
      allow_extensions: params.policy.allow_extensions ?? existing.allow_extensions ?? true,
      immediate_overstay_alerts:
        params.policy.immediate_overstay_alerts ?? existing.immediate_overstay_alerts ?? true,
      allow_new_booking_on_unconfirmed_departure: allowNewUnconfirmed,
      overstay_policy_acknowledged_at: ackAt,
      updated_at: new Date().toISOString(),
    };

    await repository.upsertProviderProfile(updatedProv);
    store.saveProviderProfile(updatedProv);

    await repository.recordAuditLog({
      operator_email: `${params.actorRole}:${params.actorId}`,
      action: 'OWNER_OVERSTAY_POLICY_UPDATED',
      category: 'host',
      target_id: params.providerId,
      details: `Grace=${grace}m, Multiplier=${multiplier}x, Extensions=${updatedProv.allow_extensions}, AllowUnconfirmedBooking=${allowNewUnconfirmed}`,
    });

    return { success: true, policy: resolveOwnerOverstayPolicy(updatedProv) };
  }

  // -------------------------------------------------------------
  // 4. CUSTOMER CHECKOUT RESPONSES (I'M LEAVING / I'VE LEFT)
  // -------------------------------------------------------------
  async submitCustomerCheckoutResponse(params: {
    bookingId: string;
    customerId: string;
    response: 'leaving' | 'left';
  }): Promise<{ success: boolean; booking?: Booking; error?: string }> {
    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { success: false, error: 'Booking not found.' };
    }
    if (booking.customer_id !== params.customerId) {
      return { success: false, error: 'Unauthorized: You do not own this booking.' };
    }
    if (
      booking.status === 'completed' ||
      booking.status.includes('cancelled') ||
      booking.status === 'expired' ||
      booking.status === 'payment_failed'
    ) {
      return { success: false, error: 'This booking is already finalized.' };
    }

    const nowIso = new Date().toISOString();

    if (params.response === 'leaving') {
      const updated = await this.updateBookingOverstayState(
        booking.id,
        {
          customer_response_status: 'leaving',
          customer_response_at: nowIso,
          checkout_status: 'CHECKOUT_EXPECTED',
          // Vehicle has NOT physically left yet! Space remains protected.
          occupancy_status: booking.status === 'active' ? 'occupied' : 'reserved',
        },
        {
          previousBooking: booking,
          actorId: params.customerId,
          actorRole: 'customer',
          reason: 'Customer confirmed they are leaving at scheduled checkout',
        }
      );

      await this.recordCheckoutEvent({
        bookingId: booking.id,
        eventType: 'customer_leaving',
        eventKey: `cust_leaving:${booking.id}:${booking.end_time}`,
        actorId: params.customerId,
        actorRole: 'customer',
      });

      await this.dispatchNotification({
        bookingId: booking.id,
        recipientId: booking.provider_id,
        recipientRole: 'provider',
        eventType: 'CUSTOMER_LEAVING_EXPECTED',
        title: `Driver Departing on Time (${booking.space?.identifier || 'Slot'})`,
        message: `Driver (${booking.customer_public_id || booking.booking_reference}) indicated they are leaving by scheduled checkout (${formatUtcForParkingTimezone(booking.end_time)}). Space remains protected until departure is confirmed.`,
        link: '/host/bookings',
        idempotencyKey: `owner_cust_leaving:${booking.id}:${booking.end_time}`,
      });

      return { success: true, booking: updated || booking };
    }

    // Customer declared "I'VE LEFT" (departure declaration != confirmed physical vacancy by default)
    const policy = await this.getOwnerOverstayPolicy(booking.provider_id);
    const updated = await this.updateBookingOverstayState(
      booking.id,
      {
        customer_response_status: 'left',
        customer_response_at: nowIso,
        departure_declared_at: nowIso,
        checkout_status: 'DEPARTURE_DECLARED',
        occupancy_status: 'departure_declared',
      },
      {
        previousBooking: booking,
        actorId: params.customerId,
        actorRole: 'customer',
        reason: 'Customer declared vehicle departure (awaiting owner vacancy confirmation)',
      }
    );

    await this.recordOccupancyConfirmation({
      booking_id: booking.id,
      space_id: booking.space_id,
      signal_source: 'customer_declaration',
      signal_state: 'vacant',
      actor_id: params.customerId,
      actor_role: 'customer',
      notes: 'Driver tapped I HAVE LEFT; vacancy protection follows host policy.',
    });

    await this.recordCheckoutEvent({
      bookingId: booking.id,
      eventType: 'customer_left',
      eventKey: `cust_left:${booking.id}:${booking.end_time}`,
      actorId: params.customerId,
      actorRole: 'customer',
    });

    await notificationService.cancelPendingJobsForBooking(
      booking.id,
      'Customer declared departure'
    );

    await this.dispatchNotification({
      bookingId: booking.id,
      recipientId: booking.customer_id,
      recipientRole: 'customer',
      eventType: 'DEPARTURE_DECLARATION_CONFIRMED',
      title: 'Departure Recorded',
      message: `Your departure declaration for booking ${booking.booking_reference} has been logged and sent to the host for vacancy confirmation.`,
      link: `/account/bookings/${booking.id}`,
      idempotencyKey: `cust_dep_ack:${booking.id}:${booking.end_time}`,
    });

    await this.dispatchNotification({
      bookingId: booking.id,
      recipientId: booking.provider_id,
      recipientRole: 'provider',
      eventType: 'CUSTOMER_DECLARED_DEPARTURE',
      title: `Verify Vehicle Departure (${booking.space?.identifier || 'Slot'})`,
      message: policy.allow_new_booking_on_unconfirmed_departure
        ? `Driver (${booking.customer_public_id || booking.booking_reference}) declared departure. Please verify if your space is physically clear.`
        : `Driver (${booking.customer_public_id || booking.booking_reference}) tapped "I've Left". Under your default safety policy, your listing remains protected until you confirm "Vehicle Has Left".`,
      link: '/host/bookings',
      actions: [
        { label: 'Vehicle Has Left', action: 'vehicle_left' },
        { label: 'Vehicle Still Parked', action: 'still_parked' },
      ],
      idempotencyKey: `owner_cust_left:${booking.id}:${booking.end_time}`,
    });

    return { success: true, booking: updated || booking };
  }

  // -------------------------------------------------------------
  // 5. OWNER REMOTE OCCUPANCY & EXTENSIBLE SIGNAL CONFIRMATION
  // -------------------------------------------------------------
  async confirmOccupancyRemotely(params: {
    bookingId: string;
    actorId: string;
    actorRole: string;
    action: 'vehicle_left' | 'still_parked';
    notes?: string;
    signalSource?: 'owner_remote' | 'admin_override' | 'smart_sensor' | 'gate_barrier';
  }): Promise<{ success: boolean; booking?: Booking; overstayAmount?: number; error?: string }> {
    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { success: false, error: 'Booking not found.' };
    }

    const isAdmin = ['admin', 'super_admin', 'operations_manager', 'support_agent'].includes(params.actorRole);
    if (!isAdmin && booking.provider_id !== params.actorId) {
      return { success: false, error: 'Unauthorized: You do not own this parking listing.' };
    }

    const nowIso = new Date().toISOString();
    const space = await repository.getSpaceById(booking.space_id);
    const policy = await this.getOwnerOverstayPolicy(booking.provider_id);

    if (params.action === 'vehicle_left') {
      if (!isAdmin) {
        if (['hold_pending', 'payment_failed', 'expired'].includes(booking.status) || booking.status.includes('cancelled')) {
          return {
            success: false,
            error: 'Booking is not in an active or confirmed state eligible for completion.',
          };
        }
        const hasPlatformProgress =
          booking.status === 'active' ||
          Boolean(booking.check_in_at) ||
          booking.customer_response_status === 'left' ||
          Boolean(booking.departure_declared_at) ||
          Date.now() >= new Date(booking.end_time).getTime();

        if (!hasPlatformProgress) {
          return {
            success: false,
            error:
              'Owner cannot mark booking completed before vehicle check-in, customer departure declaration, or scheduled end time.',
          };
        }
      }

      const feeCalc = calculateOverstayFee({
        space,
        scheduledEndIso: booking.scheduled_end_at || booking.end_time,
        referenceTimeMs: Date.now(),
        graceMinutes: policy.overstay_grace_minutes,
        hourlyMultiplier: policy.overstay_hourly_multiplier,
      });

      const updated = await this.updateBookingOverstayState(
        booking.id,
        {
          status: 'completed',
          checkout_status: 'CHECKOUT_COMPLETED',
          occupancy_status: 'vacant_confirmed',
          gate_status: 'checked_out',
          check_out_at: nowIso,
          departure_confirmed_at: nowIso,
          departure_confirmed_by: params.actorId,
          overstay_minutes: feeCalc.overdueMinutes > 0 ? feeCalc.overdueMinutes : booking.overstay_minutes,
          overstay_amount: feeCalc.estimatedFee > 0 ? feeCalc.estimatedFee : booking.overstay_amount,
        },
        {
          previousBooking: booking,
          actorId: params.actorId,
          actorRole: params.actorRole,
          reason: params.notes || 'Owner confirmed vehicle physically departed and space is vacant',
          metadata: { signalSource: params.signalSource || 'owner_remote' },
        }
      );

      if (updated?.status === 'completed') {
        await marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
          booking: updated,
          actorId: params.actorId,
          actorRole: params.actorRole,
          verificationSource: isAdmin ? 'admin_force_complete' : 'owner_confirmed_post_end',
        });
      }

      await this.recordOccupancyConfirmation({
        booking_id: booking.id,
        space_id: booking.space_id,
        signal_source: params.signalSource || (isAdmin ? 'admin_override' : 'owner_remote'),
        signal_state: 'vacant',
        actor_id: params.actorId,
        actor_role: params.actorRole,
        notes: params.notes || 'Confirmed physically vacant',
      });

      await this.recordCheckoutEvent({
        bookingId: booking.id,
        eventType: 'owner_confirmed_left',
        eventKey: `vacant_confirmed:${booking.id}:${nowIso}`,
        actorId: params.actorId,
        actorRole: params.actorRole,
      });

      await notificationService.cancelPendingJobsForBooking(
        booking.id,
        'Checkout completed and space confirmed vacant'
      );

      await this.dispatchNotification({
        bookingId: booking.id,
        recipientId: booking.customer_id,
        recipientRole: 'customer',
        eventType: 'CHECKOUT_COMPLETED',
        title: 'Checkout Completed — Thank You',
        message: `Departure for booking ${booking.booking_reference} has been confirmed. Your parking session is now closed.`,
        link: `/account/bookings/${booking.id}`,
        idempotencyKey: `cust_checkout_completed:${booking.id}`,
      });

      await this.dispatchNotification({
        bookingId: booking.id,
        recipientId: booking.provider_id,
        recipientRole: 'provider',
        eventType: 'SPACE_CONFIRMED_VACANT',
        title: `Space Confirmed Vacant (${booking.space?.identifier || 'Slot'})`,
        message: `Space availability has been restored after departure confirmation for booking ${booking.booking_reference}.`,
        link: '/host/bookings',
        idempotencyKey: `owner_space_vacant:${booking.id}`,
      });

      return {
        success: true,
        booking: updated || booking,
        overstayAmount: feeCalc.estimatedFee,
      };
    }

    // Action === 'still_parked' -> OVERSTAY_CONFIRMED, block space until vacancy confirmed
    const feeCalc = calculateOverstayFee({
      space,
      scheduledEndIso: booking.scheduled_end_at || booking.end_time,
      referenceTimeMs: Date.now(),
      graceMinutes: policy.overstay_grace_minutes,
      hourlyMultiplier: policy.overstay_hourly_multiplier,
    });

    const updated = await this.updateBookingOverstayState(
      booking.id,
      {
        checkout_status: 'OVERSTAY_CONFIRMED',
        occupancy_status: 'overstay_confirmed',
        gate_status: 'overstay',
        overstay_started_at: booking.overstay_started_at || nowIso,
        overstay_minutes: feeCalc.overdueMinutes,
        overstay_amount: feeCalc.estimatedFee,
      },
      {
        previousBooking: booking,
        actorId: params.actorId,
        actorRole: params.actorRole,
        reason: params.notes || 'Owner confirmed vehicle is still occupying the parking space',
        metadata: { signalSource: params.signalSource || 'owner_remote' },
      }
    );

    await this.recordOccupancyConfirmation({
      booking_id: booking.id,
      space_id: booking.space_id,
      signal_source: params.signalSource || 'owner_remote',
      signal_state: 'overstay',
      actor_id: params.actorId,
      actor_role: params.actorRole,
      notes: params.notes || 'Owner reported vehicle still parked past scheduled checkout',
    });

    await this.recordCheckoutEvent({
      bookingId: booking.id,
      eventType: 'owner_confirmed_overstay',
      eventKey: `overstay_confirmed:${booking.id}:${Math.floor(Date.now() / 60000)}`,
      actorId: params.actorId,
      actorRole: params.actorRole,
      payload: { notes: params.notes },
    });

    await this.dispatchNotification({
      bookingId: booking.id,
      recipientId: booking.customer_id,
      recipientRole: 'customer',
      eventType: 'OVERSTAY_CONFIRMED_ALERT',
      title: 'Action Required: Vehicle Reported Still Parked Past Checkout',
      message: `Your scheduled parking time has ended and the host reported the vehicle is still occupying the slot (${booking.space?.identifier || ''}). Please extend parking or move your vehicle and contact support/owner.`,
      link: `/account/bookings/${booking.id}`,
      actions: [
        { label: 'Extend Parking', action: 'extend' },
        { label: "I've Left", action: 'left' },
      ],
      idempotencyKey: `cust_overstay_confirmed:${booking.id}:${booking.end_time}`,
    });

    return {
      success: true,
      booking: updated || booking,
      overstayAmount: feeCalc.estimatedFee,
    };
  }

  // -------------------------------------------------------------
  // 6. SAFE EXTENSION QUOTING, INITIATION & SERVER-VERIFIED CONFIRMATION
  // -------------------------------------------------------------
  async evaluateExtensionEligibility(params: {
    bookingId: string;
    customerId: string;
    additionalMinutes: number;
  }): Promise<{
    eligible: boolean;
    reason?: string;
    booking?: Booking;
    space?: ParkingSpace;
    requestedEndTime?: string;
    pricing?: ExtensionPricingBreakdown;
  }> {
    const { bookingId, customerId, additionalMinutes } = params;

    if (!Number.isInteger(additionalMinutes) || additionalMinutes < MIN_EXTENSION_MINUTES || additionalMinutes > MAX_EXTENSION_MINUTES) {
      return {
        eligible: false,
        reason: `Extension duration must be between ${MIN_EXTENSION_MINUTES} and ${MAX_EXTENSION_MINUTES} minutes.`,
      };
    }

    const booking = await repository.getBookingById(bookingId);
    if (!booking) {
      return { eligible: false, reason: 'Booking not found.' };
    }
    if (booking.customer_id !== customerId) {
      return { eligible: false, reason: 'Unauthorized: You do not own this booking.' };
    }

    const blockedStatuses: BookingStatus[] = [
      'completed',
      'cancelled_by_customer',
      'cancelled_by_provider',
      'cancelled_by_admin',
      'expired',
      'payment_failed',
    ];
    if (blockedStatuses.includes(booking.status) || booking.checkout_status === 'CHECKOUT_COMPLETED') {
      return { eligible: false, reason: 'Cannot extend a completed or cancelled booking.' };
    }

    const space = await repository.getSpaceById(booking.space_id);
    if (!space || space.status !== 'approved' || !space.is_active) {
      return { eligible: false, reason: 'This parking listing is no longer active.' };
    }
    if (space.admin_availability_override === 'force_closed' || space.availability_status === 'closed') {
      return { eligible: false, reason: 'This listing is temporarily closed by the host/admin and cannot accept extensions.' };
    }

    const policy = await this.getOwnerOverstayPolicy(booking.provider_id);
    if (!policy.allow_extensions) {
      return { eligible: false, reason: 'The host has disabled automatic parking extensions for this space.' };
    }

    const prevEndMs = new Date(booking.end_time).getTime();
    const requestedEndIso = new Date(prevEndMs + additionalMinutes * 60_000).toISOString();

    // Verify availability engine strictly across the extension window [booking.end_time, requestedEndIso]
    // skipping self-overlap via excludingBookingId
    const avail = await availabilityRepo.evaluateSpace(
      booking.space_id,
      booking.end_time,
      requestedEndIso,
      {
        excludingCustomerId: customerId,
        excludingBookingId: booking.id,
        isExtensionWindow: true,
        enforceLeadTime: false,
      }
    );

    if (!avail.available) {
      return {
        eligible: false,
        reason:
          avail.reasonCode === 'BOOKED_CONFLICT'
            ? 'Cannot extend: Another driver already has a confirmed reservation immediately after your checkout time.'
            : avail.reasonCode === 'ACTIVE_HOLD_CONFLICT'
              ? 'Cannot extend: Another driver is currently reserving the upcoming slot.'
              : avail.customerMessage || 'Requested extension window conflicts with owner schedule or blocks.',
      };
    }

    const isAfterScheduledEnd = Date.now() > prevEndMs;
    const effectiveComm = await commissionService.resolveEffectiveCommissionForOwner(booking.provider_id);
    const pricing = calculateExtensionPricing({
      space,
      additionalMinutes,
      multiplier: isAfterScheduledEnd ? policy.overstay_hourly_multiplier : 1,
      commissionRate: effectiveComm.commissionPercentage / 100,
    });

    return {
      eligible: true,
      booking,
      space,
      requestedEndTime: requestedEndIso,
      pricing,
    };
  }

  async getExtensionById(extensionId: string): Promise<BookingExtension | null> {
    const store = getLocalStore();
    const cached = store.getBookingExtensionById(extensionId);
    if (cached) return cached;

    const supabase = await this.getAdminClient();
    if (supabase) {
      const { data } = await supabase
        .from('booking_extensions')
        .select('*')
        .eq('id', ensureValidUuid(extensionId))
        .maybeSingle();
      if (data) {
        const record = data as BookingExtension;
        store.saveBookingExtension(record);
        return record;
      }
    }
    return null;
  }

  async getExtensionsForBooking(
    bookingId: string,
    options?: { reconcilePending?: boolean }
  ): Promise<BookingExtension[]> {
    const store = getLocalStore();
    const validId = ensureValidUuid(bookingId);
    const byId = new Map<string, BookingExtension>();

    for (const ext of store.getExtensionsByBooking(bookingId)) {
      byId.set(ext.id, ext);
    }

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const { data } = await supabase
          .from('booking_extensions')
          .select('*')
          .eq('booking_id', validId)
          .order('created_at', { ascending: false });
        if (data && Array.isArray(data)) {
          for (const row of data) {
            const record = row as BookingExtension;
            byId.set(record.id, record);
            store.saveBookingExtension(record);
          }
        }
      } catch (e) {
        console.warn('[OverstayRepo] getExtensionsForBooking DB notice:', e);
      }
    }

    if (options?.reconcilePending) {
      const pendingList = Array.from(byId.values()).filter(
        (ext) =>
          ext.status === 'payment_pending' &&
          Boolean(ext.razorpay_order_id) &&
          !ext.razorpay_order_id!.startsWith('order_ext_')
      );

      for (const pending of pendingList) {
        const lookup = await fetchRazorpayOrderPayments({
          orderId: pending.razorpay_order_id!,
        });
        if (!lookup.ok) continue;

        const captured = lookup.payments.find(
          (p) => p.status === 'captured' || p.captured
        );
        if (captured) {
          const confirmed = await this.confirmExtensionPayment({
            extensionId: pending.id,
            paymentId: captured.id,
            orderId: captured.orderId || pending.razorpay_order_id!,
            verifiedByWebhook: true,
          });
          if (confirmed.success && confirmed.extension) {
            byId.set(confirmed.extension.id, confirmed.extension);
          }
          continue;
        }

        const hasOpenAttempt = lookup.payments.some(
          (p) => p.status === 'created' || p.status === 'authorized'
        );
        const failed = lookup.payments.find((p) => p.status === 'failed');
        const ageMs = Date.now() - new Date(pending.created_at).getTime();
        if (!hasOpenAttempt && failed && ageMs > 3 * 60_000) {
          const failRes = await this.failExtensionPayment({
            extensionId: pending.id,
            reason: failed.errorDescription || 'Payment failed on Razorpay gateway',
          });
          if (failRes.success && failRes.extension) {
            byId.set(failRes.extension.id, failRes.extension);
          }
        }
      }
    }

    return Array.from(byId.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  async getBookingStatusHistory(bookingId: string): Promise<BookingStatusHistoryEntry[]> {
    const store = getLocalStore();
    const validId = ensureValidUuid(bookingId);
    const byId = new Map<string, BookingStatusHistoryEntry>();

    for (const h of store.getBookingStatusHistory(bookingId)) {
      byId.set(h.id, h);
    }

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const { data } = await supabase
          .from('booking_status_history')
          .select('*')
          .eq('booking_id', validId)
          .order('created_at', { ascending: false })
          .limit(50);
        if (data && Array.isArray(data)) {
          const rows = data as BookingStatusHistoryEntry[];
          for (const row of rows) {
            byId.set(row.id, row);
          }
          store.upsertBookingStatusHistory(rows, false);
        }
      } catch (e) {
        console.warn('[OverstayRepo] getBookingStatusHistory DB notice:', e);
      }
    }

    return Array.from(byId.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  async getExtensionsForBookingIds(bookingIds: string[], limit = 300): Promise<BookingExtension[]> {
    if (!bookingIds || bookingIds.length === 0) return [];
    const idSet = new Set(bookingIds);
    const store = getLocalStore();
    const byId = new Map<string, BookingExtension>();

    for (const ext of store.getAllExtensions()) {
      if (idSet.has(ext.booking_id)) {
        byId.set(ext.id, ext);
      }
    }

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const validIds = Array.from(idSet).map((id) => ensureValidUuid(id)).slice(0, 200);
        const { data } = await supabase
          .from('booking_extensions')
          .select('*')
          .in('booking_id', validIds)
          .order('created_at', { ascending: false })
          .limit(limit);
        if (data && Array.isArray(data)) {
          for (const row of data) {
            const record = row as BookingExtension;
            byId.set(record.id, record);
            store.saveBookingExtension(record);
          }
        }
      } catch (e) {
        console.warn('[OverstayRepo] getExtensionsForBookingIds DB notice:', e);
      }
    }

    return Array.from(byId.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  async getAllExtensions(limit = 300): Promise<BookingExtension[]> {
    const store = getLocalStore();
    const byId = new Map<string, BookingExtension>();

    for (const ext of store.getAllExtensions()) {
      byId.set(ext.id, ext);
    }

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        const { data } = await supabase
          .from('booking_extensions')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(limit);
        if (data && Array.isArray(data)) {
          for (const row of data) {
            const record = row as BookingExtension;
            byId.set(record.id, record);
            store.saveBookingExtension(record);
          }
        }
      } catch (e) {
        console.warn('[OverstayRepo] getAllExtensions DB notice:', e);
      }
    }

    return Array.from(byId.values())
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, limit);
  }

  async initiateExtensionPayment(params: {
    bookingId: string;
    customerId: string;
    additionalMinutes: number;
    idempotencyKey?: string;
    requireGatewayOrder?: boolean;
  }): Promise<{
    success: boolean;
    extension?: BookingExtension;
    pricing?: ExtensionPricingBreakdown;
    razorpayOrderId?: string;
    razorpayConfigured?: boolean;
    keyId?: string;
    amountPaise?: number;
    currency?: string;
    error?: string;
  }> {
    const creds = getRazorpayServerCredentials();
    if (params.requireGatewayOrder && !creds.isConfigured) {
      return {
        success: false,
        razorpayConfigured: false,
        error:
          'Razorpay payment gateway credentials (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET) are not configured on this environment.',
      };
    }

    let idemKey =
      params.idempotencyKey ||
      `ext:${params.bookingId}:${params.additionalMinutes}:${Math.floor(Date.now() / 60000)}`;

    const store = getLocalStore();
    const supabase = await this.getAdminClient();
    let existingByIdem = store.getBookingExtensionByIdempotencyKey(idemKey);

    if (!existingByIdem && supabase) {
      const { data: existingDbExt } = await supabase
        .from('booking_extensions')
        .select('*')
        .eq('idempotency_key', idemKey)
        .maybeSingle();
      if (existingDbExt) {
        existingByIdem = existingDbExt as BookingExtension;
        store.saveBookingExtension(existingByIdem);
      }
    }

    if (existingByIdem) {
      const isFailedOrRejected =
        existingByIdem.status === 'payment_failed' || existingByIdem.status === 'rejected';
      const isMockOrderInLiveGatewayMode =
        creds.isConfigured &&
        Boolean(existingByIdem.razorpay_order_id?.startsWith('order_ext_'));

      if (!isFailedOrRejected && !isMockOrderInLiveGatewayMode) {
        return {
          success: true,
          extension: existingByIdem,
          razorpayOrderId: existingByIdem.razorpay_order_id || undefined,
          razorpayConfigured: creds.isConfigured,
          keyId: creds.keyId || undefined,
          amountPaise: Math.round(Number(existingByIdem.total_amount || 0) * 100),
          currency: 'INR',
        };
      }

      // Avoid PostgreSQL UNIQUE violation when retrying within the same minute after cancellation/failure
      idemKey = `${idemKey}:retry:${crypto.randomBytes(4).toString('hex')}`;
    }

    const eligibility = await this.evaluateExtensionEligibility(params);
    if (!eligibility.eligible || !eligibility.booking || !eligibility.space || !eligibility.pricing || !eligibility.requestedEndTime) {
      return { success: false, error: eligibility.reason || 'Extension unavailable.' };
    }

    const booking = eligibility.booking;
    const pricing = eligibility.pricing;
    const nowIso = new Date().toISOString();
    const extensionId = crypto.randomUUID();

    let razorpayOrderId: string;
    let amountPaise = Math.round(pricing.totalAmount * 100);
    let currency = 'INR';

    if (creds.isConfigured) {
      const orderRes = await createRazorpayOrder({
        amountInr: pricing.totalAmount,
        currency: 'INR',
        receipt: `ext_${booking.booking_reference}_${booking.extension_count || 0}`.slice(0, 40),
        notes: {
          payment_purpose: 'booking_extension',
          extension_id: extensionId,
          booking_id: booking.id,
          booking_reference: booking.booking_reference,
          additional_minutes: String(params.additionalMinutes),
        },
      });

      if (!orderRes.ok || !orderRes.orderId) {
        return {
          success: false,
          razorpayConfigured: true,
          error: orderRes.errorMessage || 'Failed to create Razorpay payment order for extension.',
        };
      }

      razorpayOrderId = orderRes.orderId;
      amountPaise = orderRes.amountPaise || amountPaise;
      currency = orderRes.currency || 'INR';
    } else {
      razorpayOrderId = `order_ext_${crypto.randomBytes(6).toString('hex')}`;
    }

    const ext: BookingExtension = {
      id: extensionId,
      booking_id: booking.id,
      space_id: booking.space_id,
      customer_id: params.customerId,
      additional_minutes: params.additionalMinutes,
      previous_end_time: booking.end_time,
      requested_end_time: eligibility.requestedEndTime,
      base_amount: pricing.baseAmount,
      platform_fee: pricing.platformFee,
      tax_amount: pricing.taxAmount,
      total_amount: pricing.totalAmount,
      provider_payout_amount: pricing.providerPayoutAmount,
      status: 'payment_pending',
      razorpay_order_id: razorpayOrderId,
      idempotency_key: idemKey,
      created_at: nowIso,
      updated_at: nowIso,
    };

    store.saveBookingExtension(ext);

    if (supabase) {
      try {
        await supabase.from('booking_extensions').insert({
          id: ext.id,
          booking_id: ensureValidUuid(ext.booking_id),
          space_id: ensureValidUuid(ext.space_id),
          customer_id: ensureValidUuid(ext.customer_id),
          additional_minutes: ext.additional_minutes,
          previous_end_time: ext.previous_end_time,
          requested_end_time: ext.requested_end_time,
          base_amount: ext.base_amount,
          platform_fee: ext.platform_fee,
          tax_amount: ext.tax_amount,
          total_amount: ext.total_amount,
          provider_payout_amount: ext.provider_payout_amount,
          status: ext.status,
          razorpay_order_id: ext.razorpay_order_id,
          idempotency_key: ext.idempotency_key,
        });

        if (creds.isConfigured) {
          await supabase.from('payment_orders').upsert(
            {
              id: crypto.randomUUID(),
              booking_id: ensureValidUuid(booking.id),
              razorpay_order_id: razorpayOrderId,
              amount: pricing.totalAmount,
              currency,
              status: 'created',
              receipt_number: `ext_${booking.booking_reference}`.slice(0, 40),
            },
            { onConflict: 'razorpay_order_id' }
          );
        }
      } catch (e) {
        console.warn('[OverstayRepo] initiateExtensionPayment DB notice:', e);
      }
    }

    await this.updateBookingOverstayState(
      booking.id,
      {
        checkout_status: 'EXTENSION_PAYMENT_PENDING',
        extension_requested_at: nowIso,
      },
      {
        previousBooking: booking,
        actorId: params.customerId,
        actorRole: 'customer',
        reason: `Customer requested +${params.additionalMinutes} min extension (₹${pricing.totalAmount})`,
        metadata: { extensionId: ext.id, razorpayOrderId },
      }
    );

    await this.dispatchNotification({
      bookingId: booking.id,
      recipientId: booking.provider_id,
      recipientRole: 'provider',
      eventType: 'EXTENSION_REQUEST_RECEIVED',
      title: `Extension Request (+${params.additionalMinutes} min)`,
      message: `Driver (${booking.customer_public_id || booking.booking_reference}) initiated a +${params.additionalMinutes} min extension payment for ${booking.space?.identifier || 'slot'}.`,
      link: '/host/bookings',
      idempotencyKey: `owner_ext_req:${ext.id}`,
    });

    return {
      success: true,
      extension: ext,
      pricing,
      razorpayOrderId,
      razorpayConfigured: creds.isConfigured,
      keyId: creds.keyId || undefined,
      amountPaise,
      currency,
    };
  }

  async confirmExtensionPayment(params: {
    extensionId: string;
    paymentId: string;
    orderId?: string;
    signature?: string;
    verifiedByWebhook?: boolean;
    requireRazorpayVerification?: boolean;
  }): Promise<{
    success: boolean;
    extension?: BookingExtension;
    booking?: Booking;
    error?: string;
  }> {
    const store = getLocalStore();
    const ext = await this.getExtensionById(params.extensionId);
    const supabase = await this.getAdminClient();

    if (!ext) {
      return { success: false, error: 'Extension request record not found.' };
    }

    // Idempotency: Already approved cleanly returns without duplicate charges or double time added
    if (ext.status === 'approved') {
      const booking = await repository.getBookingById(ext.booking_id);
      return { success: true, extension: ext, booking: booking || undefined };
    }

    const creds = getRazorpayServerCredentials();
    if (!params.verifiedByWebhook) {
      if (creds.keySecret || params.requireRazorpayVerification) {
        const orderId = params.orderId || ext.razorpay_order_id || '';
        if (!params.paymentId || !orderId || !params.signature) {
          return {
            success: false,
            error:
              'Payment verification incomplete: Razorpay order ID, payment ID, and cryptographic signature are required.',
          };
        }
        if (ext.razorpay_order_id && params.orderId && params.orderId !== ext.razorpay_order_id) {
          await this.failExtensionPayment({
            extensionId: ext.id,
            reason: 'Mismatched Razorpay order ID during extension verification',
          });
          return { success: false, error: 'Razorpay order ID mismatch. Extension payment rejected.' };
        }
        const sigCheck = verifyRazorpayPaymentSignature({
          orderId,
          paymentId: params.paymentId,
          signature: params.signature,
          secretOverride: creds.keySecret || undefined,
        });
        if (!sigCheck.valid) {
          await this.failExtensionPayment({
            extensionId: ext.id,
            reason: sigCheck.reason || 'Invalid Razorpay signature verification',
          });
          return { success: false, error: sigCheck.reason || 'Payment signature verification failed.' };
        }
      }
    } else if (ext.razorpay_order_id && params.orderId && params.orderId !== ext.razorpay_order_id) {
      return { success: false, error: 'Webhook order ID does not match pending extension order.' };
    }

    // Server-side API verification of payment status, order, and amount when Razorpay is configured
    const expectedExtPaise = inrToPaise(ext.total_amount);
    let extGatewayFeePaise: number | null = null;
    let extGatewayTaxPaise: number | null = null;
    if (!params.verifiedByWebhook && (creds.isConfigured || params.requireRazorpayVerification || process.env.NODE_ENV === 'production')) {
      const verifiedExtPay = await marketplacePaymentService.verifyRazorpayCapturedPayment({
        bookingId: ext.booking_id,
        expectedOrderId: params.orderId || ext.razorpay_order_id || undefined,
        paymentId: params.paymentId,
        expectedAmountPaise: expectedExtPaise,
      });
      if (!verifiedExtPay.valid) {
        await this.failExtensionPayment({
          extensionId: ext.id,
          reason: verifiedExtPay.reason || 'Razorpay captured payment verification failed',
        });
        return { success: false, error: verifiedExtPay.reason || 'Extension payment verification failed.' };
      }
      extGatewayFeePaise = verifiedExtPay.gatewayFeePaise ?? null;
      extGatewayTaxPaise = verifiedExtPay.gatewayTaxPaise ?? null;
    }

    // Concurrency-locked re-verification before applying extension to booking end_time!
    return withSpaceConcurrencyLock(ext.space_id, async () => {
      const booking = await repository.getBookingById(ext.booking_id);
      if (!booking) {
        return { success: false, error: 'Booking record not found.' };
      }

      const recheck = await availabilityRepo.evaluateSpace(
        ext!.space_id,
        booking.end_time,
        ext!.requested_end_time,
        {
          excludingCustomerId: booking.customer_id,
          excludingBookingId: booking.id,
          isExtensionWindow: true,
          enforceLeadTime: false,
        }
      );

      if (!recheck.available) {
        await this.failExtensionPayment({
          extensionId: ext!.id,
          reason: recheck.customerMessage || 'Conflict detected before final extension confirmation',
        });
        return {
          success: false,
          error:
            recheck.customerMessage ||
            'Another conflict occurred before payment completed. Extension rejected cleanly.',
        };
      }

      const nowIso = new Date().toISOString();
      const approvedExt: BookingExtension = {
        ...ext!,
        status: 'approved',
        razorpay_payment_id: params.paymentId,
        razorpay_order_id: params.orderId || ext!.razorpay_order_id,
        razorpay_signature: params.signature || null,
        updated_at: nowIso,
      };
      store.saveBookingExtension(approvedExt, true);

      if (supabase) {
        try {
          await supabase
            .from('booking_extensions')
            .update({
              status: 'approved',
              razorpay_payment_id: approvedExt.razorpay_payment_id,
              razorpay_order_id: approvedExt.razorpay_order_id,
              razorpay_signature: approvedExt.razorpay_signature,
              updated_at: nowIso,
            })
            .eq('id', ensureValidUuid(approvedExt.id));
          if (approvedExt.razorpay_order_id) {
            await supabase
              .from('payment_orders')
              .update({ status: 'captured' })
              .eq('razorpay_order_id', approvedExt.razorpay_order_id);
          }
        } catch (e) {
          console.warn('[OverstayRepo] confirmExtensionPayment DB update notice:', e);
        }
      }

      const updatedHours =
        Math.round(((booking.total_hours || 1) + ext!.additional_minutes / 60) * 100) / 100;

      const updatedBooking = await this.updateBookingOverstayState(
        booking.id,
        {
          end_time: ext!.requested_end_time,
          scheduled_end_at: ext!.requested_end_time,
          total_hours: updatedHours,
          base_amount: Math.round((booking.base_amount + ext!.base_amount) * 100) / 100,
          platform_fee: Math.round((booking.platform_fee + ext!.platform_fee) * 100) / 100,
          tax_amount: Math.round((booking.tax_amount + ext!.tax_amount) * 100) / 100,
          total_amount: Math.round((booking.total_amount + ext!.total_amount) * 100) / 100,
          provider_payout_amount:
            Math.round((booking.provider_payout_amount + ext!.provider_payout_amount) * 100) / 100,
          checkout_status: 'EXTENDED',
          occupancy_status: booking.status === 'active' ? 'occupied' : booking.occupancy_status || 'reserved',
          customer_response_status: 'extended',
          customer_response_at: nowIso,
          extension_approved_at: nowIso,
          extension_count: (booking.extension_count || 0) + 1,
          grace_period_ends_at: null,
          overstay_started_at: null,
          checkout_reminder_sent_at: null,
          checkout_due_notice_sent_at: null,
          gate_status: booking.status === 'active' ? 'checked_in' : 'booked',
        },
        {
          previousBooking: booking,
          actorId: booking.customer_id,
          actorRole: 'customer',
          reason: `Extension +${ext!.additional_minutes} min verified (payment ${params.paymentId})`,
          metadata: { extensionId: approvedExt.id, newEndTime: ext!.requested_end_time },
        }
      );

      // Record double-entry ledger entries for extension payment
      await repository.recordLedgerEntry({
        booking_id: booking.id,
        entry_type: 'CUSTOMER_PAYMENT',
        debit_account: 'GATEWAY_ESCROW',
        credit_account: 'PLATFORM_UNEARNED',
        amount: ext!.total_amount,
        currency: 'INR',
        description: `Parking extension (+${ext!.additional_minutes}m) payment for ${booking.booking_reference}`,
        reference_id: params.paymentId,
      });

      const extCommission = Math.round((ext!.platform_fee + ext!.tax_amount) * 100) / 100;
      if (extCommission > 0) {
        await repository.recordLedgerEntry({
          booking_id: booking.id,
          entry_type: 'PLATFORM_COMMISSION',
          debit_account: 'PLATFORM_UNEARNED',
          credit_account: 'PLATFORM_REVENUE',
          amount: extCommission,
          currency: 'INR',
          description: `Admin platform commission (+tax) for extension on ${booking.booking_reference}`,
          reference_id: approvedExt.id,
        });
      }

      await repository.recordLedgerEntry({
        booking_id: booking.id,
        entry_type: 'PROVIDER_PAYABLE',
        debit_account: 'PLATFORM_UNEARNED',
        credit_account: `PROVIDER_ESCROW:${booking.provider_id}`,
        amount: ext!.provider_payout_amount,
        currency: 'INR',
        description: `Host extension payout for ${booking.booking_reference}`,
        reference_id: approvedExt.id,
      });

      // Record ledger & held Razorpay Route transfer for extension payment
      const extPct =
        booking.commission_percentage ??
        (await commissionService.resolveEffectiveCommissionForOwner(booking.provider_id)).commissionPercentage;
      await marketplacePaymentService.recordMarketplacePaymentAndCreateTransfer({
        booking: updatedBooking || booking,
        extensionId: approvedExt.id,
        razorpayOrderId: approvedExt.razorpay_order_id || `order_ext_${approvedExt.id.slice(0, 8)}`,
        razorpayPaymentId: params.paymentId,
        grossAmountPaise: expectedExtPaise,
        commissionPercentage: extPct,
        gatewayFeePaise: extGatewayFeePaise,
        gatewayTaxPaise: extGatewayTaxPaise,
        entryKind: 'extension_payment',
      });

      // Invalidate previous checkout jobs & schedule updated reminders for the extended end_time
      const policyAfterExt = await this.getOwnerOverstayPolicy(booking.provider_id);
      if (updatedBooking) {
        await notificationService.scheduleCheckoutJobsForBooking(
          updatedBooking,
          policyAfterExt.overstay_grace_minutes
        );
      }

      await this.dispatchNotification({
        bookingId: booking.id,
        recipientId: booking.customer_id,
        recipientRole: 'customer',
        eventType: 'EXTENSION_CONFIRMED',
        title: `Parking Extended Until ${formatUtcForParkingTimezone(ext!.requested_end_time)}`,
        message: `Payment of ₹${ext!.total_amount.toFixed(2)} confirmed. Your checkout time is now ${formatUtcForParkingTimezone(ext!.requested_end_time)}.`,
        link: `/account/bookings/${booking.id}`,
        idempotencyKey: `cust_ext_ok:${approvedExt.id}`,
      });

      await this.dispatchNotification({
        bookingId: booking.id,
        recipientId: booking.provider_id,
        recipientRole: 'provider',
        eventType: 'EXTENSION_PAYMENT_CONFIRMED',
        title: `Extension Confirmed (+${ext!.additional_minutes} min)`,
        message: `Driver (${booking.customer_public_id || booking.booking_reference}) paid ₹${ext!.total_amount.toFixed(2)} to extend checkout until ${formatUtcForParkingTimezone(ext!.requested_end_time)}.`,
        link: '/host/bookings',
        idempotencyKey: `owner_ext_ok:${approvedExt.id}`,
      });

      return {
        success: true,
        extension: approvedExt,
        booking: updatedBooking || booking,
      };
    });
  }

  async failExtensionPayment(params: {
    extensionId: string;
    reason: string;
  }): Promise<{ success: boolean; extension?: BookingExtension }> {
    const store = getLocalStore();
    const ext = await this.getExtensionById(params.extensionId);
    if (!ext || ext.status === 'approved') {
      return { success: false };
    }

    const nowIso = new Date().toISOString();
    const failedExt: BookingExtension = {
      ...ext,
      status: 'payment_failed',
      rejection_reason: params.reason,
      updated_at: nowIso,
    };
    store.saveBookingExtension(failedExt, true);

    const supabase = await this.getAdminClient();
    if (supabase) {
      try {
        await supabase
          .from('booking_extensions')
          .update({
            status: 'payment_failed',
            rejection_reason: params.reason,
            updated_at: nowIso,
          })
          .eq('id', ensureValidUuid(ext.id));
      } catch (e) {
        console.warn('[OverstayRepo] failExtensionPayment DB notice:', e);
      }
    }

    // Restore booking checkout_status cleanly without extending end_time!
    const booking = await repository.getBookingById(ext.booking_id);
    if (booking) {
      const prevEndMs = new Date(booking.end_time).getTime();
      const restoredStatus: CheckoutLifecycleStatus =
        Date.now() > prevEndMs
          ? booking.overstay_started_at
            ? 'OVERDUE_UNCONFIRMED'
            : 'BOOKING_TIME_COMPLETED'
          : booking.status === 'active'
            ? 'CHECKED_IN'
            : 'CONFIRMED';

      await this.updateBookingOverstayState(
        booking.id,
        { checkout_status: restoredStatus },
        {
          previousBooking: booking,
          actorRole: 'system',
          reason: `Extension payment failed: ${params.reason}`,
          metadata: { extensionId: ext.id },
        }
      );

      await this.dispatchNotification({
        bookingId: booking.id,
        recipientId: booking.customer_id,
        recipientRole: 'customer',
        eventType: 'EXTENSION_PAYMENT_FAILED',
        title: 'Parking Extension Payment Failed',
        message: `Your extension payment for ${booking.booking_reference} was not completed (${params.reason}). Your scheduled checkout remains ${formatUtcForParkingTimezone(booking.end_time)}.`,
        link: `/account/bookings/${booking.id}`,
        idempotencyKey: `cust_ext_fail:${ext.id}`,
      });
    }

    return { success: true, extension: failedExt };
  }

  // -------------------------------------------------------------
  // 7. ADMIN OVERSTAY & DISPUTE INTERVENTION (WITH FULL AUDIT)
  // -------------------------------------------------------------
  async adminResolveBookingLifecycle(params: {
    bookingId: string;
    adminId: string;
    adminEmail: string;
    newStatus?: BookingStatus;
    newCheckoutStatus: CheckoutLifecycleStatus;
    newOccupancyStatus: OccupancyStatus;
    reason: string;
    evidenceNote?: string;
  }): Promise<{ success: boolean; booking?: Booking; error?: string }> {
    if (!params.reason || params.reason.trim().length < 5) {
      return { success: false, error: 'Audit reason (minimum 5 characters) is mandatory.' };
    }

    const booking = await repository.getBookingById(params.bookingId);
    if (!booking) {
      return { success: false, error: 'Booking not found.' };
    }

    const nowIso = new Date().toISOString();
    const resolvedStatus =
      params.newStatus ||
      (params.newCheckoutStatus === 'CHECKOUT_COMPLETED'
        ? 'completed'
        : params.newCheckoutStatus === 'DISPUTED'
          ? 'disputed'
          : booking.status);

    const updated = await this.updateBookingOverstayState(
      booking.id,
      {
        status: resolvedStatus,
        checkout_status: params.newCheckoutStatus,
        occupancy_status: params.newOccupancyStatus,
        departure_confirmed_at:
          params.newOccupancyStatus === 'vacant_confirmed' ? nowIso : booking.departure_confirmed_at,
        departure_confirmed_by:
          params.newOccupancyStatus === 'vacant_confirmed' ? params.adminId : booking.departure_confirmed_by,
        check_out_at:
          params.newCheckoutStatus === 'CHECKOUT_COMPLETED' ? nowIso : booking.check_out_at,
        gate_status:
          params.newOccupancyStatus === 'vacant_confirmed'
            ? 'checked_out'
            : params.newOccupancyStatus === 'overstay_confirmed'
              ? 'overstay'
              : booking.gate_status,
      },
      {
        previousBooking: booking,
        actorId: params.adminId,
        actorRole: 'admin',
        reason: `${params.reason.trim()}${params.evidenceNote ? ` | Evidence: ${params.evidenceNote.trim()}` : ''}`,
      }
    );

    if (resolvedStatus === 'completed' && updated) {
      await marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
        booking: updated,
        actorId: params.adminId,
        actorRole: 'admin',
        verificationSource: 'admin_force_complete',
      });
    }

    if (params.newOccupancyStatus === 'vacant_confirmed' || params.newOccupancyStatus === 'overstay_confirmed') {
      await this.recordOccupancyConfirmation({
        booking_id: booking.id,
        space_id: booking.space_id,
        signal_source: 'admin_override',
        signal_state: params.newOccupancyStatus === 'vacant_confirmed' ? 'vacant' : 'overstay',
        actor_id: params.adminId,
        actor_role: 'admin',
        notes: params.reason.trim(),
      });
    }

    await repository.recordAuditLog({
      operator_email: params.adminEmail,
      action: 'ADMIN_OVERSTAY_INTERVENTION',
      category: 'booking',
      target_id: booking.id,
      target_name: booking.booking_reference,
      details: `Changed checkout_status ${booking.checkout_status || booking.status} -> ${params.newCheckoutStatus}, occupancy ${booking.occupancy_status || 'reserved'} -> ${params.newOccupancyStatus}. Reason: ${params.reason.trim()}`,
    });

    return { success: true, booking: updated || booking };
  }

  // -------------------------------------------------------------
  // 8. BACKGROUND SCHEDULED JOB RECONCILIATION (IDEMPOTENT)
  // -------------------------------------------------------------
  async dispatchPreArrivalNotificationIfDue(
    b: Booking,
    referenceNowMs: number = Date.now(),
    pushTransport?: FcmTransportFn
  ): Promise<boolean> {
    if (!isPreArrivalReminderDue(b, referenceNowMs)) {
      return false;
    }

    const eventKey = `pre_arrival_notif_15m:${b.id}:${b.start_time}`;
    const recorded = await this.recordCheckoutEvent({
      bookingId: b.id,
      eventType: 'pre_arrival_15m',
      eventKey,
      actorRole: 'system',
      payload: { startTime: b.start_time, endTime: b.end_time },
    });
    if (!recorded) return false;

    await this.dispatchNotification({
      bookingId: b.id,
      recipientId: b.customer_id,
      recipientRole: 'customer',
      channel: 'push',
      eventType: 'PRE_ARRIVAL_REMINDER_15M',
      title: 'Parking Starts in 15 Minutes',
      message: `Your booking ${b.booking_reference} at ${b.space?.title || 'ParkBnB Space'} begins at ${formatUtcForParkingTimezone(b.start_time)}. Remember to check in within your booked window before ${formatUtcForParkingTimezone(b.end_time)}.`,
      link: `/account/bookings/${b.id}`,
      idempotencyKey: eventKey,
      pushTransport,
    });

    return true;
  }

  async expireUncheckedInBooking(
    b: Booking,
    referenceNowMs: number = Date.now(),
    pushTransport?: FcmTransportFn
  ): Promise<boolean> {
    if (!isUncheckedInExpiredBooking(b, referenceNowMs)) {
      return false;
    }

    const nowIso = new Date(referenceNowMs).toISOString();
    const eventKey = `auto_expire_no_checkin:${b.id}:${b.end_time}`;
    const recorded = await this.recordCheckoutEvent({
      bookingId: b.id,
      eventType: 'booking_expired_no_checkin',
      eventKey,
      actorRole: 'system',
      payload: { expiredAt: nowIso, endTime: b.end_time },
    });
    if (!recorded) {
      // Ensure local/DB state matches expired even if event key was already recorded
      if (b.status === 'confirmed') {
        await this.updateBookingOverstayState(b.id, {
          status: 'expired',
          booking_state: 'cancelled',
          checkout_status: 'CANCELLED',
          occupancy_status: 'vacant_confirmed',
          gate_status: 'checked_out',
          departure_confirmed_at: b.departure_confirmed_at || nowIso,
        });
      }
      return false;
    }

    await this.updateBookingOverstayState(
      b.id,
      {
        status: 'expired',
        booking_state: 'cancelled',
        checkout_due_notice_sent_at: b.checkout_due_notice_sent_at || nowIso,
        checkout_status: 'CANCELLED',
        occupancy_status: 'vacant_confirmed',
        departure_confirmed_at: nowIso,
        gate_status: 'checked_out',
      },
      {
        previousBooking: b,
        actorRole: 'system',
        reason: 'Booked parking window ended without check-in — reservation automatically expired',
      }
    );

    await this.dispatchNotification({
      bookingId: b.id,
      recipientId: b.customer_id,
      recipientRole: 'customer',
      channel: 'push',
      eventType: 'BOOKING_EXPIRED',
      title: 'Reservation Expired — Check-In Window Closed',
      message: `Your reservation ${b.booking_reference} ended at ${formatUtcForParkingTimezone(b.end_time)} without check-in and has expired automatically. Check-in is no longer available.`,
      link: `/account/bookings/${b.id}`,
      idempotencyKey: `cust_${eventKey}`,
      pushTransport,
    });

    await this.dispatchNotification({
      bookingId: b.id,
      recipientId: b.provider_id,
      recipientRole: 'provider',
      channel: 'push',
      eventType: 'SPACE_VACANCY_CONFIRMED',
      title: `Reservation Expired (No Check-In) — Spot Free (${b.space?.identifier || 'Slot'})`,
      message: `Booking ${b.booking_reference} ended at ${formatUtcForParkingTimezone(b.end_time)} without driver check-in and expired automatically. Your space is open for new bookings.`,
      link: '/host/bookings',
      idempotencyKey: `owner_${eventKey}`,
      pushTransport,
    });

    await notificationService.cancelPendingJobsForBooking(b.id, 'Reservation expired without check-in');

    await repository.recordAuditLog({
      operator_email: 'system@parkbnb.in',
      action: 'RESERVATION_AUTO_EXPIRED',
      category: 'booking',
      target_id: b.id,
      target_name: b.booking_reference,
      details: `Booking ${b.booking_reference} expired automatically after end_time (${b.end_time}) elapsed without check-in.`,
    });

    return true;
  }

  async runCheckoutAndOverstayReconciliation(
    referenceNowMs: number = Date.now(),
    pushTransport?: FcmTransportFn
  ): Promise<{
    scannedBookings: number;
    preArrivalRemindersSent: number;
    reminders10mSent: number;
    checkoutDueSent: number;
    expiredNoShows: number;
    markedOverdue: number;
    expiredHoldsCleaned: number;
    retriedNotifications: number;
    errors: string[];
  }> {
    const errors: string[] = [];
    let preArrivalRemindersSent = 0;
    let reminders10mSent = 0;
    let checkoutDueSent = 0;
    let expiredNoShows = 0;
    let markedOverdue = 0;

    // Step 1: Cleanup expired 10-min holds & OTPs
    let expiredHoldsCleaned = 0;
    try {
      const cleaned = await repository.cleanupExpiredHoldsAndOtps();
      expiredHoldsCleaned = cleaned.expiredHolds;
    } catch (err: any) {
      errors.push(`Hold cleanup error: ${err?.message || 'unknown'}`);
    }

    // Step 2: Scan all confirmed, active, or unresolved bookings
    const allBookings = await repository.getAllBookings(500);
    const activeSet = allBookings.filter(
      (b) =>
        (b.status === 'confirmed' || b.status === 'active' || b.status === 'disputed') &&
        b.occupancy_status !== 'vacant_confirmed' &&
        b.checkout_status !== 'CHECKOUT_COMPLETED'
    );

    const nowIso = new Date(referenceNowMs).toISOString();

    for (const b of activeSet) {
      try {
        const startMs = new Date(b.start_time).getTime();
        const endMs = new Date(b.end_time).getTime();
        if (isNaN(endMs)) continue;

        const isCheckedIn =
          b.status === 'active' ||
          Boolean(b.check_in_at) ||
          b.checkout_status === 'CHECKED_IN';

        const isExplicitOverstayOrDispute =
          b.status === 'disputed' ||
          b.checkout_status === 'DISPUTED' ||
          b.checkout_status === 'OVERSTAY_CONFIRMED' ||
          b.occupancy_status === 'overstay_confirmed';

        // 0. 15 minutes BEFORE scheduled start_time -> send pre-arrival reminder push/inbox notification
        if (!isCheckedIn && !isNaN(startMs)) {
          const sentPreArrival = await this.dispatchPreArrivalNotificationIfDue(
            b,
            referenceNowMs,
            pushTransport
          );
          if (sentPreArrival) {
            preArrivalRemindersSent++;
          }
        }

        const policy = await this.getOwnerOverstayPolicy(b.provider_id);
        const fifteenMinBeforeMs = endMs - 15 * 60_000;

        // A. 15 minutes BEFORE scheduled checkout (checked-in / active sessions) -> send reminder with Pay & Extend option
        if (
          isCheckedIn &&
          referenceNowMs >= fifteenMinBeforeMs &&
          referenceNowMs < endMs &&
          !b.checkout_reminder_sent_at &&
          b.customer_response_status !== 'left' &&
          b.customer_response_status !== 'leaving'
        ) {
          const eventKey = `reminder_15m:${b.id}:${b.end_time}`;
          const recorded = await this.recordCheckoutEvent({
            bookingId: b.id,
            eventType: 'reminder_15m',
            eventKey,
            actorRole: 'system',
          });

          if (recorded) {
            await this.updateBookingOverstayState(
              b.id,
              {
                checkout_reminder_sent_at: nowIso,
                checkout_status: 'CHECKOUT_REMINDER_SENT',
              },
              {
                previousBooking: b,
                actorRole: 'system',
                reason: 'Automated 15-minute pre-checkout reminder dispatched',
              }
            );

            await this.dispatchNotification({
              bookingId: b.id,
              recipientId: b.customer_id,
              recipientRole: 'customer',
              channel: 'push',
              eventType: 'CHECKOUT_REMINDER_15M',
              title: '15 Minutes Left in Your ParkBnB Session',
              message: `Your parking at ${b.space?.title || 'ParkBnB Space'} (${b.space?.identifier || ''}) ends at ${formatUtcForParkingTimezone(b.end_time)}. Need extra time? Pay & extend now — otherwise it will auto-checkout when your time finishes.`,
              link: `/account/bookings/${b.id}`,
              actions: [
                { label: 'Pay & Extend Time', action: 'extend' },
                { label: "I'm Leaving", action: 'leaving' },
              ],
              idempotencyKey: eventKey,
              pushTransport,
            });

            await this.dispatchNotification({
              bookingId: b.id,
              recipientId: b.provider_id,
              recipientRole: 'provider',
              channel: 'push',
              eventType: 'OWNER_UPCOMING_CHECKOUT',
              title: `Upcoming Checkout in 15m (${b.space?.identifier || 'Slot'})`,
              message: `Driver (${b.customer_public_id || b.booking_reference}) is scheduled to finish at ${formatUtcForParkingTimezone(b.end_time)}.`,
              link: '/host/bookings',
              idempotencyKey: `owner_rem_15m:${b.id}:${b.end_time}`,
              pushTransport,
            });

            await notificationService.completeMatchingCheckoutJob(b.id, 'reminder_15m');
            await notificationService.completeMatchingCheckoutJob(b.id, 'reminder_10m');
            reminders10mSent++;
          }
          continue;
        }

        // B. Scheduled end_time finished -> Expire unchecked-in reservations OR Auto-Checkout checked-in sessions
        if (referenceNowMs >= endMs && !isExplicitOverstayOrDispute) {
          if (isUncheckedInExpiredBooking(b, referenceNowMs)) {
            const didExpire = await this.expireUncheckedInBooking(
              b,
              referenceNowMs,
              pushTransport
            );
            if (didExpire) {
              expiredNoShows++;
            }
            continue;
          }

          const eventKey = `auto_checkout:${b.id}:${b.end_time}`;
          const recorded = await this.recordCheckoutEvent({
            bookingId: b.id,
            eventType: 'checkout_completed',
            eventKey,
            actorRole: 'system',
            payload: { autoCheckout: true, completedAt: nowIso },
          });

          if (recorded) {
            const completedBooking = await this.updateBookingOverstayState(
              b.id,
              {
                status: 'completed',
                booking_state: 'completed',
                checkout_due_notice_sent_at: b.checkout_due_notice_sent_at || nowIso,
                checkout_status: 'CHECKOUT_COMPLETED',
                occupancy_status: 'vacant_confirmed',
                check_out_at: b.check_out_at || b.end_time,
                departure_confirmed_at: nowIso,
                gate_status: 'checked_out',
              },
              {
                previousBooking: b,
                actorRole: 'system',
                reason: 'Scheduled booking time ended — automatic checkout completed and space released',
              }
            );

            if (completedBooking?.status === 'completed') {
              await marketplacePaymentService.releaseOwnerTransferOnBookingCompletion({
                booking: completedBooking,
                actorId: null,
                actorRole: 'system',
                verificationSource: 'auto_checkout_cron',
              });
            }

            await this.dispatchNotification({
              bookingId: b.id,
              recipientId: b.customer_id,
              recipientRole: 'customer',
              channel: 'push',
              eventType: 'CHECKOUT_COMPLETED',
              title: 'Parking Time Ended — Auto Checked Out',
              message: `Your session ${b.booking_reference} ended at ${formatUtcForParkingTimezone(b.end_time)} and was automatically checked out. Thank you for parking with ParkBnB!`,
              link: `/account/bookings/${b.id}`,
              idempotencyKey: `cust_${eventKey}`,
              pushTransport,
            });

            await this.dispatchNotification({
              bookingId: b.id,
              recipientId: b.provider_id,
              recipientRole: 'provider',
              channel: 'push',
              eventType: 'SPACE_VACANCY_CONFIRMED',
              title: `Auto Checkout Complete — Spot Free (${b.space?.identifier || 'Slot'})`,
              message: `Booking ${b.booking_reference} finished at ${formatUtcForParkingTimezone(b.end_time)} and auto-checked out. Your space is now free for upcoming bookings.`,
              link: '/host/bookings',
              idempotencyKey: `owner_${eventKey}`,
              pushTransport,
            });

            await notificationService.completeMatchingCheckoutJob(b.id, 'checkout_due');
            await notificationService.completeMatchingCheckoutJob(b.id, 'grace_expired_overdue');
            checkoutDueSent++;
          }
          continue;
        }
      } catch (err: any) {
        errors.push(`Booking ${b.id} reconciliation error: ${err?.message || 'unknown'}`);
      }
    }

    // Step 3: Retry failed FCM push deliveries
    const retryRes = await this.retryFailedNotifications(pushTransport);

    return {
      scannedBookings: activeSet.length,
      preArrivalRemindersSent,
      reminders10mSent,
      checkoutDueSent,
      expiredNoShows,
      markedOverdue,
      expiredHoldsCleaned,
      retriedNotifications: retryRes.retried,
      errors,
    };
  }
}

export const overstayRepo = new OverstayRepository();
