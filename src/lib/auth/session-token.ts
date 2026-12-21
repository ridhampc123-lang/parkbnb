import crypto from 'crypto';
import { UserRole } from '@/types/database';

export interface SessionPayload {
  sub: string; // User ID
  email?: string | null;
  phone?: string | null;
  name?: string;
  role: UserRole;
  iat: number;
  exp: number;
  jti: string; // Unique session ID
}

const globalForSessionSecret = globalThis as unknown as {
  __parkbnbDevSessionSecret?: string;
};

function getSessionSecret(): string | null {
  const configured = process.env.SESSION_SECRET || process.env.SUPABASE_SECRET_KEY;
  if (configured && configured.trim().length > 0) {
    return configured.trim();
  }

  // Fail closed in production / Vercel deployments: never fall back to a hardcoded secret.
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'
  ) {
    return null;
  }

  // Non-production (local dev / unit tests): generate an ephemeral CSPRNG secret per process.
  if (!globalForSessionSecret.__parkbnbDevSessionSecret) {
    globalForSessionSecret.__parkbnbDevSessionSecret = crypto.randomBytes(32).toString('hex');
  }
  return globalForSessionSecret.__parkbnbDevSessionSecret;
}

const LEGACY_SESSION_SECRETS = process.env.CRON_SECRET
  ? [process.env.CRON_SECRET]
  : [];

/**
 * Base64URL encode buffer/string
 */
function base64UrlEncode(str: string): string {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Base64URL decode string
 */
function base64UrlDecode(str: string): string {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) {
    str += '=';
  }
  return Buffer.from(str, 'base64').toString('utf8');
}

/**
 * Signs a cryptographic session token using HMAC-SHA256
 */
export function signSessionToken(
  payload: Omit<SessionPayload, 'iat' | 'exp' | 'jti'> & {
    expiresInSeconds?: number;
    jti?: string;
  }
): { token: string; payload: SessionPayload } {
  const iat = Math.floor(Date.now() / 1000);
  const expiresIn = payload.expiresInSeconds || 60 * 60 * 24 * 30; // 30 days persistent
  const exp = iat + expiresIn;
  const jti = payload.jti || crypto.randomUUID();

  const fullPayload: SessionPayload = {
    sub: payload.sub,
    email: payload.email || null,
    phone: payload.phone || null,
    name: payload.name || '',
    role: payload.role,
    iat,
    exp,
    jti,
  };

  const headerStr = JSON.stringify({ alg: 'HS256', typ: 'JWT' });
  const payloadStr = JSON.stringify(fullPayload);

  const encodedHeader = base64UrlEncode(headerStr);
  const encodedPayload = base64UrlEncode(payloadStr);

  const secret = getSessionSecret();
  if (!secret) {
    throw new Error(
      'Missing SESSION_SECRET (or SUPABASE_SECRET_KEY) in production environment. Refusing to sign session token without a strong secret.'
    );
  }

  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  const token = `${encodedHeader}.${encodedPayload}.${signature}`;
  return { token, payload: fullPayload };
}

/**
 * Cryptographically verifies session token with constant-time HMAC check & expiration
 */
export function verifySessionToken(token: string): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, signature] = parts;

  const sigBuffer = Buffer.from(signature);
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const matchesSecret = (secret: string) => {
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(signingInput)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const expectedSigBuffer = Buffer.from(expectedSignature);

    return (
      sigBuffer.length === expectedSigBuffer.length &&
      crypto.timingSafeEqual(sigBuffer, expectedSigBuffer)
    );
  };

  const activeSecret = getSessionSecret();
  const candidateSecrets = [
    ...(activeSecret ? [activeSecret] : []),
    ...LEGACY_SESSION_SECRETS,
  ];
  if (candidateSecrets.length === 0) {
    return null;
  }

  // Keep existing sessions valid when CRON_SECRET is configured independently.
  if (!candidateSecrets.some(matchesSecret)) {
    return null;
  }

  try {
    const payloadStr = base64UrlDecode(encodedPayload);
    const payload = JSON.parse(payloadStr) as SessionPayload;

    const now = Math.floor(Date.now() / 1000);
    // Expiration check
    if (payload.exp && payload.exp < now) {
      return null;
    }

    if (!payload.sub || !payload.role) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

/**
 * Creates a SHA-256 hash of a session token for revocation lookup
 */
export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

/**
 * Hashes an OTP with phone-salted HMAC to avoid plaintext storage
 */
export function hashOtp(phone: string, otp: string): string {
  const salt = `otp-salt-${phone.trim()}`;
  return crypto.createHmac('sha256', salt).update(otp.trim()).digest('hex');
}

/**
 * Verifies OTP using constant-time comparison
 */
export function verifyOtpHash(phone: string, otp: string, expectedHash: string): boolean {
  const actualHash = hashOtp(phone, otp);
  const actualBuf = Buffer.from(actualHash, 'hex');
  const expectedBuf = Buffer.from(expectedHash, 'hex');

  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Cryptographically hashes a user password using scrypt with a unique 16-byte salt
 */
export function hashPassword(password: string, customSalt?: string): { hash: string; salt: string } {
  const salt = customSalt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password.normalize('NFKC'), salt, 64).toString('hex');
  return { hash, salt };
}

/**
 * Constant-time password verification against stored scrypt hash and salt
 */
export function verifyPassword(password: string, storedHash: string, salt: string): boolean {
  try {
    const computedHash = crypto.scryptSync(password.normalize('NFKC'), salt, 64).toString('hex');
    const a = Buffer.from(computedHash, 'hex');
    const b = Buffer.from(storedHash, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
