import crypto from 'crypto';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { ensureValidUuid } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import {
  Booking,
  NotificationDelivery,
  NotificationDevice,
  NotificationJob,
  NotificationPlatform,
  NotificationPreferencesRecord,
  NotificationRecord,
} from '@/types/database';
import { FcmTransportFn, sendFcmV1PushMessage } from './fcm-v1';
import { realtimeBus } from '@/lib/realtime/event-bus';

export interface SendNotificationInput {
  userId: string;
  recipientRole: 'customer' | 'provider' | 'admin';
  eventType: string;
  title: string;
  message: string;
  bookingId?: string | null;
  link?: string | null;
  actions?: Array<{ label: string; action: string }> | null;
  metadata?: Record<string, unknown> | null;
  idempotencyKey?: string | null;
  jobId?: string | null;
  pushTransport?: FcmTransportFn;
  skipPush?: boolean;
  skipInApp?: boolean;
}

class NotificationService {
  private lastRetentionCleanupAt = 0;

  private isLivePostgres(): boolean {
    return getSupabaseConfigStatus().isConfigured && process.env.NODE_ENV !== 'test';
  }

  private getAdminClient() {
    if (!this.isLivePostgres()) return null;
    return getSupabaseServiceRoleClient();
  }

  private isMissingTableError(err: any): boolean {
    const code = err?.code || '';
    const msg = String(err?.message || '').toLowerCase();
    return code === 'PGRST205' || code === '42P01' || msg.includes('schema cache') || msg.includes('does not exist');
  }

