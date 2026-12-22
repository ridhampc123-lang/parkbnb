import { UserRole } from '@/types/database';

export type RealtimeDomain =
  | 'booking'
  | 'space'
  | 'cancellation'
  | 'dispute'
  | 'verification'
  | 'review'
  | 'notification'
  | 'message'
  | 'metrics'
  | 'system'
  | 'user'
  | 'payout'
  | 'legal'
  | 'guide'
  | 'location';

export interface RealtimePortalEvent {
  revision: number;
  domain: RealtimeDomain;
  action: string;
  timestamp: string;
  entityId?: string;
  bookingId?: string;
  spaceId?: string;
  customerId?: string | null;
  providerId?: string | null;
  userId?: string | null;
  isPublic?: boolean;
  patch?: Record<string, unknown>;
}

type SubscriberCallback = (event: RealtimePortalEvent) => void;

const ADMIN_ROLES = new Set<string>([
  'admin',
  'super_admin',
  'operations_manager',
  'finance_manager',
  'support_agent',
  'verification_manager',
]);

export function isAdminRealtimeRole(role?: string | null): boolean {
  return Boolean(role && ADMIN_ROLES.has(role));
}

export function canUserReceiveEvent(
  event: RealtimePortalEvent,
  userId: string | null,
  role?: UserRole | string | null
): boolean {
  if (event.isPublic) {
    return true;
  }
  if (!userId) {
    return false;
  }
  if (isAdminRealtimeRole(role)) {
    return true;
  }
  if (event.userId && event.userId === userId) {
    return true;
  }
  if (event.customerId && event.customerId === userId) {
    return true;
  }
  if (event.providerId && event.providerId === userId) {
    return true;
  }
  return false;
}

class RealtimeEventBus {
  private revision = 1;
  private subscribers: Set<SubscriberCallback> = new Set();
  private recentEvents: RealtimePortalEvent[] = [];
  private readonly maxRecent = 250;

  public getRevision(): number {
    return this.revision;
  }

  public emit(
    input: Omit<RealtimePortalEvent, 'revision' | 'timestamp'>
  ): RealtimePortalEvent {
    this.revision += 1;
    const event: RealtimePortalEvent = {
      ...input,
      revision: this.revision,
      timestamp: new Date().toISOString(),
    };

    this.recentEvents.push(event);
    if (this.recentEvents.length > this.maxRecent) {
      this.recentEvents.splice(0, this.recentEvents.length - this.maxRecent);
    }

    for (const cb of this.subscribers) {
      try {
        cb(event);
      } catch {
        // Isolate subscriber errors
      }
    }

    return event;
  }

  public subscribe(cb: SubscriberCallback): () => void {
    this.subscribers.add(cb);
    return () => {
      this.subscribers.delete(cb);
    };
  }

  public getEventsSince(
    sinceRevision: number,
    userId: string | null,
    role?: UserRole | string | null
  ): RealtimePortalEvent[] {
    if (sinceRevision >= this.revision) {
      return [];
    }
    return this.recentEvents.filter(
      (evt) =>
        evt.revision > sinceRevision && canUserReceiveEvent(evt, userId, role)
    );
  }
}

const globalKey = '__parkbnb_realtime_event_bus__';

export function getRealtimeBus(): RealtimeEventBus {
  const g = globalThis as typeof globalThis & { [key: string]: RealtimeEventBus | undefined };
  if (!g[globalKey]) {
    g[globalKey] = new RealtimeEventBus();
  }
  return g[globalKey]!;
}

export const realtimeBus = getRealtimeBus();
