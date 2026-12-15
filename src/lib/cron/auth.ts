import { timingSafeEqual } from 'node:crypto';

export type CronAuthorizationResult =
  | { authorized: true }
  | { authorized: false; status: 401 | 503; error: string };

export function authorizeCronRequest(
  authorization: string | null,
  secret: string | undefined = process.env.CRON_SECRET
): CronAuthorizationResult {
  if (!secret || secret.trim().length === 0) {
    return {
      authorized: false,
      status: 503,
      error: 'Cron authentication is not configured',
    };
  }

  const match = authorization?.match(/^Bearer\s+([^\s]+)$/i);
  if (!match) {
    return { authorized: false, status: 401, error: 'Unauthorized cron trigger' };
  }

  const provided = Buffer.from(match[1], 'utf8');
  const expected = Buffer.from(secret, 'utf8');
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { authorized: false, status: 401, error: 'Unauthorized cron trigger' };
  }

  return { authorized: true };
}
