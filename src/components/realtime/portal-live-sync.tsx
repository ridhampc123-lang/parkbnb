'use client';

import { usePortalRealtimeSync } from '@/lib/realtime/use-portal-sync';

export function PortalLiveSync({
  userId,
  role,
  autoRefreshRouter = true,
}: {
  userId?: string | null;
  role: 'customer' | 'provider' | 'admin' | 'public';
  autoRefreshRouter?: boolean;
}) {
  usePortalRealtimeSync({ userId, role, autoRefreshRouter });
  return null;
}
