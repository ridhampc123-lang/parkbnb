/**
 * Detects Next.js Server Action hash mismatch errors caused when a client tab stays
 * open across a dev restart or new deployment and automatically reloads once to
 * pick up the latest bundle & action IDs.
 */
export function isStaleServerActionError(err: unknown): boolean {
  const msg =
    typeof err === 'string'
      ? err
      : err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : '';
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';

  return (
    name === 'ChunkLoadError' ||
    msg.includes('was not found on the server') ||
    msg.includes('Failed to find Server Action') ||
    msg.includes('Invalid Server Actions') ||
    msg.includes('ChunkLoadError') ||
    msg.includes('Loading chunk') ||
    msg.includes('Loading CSS chunk') ||
    msg.includes('Failed to fetch dynamically imported module')
  );
}

const RELOAD_KEY = 'parkbnb_stale_action_reload_at';

export function recoverFromStaleServerAction(err: unknown): boolean {
  if (!isStaleServerActionError(err)) return false;
  if (typeof window === 'undefined') return false;

  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) || '0');
    const now = Date.now();
    if (!last || now - last > 10_000) {
      window.sessionStorage.setItem(RELOAD_KEY, String(now));
      window.location.reload();
      return true;
    }
  } catch {
    window.location.reload();
    return true;
  }
  return false;
}
