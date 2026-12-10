import type { SupabaseClient, RealtimeChannel } from '@supabase/supabase-js';

let channelInstanceCounter = 0;

/**
 * Generates a unique per-mount channel topic so React Strict Mode double-effects,
 * multi-tab layouts, or rapid route changes never call `.on('postgres_changes', ...)`
 * on an already-subscribed singleton channel instance.
 */
export function createUniqueRealtimeChannel(
  supabase: SupabaseClient,
  baseTopic: string
): RealtimeChannel {
  channelInstanceCounter += 1;
  const suffix = `${channelInstanceCounter}-${Date.now().toString(36)}`;
  return supabase.channel(`${baseTopic}-${suffix}`);
}

/**
 * Safely tears down a Supabase Realtime channel without throwing during unmount.
 */
export function removeRealtimeChannelSafely(
  supabase: SupabaseClient | null | undefined,
  channel: RealtimeChannel | null | undefined
): void {
  if (!supabase || !channel) return;
  try {
    void Promise.resolve(supabase.removeChannel(channel)).catch(() => {});
  } catch {
    // Non-blocking unmount cleanup
  }
}
