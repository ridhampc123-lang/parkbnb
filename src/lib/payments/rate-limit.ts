const rateBuckets = new Map<string, number[]>();

/**
 * Sliding-window in-process rate limiter for sensitive financial & Route API endpoints.
 */
export function checkFinancialRateLimit(
  key: string,
  maxRequests = 15,
  windowMs = 60_000
): { allowed: boolean; retryAfterSeconds?: number } {
  const now = Date.now();
  const existing = (rateBuckets.get(key) || []).filter((ts) => now - ts < windowMs);
  if (existing.length >= maxRequests) {
    const oldest = existing[0] || now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
    rateBuckets.set(key, existing);
    return { allowed: false, retryAfterSeconds };
  }
  existing.push(now);
  rateBuckets.set(key, existing);
  return { allowed: true };
}
