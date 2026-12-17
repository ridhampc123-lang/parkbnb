'use client';

import { VehicleType } from '@/types/database';

const QB_INTENT_KEY = 'parkbnb_pending_quick_book_v1';
const SPACE_INTENT_KEY = 'parkbnb_pending_space_booking_v1';
const MAX_INTENT_AGE_MS = 20 * 60 * 1000;

export interface PendingQuickBookIntent {
  spaceId: string;
  durationMinutes: number;
  vehicleId?: string;
  vehiclePlate?: string;
  vehicleType?: VehicleType;
  idempotencyKey?: string;
  savedAt: number;
}

export interface PendingSpaceBookingIntent {
  spaceId: string;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
  vehicleType?: VehicleType;
  autoOpenCheckout: boolean;
  savedAt: number;
}

function safeGetStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function savePendingQuickBookIntent(intent: Omit<PendingQuickBookIntent, 'savedAt'>): void {
  const store = safeGetStorage();
  if (!store) return;
  try {
    store.setItem(QB_INTENT_KEY, JSON.stringify({ ...intent, savedAt: Date.now() }));
  } catch {
    // Ignore storage quota errors
  }
}

export function consumePendingQuickBookIntent(): PendingQuickBookIntent | null {
  const store = safeGetStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(QB_INTENT_KEY);
    if (!raw) return null;
    store.removeItem(QB_INTENT_KEY);
    const parsed = JSON.parse(raw) as PendingQuickBookIntent;
    if (!parsed?.spaceId || Date.now() - Number(parsed.savedAt || 0) > MAX_INTENT_AGE_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function savePendingSpaceBookingIntent(
  intent: Omit<PendingSpaceBookingIntent, 'savedAt'>
): void {
  const store = safeGetStorage();
  if (!store) return;
  try {
    store.setItem(SPACE_INTENT_KEY, JSON.stringify({ ...intent, savedAt: Date.now() }));
  } catch {
    // Ignore
  }
}

export function consumePendingSpaceBookingIntent(spaceId: string): PendingSpaceBookingIntent | null {
  const store = safeGetStorage();
  if (!store) return null;
  try {
    const raw = store.getItem(SPACE_INTENT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingSpaceBookingIntent;
    if (
      !parsed?.spaceId ||
      parsed.spaceId !== spaceId ||
      Date.now() - Number(parsed.savedAt || 0) > MAX_INTENT_AGE_MS
    ) {
      return null;
    }
    store.removeItem(SPACE_INTENT_KEY);
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingBookingIntents(): void {
  const store = safeGetStorage();
  if (!store) return;
  try {
    store.removeItem(QB_INTENT_KEY);
    store.removeItem(SPACE_INTENT_KEY);
  } catch {
    // Ignore
  }
}