  // -------------------------------------------------------------
  // 1. DEVICE REGISTRATION, REFRESH & REVOCATION
  // -------------------------------------------------------------
  async registerDeviceToken(params: {
    userId: string;
    fcmToken: string;
    platform?: NotificationPlatform;
    deviceName?: string | null;
    userAgent?: string | null;
  }): Promise<{ success: boolean; device?: NotificationDevice; error?: string }> {
    const cleanToken = (params.fcmToken || '').trim();
    if (cleanToken.length < 10) {
      return { success: false, error: 'Invalid FCM registration token.' };
    }

    const nowIso = new Date().toISOString();
    const store = getLocalStore();
    const validUserId = ensureValidUuid(params.userId);
    const existingList = store.getNotificationDevicesForUser(params.userId, false);
    const existing = existingList.find((d) => d.fcm_token === cleanToken);

    const device: NotificationDevice = {
      id: existing?.id || crypto.randomUUID(),
      user_id: params.userId,
      fcm_token: cleanToken,
      platform: params.platform || 'web',
      device_name: params.deviceName?.trim() || existing?.device_name || 'Web Browser',
      user_agent: params.userAgent?.slice(0, 240) || existing?.user_agent || null,
      is_active: true,
      last_seen_at: nowIso,
      revoked_at: null,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    };

    store.upsertNotificationDevice(device);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('notification_devices')
          .upsert(
            {
              id: device.id,
              user_id: validUserId,
              fcm_token: device.fcm_token,
              platform: device.platform,
              device_name: device.device_name,
              user_agent: device.user_agent,
              is_active: true,
              last_seen_at: nowIso,
              revoked_at: null,
              updated_at: nowIso,
            },
            { onConflict: 'fcm_token' }
          )
          .select()
          .single();

        if (!error && data) {
          const dbDevice = data as NotificationDevice;
          store.upsertNotificationDevice(dbDevice);
          return { success: true, device: dbDevice };
        }
        if (error && !this.isMissingTableError(error)) {
          return { success: false, error: error.message };
        }
      } catch (err: any) {
        console.warn('[NotificationService] registerDeviceToken notice:', err?.message);
      }
    }

    return { success: true, device };
  }

  async revokeDeviceToken(params: {
    userId: string;
    fcmToken?: string;
    deviceId?: string;
  }): Promise<{ success: boolean }> {
    const target = (params.deviceId || params.fcmToken || '').trim();
    if (!target) return { success: false };

    const store = getLocalStore();
    const validUserId = ensureValidUuid(params.userId);
    store.deactivateNotificationDeviceForUser(params.userId, target);
    store.deactivateNotificationDeviceForUser(validUserId, target);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const nowIso = new Date().toISOString();
        let query = supabase
          .from('notification_devices')
          .update({ is_active: false, revoked_at: nowIso, updated_at: nowIso })
          .eq('user_id', validUserId);

        if (params.deviceId) {
          query = query.eq('id', ensureValidUuid(params.deviceId));
        } else if (params.fcmToken) {
          query = query.eq('fcm_token', params.fcmToken.trim());
        }

        await query;
      } catch (err: any) {
        console.warn('[NotificationService] revokeDeviceToken notice:', err?.message);
      }
    }

    return { success: true };
  }

  async getUserDevices(userId: string, activeOnly = false): Promise<NotificationDevice[]> {
    const validUserId = ensureValidUuid(userId);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        let query = supabase
          .from('notification_devices')
          .select('*')
          .eq('user_id', validUserId)
          .order('last_seen_at', { ascending: false });

        if (activeOnly) {
          query = query.eq('is_active', true);
        }

        const { data, error } = await query;
        if (!error && data) {
          return data as NotificationDevice[];
        }
      } catch (err: any) {
        console.warn('[NotificationService] getUserDevices notice:', err?.message);
      }
    }

    const store = getLocalStore();
    const list = store.getNotificationDevicesForUser(userId, activeOnly);
    if (list.length === 0 && validUserId !== userId) {
      return store.getNotificationDevicesForUser(validUserId, activeOnly);
    }
    return list;
  }

  async getUserDevicesForClient(userId: string, activeOnly = false): Promise<NotificationDevice[]> {
    const devices = await this.getUserDevices(userId, activeOnly);
    return devices.map((d) => this.redactDeviceToken(d));
  }

  redactDeviceToken(device: NotificationDevice): NotificationDevice {
    return {
      ...device,
      fcm_token: 'protected',
    };
  }

  // -------------------------------------------------------------
  // 2. PREFERENCES (FIREBASE PUSH + IN-APP ONLY)
  // -------------------------------------------------------------
  async getPreferences(userId: string): Promise<NotificationPreferencesRecord> {
    const validUserId = ensureValidUuid(userId);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('notification_preferences')
          .select('*')
          .eq('user_id', validUserId)
          .maybeSingle();

        if (!error && data) {
          return data as NotificationPreferencesRecord;
        }
      } catch {}
    }

    return getLocalStore().getNotificationPreferences(userId);
  }

  async updatePreferences(
    userId: string,
    updates: Partial<Omit<NotificationPreferencesRecord, 'id' | 'user_id' | 'created_at' | 'updated_at'>>
  ): Promise<NotificationPreferencesRecord> {
    const current = await this.getPreferences(userId);
    const nowIso = new Date().toISOString();
    const next: NotificationPreferencesRecord = {
      ...current,
      ...updates,
      id: current.id || crypto.randomUUID(),
      user_id: userId,
      created_at: current.created_at || nowIso,
      updated_at: nowIso,
    };

    getLocalStore().saveNotificationPreferences(next);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('notification_preferences')
          .upsert(
            {
              id: next.id,
              user_id: ensureValidUuid(userId),
              in_app_enabled: next.in_app_enabled,
              push_enabled: next.push_enabled,
              checkout_reminders_enabled: next.checkout_reminders_enabled,
              booking_alerts_enabled: next.booking_alerts_enabled,
              overstay_alerts_enabled: next.overstay_alerts_enabled,
              admin_alerts_enabled: next.admin_alerts_enabled,
              updated_at: next.updated_at,
            },
            { onConflict: 'user_id' }
          )
          .select()
          .single();

        if (!error && data) {
          return data as NotificationPreferencesRecord;
        }
      } catch (err: any) {
        console.warn('[NotificationService] updatePreferences notice:', err?.message);
      }
    }

    return next;
  }

  private isEventAllowedByPreferences(prefs: NotificationPreferencesRecord, eventType: string): boolean {
    const upper = eventType.toUpperCase();
    if (upper.includes('ADMIN_') || upper.includes('FAILURE')) {
      return prefs.admin_alerts_enabled;
    }
    if (upper.includes('OVERDUE') || upper.includes('OVERSTAY') || upper.includes('GRACE')) {
      return prefs.overstay_alerts_enabled;
    }
    if (upper.includes('CHECKOUT') || upper.includes('REMINDER') || upper.includes('DEPARTURE')) {
      return prefs.checkout_reminders_enabled;
    }
    return prefs.booking_alerts_enabled;
  }

  // -------------------------------------------------------------
  // 3. IN-APP + FCM PUSH DISPATCH (IDEMPOTENT + AUDITABLE)
  // -------------------------------------------------------------
  async sendNotification(input: SendNotificationInput): Promise<{
    created: boolean;
    notification: NotificationRecord | null;
    pushAttempted: number;
    pushSucceeded: number;
    pushFailed: number;
    deliveries: NotificationDelivery[];
  }> {
    const store = getLocalStore();
    const validUserId = ensureValidUuid(input.userId);
    const nowIso = new Date().toISOString();
    const idemKey =
      input.idempotencyKey ||
      (input.bookingId
        ? `${input.eventType}:${input.userId}:${input.bookingId}`
        : `${input.eventType}:${input.userId}:${crypto.randomUUID()}`);
    const deliveries: NotificationDelivery[] = [];

    const supabase = this.getAdminClient();

    // Check PostgreSQL idempotency first when live
    if (supabase && input.idempotencyKey) {
      try {
        const { data: existingDb } = await supabase
          .from('notifications')
          .select('*')
          .eq('idempotency_key', input.idempotencyKey)
          .maybeSingle();

        if (existingDb) {
          return {
            created: false,
            notification: existingDb as NotificationRecord,
            pushAttempted: 0,
            pushSucceeded: 0,
            pushFailed: 0,
            deliveries,
          };
        }
      } catch {}
    }

    const prefs = await this.getPreferences(input.userId);
    const categoryAllowed = this.isEventAllowedByPreferences(prefs, input.eventType);

    let savedRecord: NotificationRecord | null = null;
    let wasCreated = false;

    if (!input.skipInApp && prefs.in_app_enabled && categoryAllowed) {
      const record: NotificationRecord = {
        id: crypto.randomUUID(),
        user_id: input.userId,
        booking_id: input.bookingId || null,
        recipient_role: input.recipientRole,
        title: input.title,
        message: input.message,
        notification_type: input.eventType,
        data: {
          ...(input.metadata || {}),
          event_type: input.eventType,
          booking_id: input.bookingId || null,
          link: input.link || null,
        },
        link: input.link || null,
        actions_json: input.actions || null,
        idempotency_key: idemKey,
        is_read: false,
        read_at: null,
        created_at: nowIso,
      };

      const savedLocal = store.saveNotificationRecord(record);
      savedRecord = savedLocal.record;
      wasCreated = savedLocal.created;

      if (!wasCreated) {
        return {
          created: false,
          notification: savedRecord,
          pushAttempted: 0,
          pushSucceeded: 0,
          pushFailed: 0,
          deliveries,
        };
      }

      if (supabase) {
        try {
          const { data: dbNotif, error: dbErr } = await supabase
            .from('notifications')
            .insert({
              id: record.id,
              user_id: validUserId,
              booking_id: record.booking_id ? ensureValidUuid(record.booking_id) : null,
              recipient_role: record.recipient_role,
              title: record.title,
              message: record.message,
              notification_type: record.notification_type,
              data: record.data || {},
              link: record.link,
              actions_json: record.actions_json,
              idempotency_key: record.idempotency_key,
              is_read: false,
              created_at: record.created_at,
            })
            .select()
            .single();

          if (dbErr && dbErr.code === '23505') {
            return {
              created: false,
              notification: savedRecord,
              pushAttempted: 0,
              pushSucceeded: 0,
              pushFailed: 0,
              deliveries,
            };
          }

          if (dbErr) {
            wasCreated = false;
            console.warn('[NotificationService] insert notification db error:', dbErr.code, dbErr.message);
            deliveries.push(
              await this.recordDelivery({
                notificationId: null,
                jobId: input.jobId || null,
                userId: input.userId,
                channel: 'in_app',
                status: 'failed',
                errorCode: dbErr.code || 'DB_INSERT_FAILED',
                errorMessage: dbErr.message || 'Failed to persist in-app notification to database',
                attemptCount: 1,
              })
            );
          } else if (dbNotif) {
            savedRecord = dbNotif as NotificationRecord;
            deliveries.push(
              await this.recordDelivery({
                notificationId: savedRecord.id,
                jobId: input.jobId || null,
                userId: input.userId,
                channel: 'in_app',
                status: 'sent',
                attemptCount: 1,
                sentAt: nowIso,
              })
            );
          }
        } catch (err: any) {
          wasCreated = false;
          console.warn('[NotificationService] insert notification notice:', err?.message);
          deliveries.push(
            await this.recordDelivery({
              notificationId: null,
              jobId: input.jobId || null,
              userId: input.userId,
              channel: 'in_app',
              status: 'failed',
              errorCode: 'DB_INSERT_EXCEPTION',
              errorMessage: err?.message || 'Unexpected database error inserting notification',
              attemptCount: 1,
            })
          );
        }
      } else {
        deliveries.push(
          await this.recordDelivery({
            notificationId: record.id,
            jobId: input.jobId || null,
            userId: input.userId,
            channel: 'in_app',
            status: 'sent',
            attemptCount: 1,
            sentAt: nowIso,
          })
        );
      }
    } else if (input.skipInApp) {
      deliveries.push(
        await this.recordDelivery({
          notificationId: null,
          jobId: input.jobId || null,
          userId: input.userId,
          channel: 'in_app',
          status: 'skipped',
          errorCode: 'IN_APP_SKIPPED_BY_CALLER',
          errorMessage: 'In-app channel skipped for this dispatch.',
          attemptCount: 0,
        })
      );
    }

    // Dispatch Firebase Cloud Messaging Push to all active devices of this user
    let pushAttempted = 0;
    let pushSucceeded = 0;
    let pushFailed = 0;

    if (input.skipPush || !prefs.push_enabled || !categoryAllowed) {
      if (!input.skipPush && (!prefs.push_enabled || !categoryAllowed)) {
        deliveries.push(
          await this.recordDelivery({
            notificationId: savedRecord?.id || null,
            jobId: input.jobId || null,
            userId: input.userId,
            channel: 'push',
            status: 'skipped',
            errorCode: !prefs.push_enabled ? 'PUSH_DISABLED_BY_USER' : 'CATEGORY_DISABLED_BY_USER',
            errorMessage: 'Push channel disabled in user notification preferences.',
            attemptCount: 0,
          })
        );
      } else if (input.skipPush) {
        deliveries.push(
          await this.recordDelivery({
            notificationId: savedRecord?.id || null,
            jobId: input.jobId || null,
            userId: input.userId,
            channel: 'push',
            status: 'skipped',
            errorCode: 'PUSH_SKIPPED_BY_CALLER',
            errorMessage: 'Push channel skipped for this dispatch.',
            attemptCount: 0,
          })
        );
      }
    } else {
      const devices = await this.getUserDevices(input.userId, true);
      if (devices.length === 0) {
        deliveries.push(
          await this.recordDelivery({
            notificationId: savedRecord?.id || null,
            jobId: input.jobId || null,
            userId: input.userId,
            channel: 'push',
            status: 'skipped',
            errorCode: 'NO_ACTIVE_DEVICE',
            errorMessage: 'User has no registered active FCM device tokens.',
            attemptCount: 0,
          })
        );
      }
      for (const device of devices) {
        pushAttempted++;
        const sendRes = await sendFcmV1PushMessage(
          {
            token: device.fcm_token,
            title: input.title,
            body: input.message,
            link: input.link,
            eventType: input.eventType,
            bookingId: input.bookingId,
            notificationId: savedRecord?.id || null,
          },
          input.pushTransport
        );

        // Strictly never mark push as 'sent' unless Firebase confirms acceptance with a message ID
        const verifiedSent = Boolean(sendRes.ok && sendRes.providerMessageId);

        if (verifiedSent) {
          pushSucceeded++;
          deliveries.push(
            await this.recordDelivery({
              notificationId: savedRecord?.id || null,
              jobId: input.jobId || null,
              userId: input.userId,
              deviceId: device.id,
              channel: 'push',
              status: 'sent',
              providerMessageId: sendRes.providerMessageId || null,
              providerResponse: sendRes.rawResponse || null,
              attemptCount: 1,
              sentAt: new Date().toISOString(),
            })
          );
        } else {
          pushFailed++;
          if (sendRes.isInvalidToken) {
            await this.revokeInvalidTokenEverywhere(device.fcm_token);
          }

          deliveries.push(
            await this.recordDelivery({
              notificationId: savedRecord?.id || null,
              jobId: input.jobId || null,
              userId: input.userId,
              deviceId: device.id,
              channel: 'push',
              status: 'failed',
              providerResponse: sendRes.rawResponse || null,
              errorCode: sendRes.isInvalidToken ? 'INVALID_FCM_TOKEN' : sendRes.errorCode || 'FCM_ERROR',
              errorMessage: sendRes.errorMessage || 'Push delivery was not confirmed by Firebase',
              attemptCount: 1,
            })
          );
        }
      }
    }

    if (wasCreated && savedRecord) {
      realtimeBus.emit({
        domain: 'notification',
        action: 'notification_created',
        entityId: savedRecord.id,
        bookingId: savedRecord.booking_id || undefined,
        userId: savedRecord.user_id,
      });
    }

    return {
      created: wasCreated,
      notification: savedRecord,
      pushAttempted,
      pushSucceeded,
      pushFailed,
      deliveries,
    };
  }

  private async revokeInvalidTokenEverywhere(fcmToken: string): Promise<void> {
    getLocalStore().deactivateNotificationDeviceByToken(fcmToken);
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const nowIso = new Date().toISOString();
        await supabase
          .from('notification_devices')
          .update({ is_active: false, revoked_at: nowIso, updated_at: nowIso })
          .eq('fcm_token', fcmToken);
      } catch {}
    }
  }

  async recordDelivery(params: {
    notificationId?: string | null;
    jobId?: string | null;
    userId: string;
    deviceId?: string | null;
    channel: 'push' | 'in_app';
    status: NotificationDelivery['status'];
    providerMessageId?: string | null;
    providerResponse?: Record<string, unknown> | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    attemptCount: number;
    sentAt?: string | null;
  }): Promise<NotificationDelivery> {
    const delivery: NotificationDelivery = {
      id: crypto.randomUUID(),
      notification_id: params.notificationId || null,
      job_id: params.jobId || null,
      user_id: params.userId,
      device_id: params.deviceId || null,
      channel: params.channel,
      status: params.status,
      provider_message_id: params.providerMessageId || null,
      provider_response: params.providerResponse || null,
      error_code: params.errorCode || null,
      error_message: params.errorMessage || null,
      attempt_count: params.attemptCount,
      sent_at: params.sentAt || (params.status === 'sent' ? new Date().toISOString() : null),
      created_at: new Date().toISOString(),
    };

    getLocalStore().recordNotificationDelivery(delivery);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase.from('notification_deliveries').insert({
          id: delivery.id,
          notification_id: delivery.notification_id ? ensureValidUuid(delivery.notification_id) : null,
          job_id: delivery.job_id ? ensureValidUuid(delivery.job_id) : null,
          user_id: ensureValidUuid(delivery.user_id),
          device_id: delivery.device_id ? ensureValidUuid(delivery.device_id) : null,
          channel: delivery.channel,
          status: delivery.status,
          provider_message_id: delivery.provider_message_id,
          provider_response: delivery.provider_response,
          error_code: delivery.error_code,
          error_message: delivery.error_message,
          attempt_count: delivery.attempt_count,
          sent_at: delivery.sent_at,
        });
      } catch (err: any) {
        console.warn('[NotificationService] recordDelivery notice:', err?.message);
      }
    }

    return delivery;
  }

  async notifyAdmins(params: {
    eventType: string;
    title: string;
    message: string;
    bookingId?: string | null;
    link?: string | null;
    idempotencyKey?: string;
    pushTransport?: FcmTransportFn;
  }): Promise<void> {
    const store = getLocalStore();
    const adminRoles = new Set(['admin', 'super_admin', 'operations_manager']);
    let adminIds: string[] = store
      .getAllProfiles()
      .filter((p) => adminRoles.has(p.role) && p.status !== 'suspended')
      .map((p) => p.id);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data } = await supabase
          .from('profiles')
          .select('id, role, status')
          .in('role', ['admin', 'super_admin', 'operations_manager']);
        if (data && data.length > 0) {
          adminIds = data.filter((p: any) => p.status !== 'suspended').map((p: any) => p.id);
        }
      } catch {}
    }

    for (const adminId of adminIds) {
      await this.sendNotification({
        userId: adminId,
        recipientRole: 'admin',
        eventType: params.eventType,
        title: params.title,
        message: params.message,
        bookingId: params.bookingId || null,
        link: params.link || '/admin/bookings',
        idempotencyKey: params.idempotencyKey ? `${params.idempotencyKey}:${adminId}` : undefined,
        pushTransport: params.pushTransport,
      });
    }
  }

  // -------------------------------------------------------------
  // 4. USER NOTIFICATION CENTRE QUERIES & READ ACTIONS
  // -------------------------------------------------------------
  private scheduleRetentionCleanup(): void {
    const ONE_HOUR_MS = 60 * 60 * 1000;
    const now = Date.now();
    if (now - this.lastRetentionCleanupAt < ONE_HOUR_MS) return;
    this.lastRetentionCleanupAt = now;
    void this.cleanupOldNotifications(7).catch(() => {});
  }

  async cleanupOldNotifications(retentionDays = 7): Promise<{ deletedCount: number }> {
    const days = Math.max(1, retentionDays);
    const cutoffIso = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const store = getLocalStore();
    let deletedCount = store.purgeExpiredNotificationRecords(days);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('notifications')
          .delete()
          .lt('created_at', cutoffIso)
          .select('id');

        if (!error && Array.isArray(data)) {
          deletedCount = Math.max(deletedCount, data.length);
        } else if (error && !this.isMissingTableError(error)) {
          console.warn('[NotificationService] cleanupOldNotifications error:', error.message);
        }
      } catch (err: any) {
        console.warn('[NotificationService] cleanupOldNotifications notice:', err?.message);
      }
    }

    return { deletedCount };
  }

  async getUserNotifications(
    userId: string,
    limit = 80,
    options?: { unreadOnly?: boolean }
  ): Promise<{
    notifications: NotificationRecord[];
    unreadCount: number;
  }> {
    this.scheduleRetentionCleanup();

    const validUserId = ensureValidUuid(userId);
    const unreadOnly = Boolean(options?.unreadOnly);
    const cutoffIso = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const supabase = this.getAdminClient();

    if (supabase) {
      try {
        let query = supabase
          .from('notifications')
          .select('*')
          .eq('user_id', validUserId)
          .gte('created_at', cutoffIso)
          .order('created_at', { ascending: false })
          .limit(limit);

        if (unreadOnly) {
          query = query.eq('is_read', false);
        }

        const [{ data, error }, { count: unreadExact }] = await Promise.all([
          query,
          supabase
            .from('notifications')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', validUserId)
            .eq('is_read', false)
            .gte('created_at', cutoffIso),
        ]);

        if (!error && data) {
          const rows = data as NotificationRecord[];
          return {
            notifications: rows,
            unreadCount:
              typeof unreadExact === 'number'
                ? unreadExact
                : rows.filter((n) => !n.is_read).length,
          };
        }
      } catch (err: any) {
        console.warn('[NotificationService] getUserNotifications notice:', err?.message);
      }
    }

    const store = getLocalStore();
    const list = store.getNotificationRecordsForUser(userId);
    const fallback =
      list.length === 0 && validUserId !== userId
        ? store.getNotificationRecordsForUser(validUserId)
        : list;
    const unreadCount = fallback.filter((n) => !n.is_read).length;
    const filtered = unreadOnly ? fallback.filter((n) => !n.is_read) : fallback;
    return {
      notifications: filtered.slice(0, limit),
      unreadCount,
    };
  }

  async markAsRead(userId: string, notificationId: string): Promise<{ success: boolean }> {
    const validUserId = ensureValidUuid(userId);
    const store = getLocalStore();
    store.markNotificationRecordRead(userId, notificationId);
    if (validUserId !== userId) store.markNotificationRecordRead(validUserId, notificationId);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase
          .from('notifications')
          .update({ is_read: true, read_at: new Date().toISOString() })
          .eq('id', ensureValidUuid(notificationId))
          .eq('user_id', validUserId);
      } catch {}
    }

    return { success: true };
  }

  async markAllAsRead(userId: string): Promise<{ success: boolean }> {
    const validUserId = ensureValidUuid(userId);
    const store = getLocalStore();
    store.markAllNotificationRecordsRead(userId);
    if (validUserId !== userId) store.markAllNotificationRecordsRead(validUserId);

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase
          .from('notifications')
          .update({ is_read: true, read_at: new Date().toISOString() })
          .eq('user_id', validUserId)
          .eq('is_read', false);
      } catch {}
    }

    return { success: true };
  }

  // -------------------------------------------------------------
  // 5. DURABLE SCHEDULED CHECKOUT JOBS & INVALIDATION
  // -------------------------------------------------------------
  async cancelPendingJobsForBooking(bookingId: string, reason = 'Superseded by booking update'): Promise<number> {
    const validBookingId = ensureValidUuid(bookingId);
    const store = getLocalStore();
    let cancelled = store.cancelPendingNotificationJobsForBooking(bookingId, reason);
    if (validBookingId !== bookingId) {
      cancelled += store.cancelPendingNotificationJobsForBooking(validBookingId, reason);
    }

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data } = await supabase
          .from('notification_jobs')
          .update({ status: 'cancelled', last_error: reason, updated_at: new Date().toISOString() })
          .eq('booking_id', validBookingId)
          .in('status', ['pending', 'processing'])
          .select('id');
        if (data && data.length > cancelled) {
          cancelled = data.length;
        }
      } catch (err: any) {
        console.warn('[NotificationService] cancelPendingJobsForBooking notice:', err?.message);
      }
    }

    return cancelled;
  }

  async scheduleCheckoutJobsForBooking(booking: Booking, graceMinutes = 10): Promise<NotificationJob[]> {
    const endMs = new Date(booking.end_time).getTime();
    if (isNaN(endMs)) return [];

    // Invalidate any previous pending checkout jobs for this booking before creating fresh ones
    await this.cancelPendingJobsForBooking(booking.id, 'Rescheduled checkout jobs');

    const nowIso = new Date().toISOString();
    const scheduleVersion = Math.max(1, Number(booking.schedule_version || (booking.extension_count || 0) + 1));
    const versionKey = `${booking.end_time}:v${scheduleVersion}:ext${booking.extension_count || 0}`;

    const jobSpecs: Array<{
      jobType: 'reminder_15m' | 'checkout_due';
      eventType: string;
      scheduledAt: string;
      userId: string;
      recipientRole: 'customer' | 'provider';
    }> = [
      {
        jobType: 'reminder_15m',
        eventType: 'CHECKOUT_REMINDER_15M',
        scheduledAt: new Date(endMs - 15 * 60_000).toISOString(),
        userId: booking.customer_id,
        recipientRole: 'customer',
      },
      {
        jobType: 'checkout_due',
        eventType: 'CHECKOUT_AUTO_COMPLETED',
        scheduledAt: new Date(endMs).toISOString(),
        userId: booking.customer_id,
        recipientRole: 'customer',
      },
    ];

    const createdJobs: NotificationJob[] = [];
    const store = getLocalStore();
    const supabase = this.getAdminClient();

    for (const spec of jobSpecs) {
      const idemKey = `job:${spec.jobType}:${booking.id}:${versionKey}`;
      const job: NotificationJob = {
        id: crypto.randomUUID(),
        booking_id: booking.id,
        user_id: spec.userId,
        recipient_role: spec.recipientRole,
        job_type: spec.jobType,
        event_type: spec.eventType,
        scheduled_at: spec.scheduledAt,
        status: 'pending',
        attempt_count: 0,
        max_attempts: 3,
        idempotency_key: idemKey,
        booking_schedule_version: scheduleVersion,
        payload: {
          booking_reference: booking.booking_reference,
          space_id: booking.space_id,
          end_time: booking.end_time,
          schedule_version: scheduleVersion,
          display_timezone: 'Asia/Kolkata',
        },
        created_at: nowIso,
        updated_at: nowIso,
      };

      const savedLocal = store.saveNotificationJob(job);
      let finalJob = savedLocal.job;

      if (supabase) {
        try {
          const { data, error } = await supabase
            .from('notification_jobs')
            .upsert(
              {
                id: job.id,
                booking_id: ensureValidUuid(booking.id),
                user_id: ensureValidUuid(spec.userId),
                recipient_role: spec.recipientRole,
                job_type: spec.jobType,
                event_type: spec.eventType,
                scheduled_at: spec.scheduledAt,
                status: 'pending',
                attempt_count: 0,
                max_attempts: 3,
                idempotency_key: idemKey,
                booking_schedule_version: scheduleVersion,
                payload: job.payload,
              },
              { onConflict: 'idempotency_key', ignoreDuplicates: true }
            )
            .select()
            .maybeSingle();

          if (!error && data) {
            finalJob = data as NotificationJob;
            store.updateNotificationJob(finalJob.id, finalJob);
          }
        } catch (err: any) {
          console.warn('[NotificationService] scheduleCheckoutJobs DB notice:', err?.message);
        }
      }

      createdJobs.push(finalJob);
    }

    return createdJobs;
  }

  /**
   * Atomically claims due pending notification jobs using PostgreSQL FOR UPDATE SKIP LOCKED RPC
   * when live, or atomic in-process store locking in unit/local environments.
   */
  async claimDueNotificationJobs(limit = 50, referenceNowMs = Date.now()): Promise<NotificationJob[]> {
    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        const { data, error } = await supabase.rpc('claim_due_notification_jobs', {
          p_limit: limit,
        });
        if (!error && Array.isArray(data)) {
          return data as NotificationJob[];
        }
      } catch (err: any) {
        console.warn('[NotificationService] claimDueNotificationJobs RPC notice:', err?.message);
      }
    }

    return getLocalStore().claimDueNotificationJobs(limit, new Date(referenceNowMs).toISOString());
  }

  async completeMatchingCheckoutJob(
    bookingId: string,
    jobType: 'reminder_15m' | 'reminder_10m' | 'checkout_due' | 'grace_expired_overdue'
  ): Promise<void> {
    const nowIso = new Date().toISOString();
    const store = getLocalStore();
    const jobs = store.getNotificationJobsByBooking(bookingId);
    for (const j of jobs) {
      if (j.job_type === jobType && (j.status === 'pending' || j.status === 'processing')) {
        store.updateNotificationJob(j.id, {
          status: 'completed',
          attempt_count: (j.attempt_count || 0) + 1,
          processed_at: nowIso,
        });
      }
    }

    const supabase = this.getAdminClient();
    if (supabase) {
      try {
        await supabase
          .from('notification_jobs')
          .update({
            status: 'completed',
            processed_at: nowIso,
            updated_at: nowIso,
          })
          .eq('booking_id', ensureValidUuid(bookingId))
          .eq('job_type', jobType)
          .in('status', ['pending', 'processing']);
      } catch {}
    }
  }

  // -------------------------------------------------------------
  // 6. RETRY FAILED FCM PUSH DELIVERIES
  // -------------------------------------------------------------
  async retryFailedPushDeliveries(pushTransport?: FcmTransportFn): Promise<{
    retried: number;
    succeeded: number;
    failed: number;
  }> {
    const store = getLocalStore();
    const supabase = this.getAdminClient();
    let retried = 0;
    let succeeded = 0;
    let failed = 0;

    let candidates: NotificationDelivery[] = store
      .getAllNotificationDeliveries()
      .filter((d) => d.channel === 'push' && d.status === 'failed' && d.attempt_count < 3);

    if (supabase) {
      try {
        const { data } = await supabase
          .from('notification_deliveries')
          .select('*')
          .eq('channel', 'push')
          .eq('status', 'failed')
          .lt('attempt_count', 3)
          .order('created_at', { ascending: true })
          .limit(50);
        if (data) candidates = data as NotificationDelivery[];
      } catch {}
    }

    for (const del of candidates) {
      if (!del.device_id || !del.notification_id) continue;
      retried++;

      const devices = await this.getUserDevices(del.user_id, true);
      const device = devices.find((d) => d.id === del.device_id);
      const notifRes = await this.getUserNotifications(del.user_id, 100);
      const notif = notifRes.notifications.find((n) => n.id === del.notification_id);

      if (!device || !notif) {
        failed++;
        continue;
      }

      const sendRes = await sendFcmV1PushMessage(
        {
          token: device.fcm_token,
          title: notif.title,
          body: notif.message,
          link: notif.link,
          eventType: notif.notification_type,
          bookingId: notif.booking_id,
          notificationId: notif.id,
        },
        pushTransport
      );

      const nextAttempt = (del.attempt_count || 0) + 1;
      const verifiedSent = Boolean(sendRes.ok && sendRes.providerMessageId);

      if (verifiedSent) {
        const nowIso = new Date().toISOString();
        succeeded++;
        store.updateNotificationDelivery(del.id, {
          status: 'sent',
          provider_message_id: sendRes.providerMessageId || null,
          provider_response: sendRes.rawResponse || null,
          error_code: null,
          error_message: null,
          attempt_count: nextAttempt,
          sent_at: nowIso,
        });
        if (supabase) {
          await supabase
            .from('notification_deliveries')
            .update({
              status: 'sent',
              provider_message_id: sendRes.providerMessageId || null,
              provider_response: sendRes.rawResponse || null,
              error_code: null,
              error_message: null,
              attempt_count: nextAttempt,
              sent_at: nowIso,
            })
            .eq('id', del.id);
        }
      } else {
        failed++;
        if (sendRes.isInvalidToken) {
          await this.revokeInvalidTokenEverywhere(device.fcm_token);
        }

        const errCode = sendRes.isInvalidToken ? 'INVALID_FCM_TOKEN' : sendRes.errorCode || 'FCM_RETRY_FAILED';
        store.updateNotificationDelivery(del.id, {
          status: 'failed',
          error_code: errCode,
          error_message: sendRes.errorMessage || 'Retry failed',
          attempt_count: nextAttempt,
        });
        if (supabase) {
          await supabase
            .from('notification_deliveries')
            .update({
              status: 'failed',
              error_code: errCode,
              error_message: sendRes.errorMessage || 'Retry failed',
              attempt_count: nextAttempt,
            })
            .eq('id', del.id);
        }

        if (nextAttempt >= 3) {
          await this.notifyAdmins({
            eventType: 'ADMIN_NOTIFICATION_DELIVERY_FAILURE',
            title: 'Notification Delivery Failure Alert',
            message: `Push delivery failed after ${nextAttempt} attempts for event ${notif.notification_type} (${errCode}).`,
            link: '/admin/audit-logs',
            idempotencyKey: `admin_deliv_fail:${del.id}`,
            pushTransport,
          });
        }
      }
    }

    return { retried, succeeded, failed };
  }
}

export const notificationService = new NotificationService();
