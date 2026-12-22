import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { getSupabaseServerClient } from '../supabase/server';
import { getSupabaseServiceRoleClient } from '../supabase/service-role';
import { Profile, UserRole } from '@/types/database';
import { repository } from '../db/supabase-repository';
import { generateCustomerPublicId } from '../privacy/customer-privacy';
import { verifySessionToken } from './session-token';
import { getPortalHomePath } from './rbac';

export { getPortalHomePath };

export interface UserSession {
  user: {
    id: string;
    email: string;
    phone?: string | null;
  } | null;
  profile: Profile | null;
  role: UserRole;
  isAuthenticated: boolean;
}

async function resolveAuthenticatedUser(user: {
  id: string;
  email?: string | null;
  phone?: string | null;
  user_metadata?: Record<string, any>;
}): Promise<UserSession> {
  let profile = await repository.getProfileById(user.id);

  if (!profile) {
    const resolvedRole = (user.user_metadata?.role as UserRole) || 'customer';
    const resolvedName =
      (user.user_metadata?.full_name as string) ||
      (user.email ? user.email.split('@')[0] : 'Valued User');
    try {
      profile = await repository.upsertProfile({
        id: user.id,
        customer_public_id: generateCustomerPublicId(),
        full_name: resolvedName,
        email: user.email || null,
        phone: user.phone || null,
        phone_verified: !!user.phone,
        role: resolvedRole,
        status: 'active',
      });
      if (resolvedRole === 'provider') {
        await repository.upsertProviderProfile({
          id: user.id,
          provider_type: 'individual_residential',
          verification_status: 'approved',
        });
      }
    } catch {
      // Non-blocking in case of momentary connection glitch
    }
  }

  if (!profile || profile.status === 'suspended') {
    return {
      user: null,
      profile: null,
      role: 'customer',
      isAuthenticated: false,
    };
  }

  const effectiveRole = profile.role || (user.user_metadata?.role as UserRole) || 'customer';

  return {
    user: {
      id: profile.id,
      email: profile.email || user.email || '',
      phone: profile.phone || user.phone || null,
    },
    profile,
    role: effectiveRole,
    isAuthenticated: true,
  };
}

const getServerSessionImpl = async (): Promise<UserSession> => {
  // 0. Mobile / API Bearer Token Auth (Supabase JWT)
  try {
    const headerStore = await headers();
    const authHeader = headerStore.get('authorization') || headerStore.get('Authorization');
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (token.length > 20) {
        const adminClient = getSupabaseServiceRoleClient();
        if (adminClient) {
          const {
            data: { user },
            error,
          } = await adminClient.auth.getUser(token);
          if (!error && user) {
            return await resolveAuthenticatedUser(user);
          }
        }
      }
    }
  } catch {
    // Fall through to cookie auth when headers() is unavailable
  }

  let cookieStore;
  try {
    cookieStore = await cookies();
  } catch {
    return {
      user: null,
      profile: null,
      role: 'customer',
      isAuthenticated: false,
    };
  }

  const allCookies = cookieStore.getAll();
  if (!allCookies || allCookies.length === 0) {
    return {
      user: null,
      profile: null,
      role: 'customer',
      isAuthenticated: false,
    };
  }

  const localAuthCookie = cookieStore.get('parkbnb_auth_token')?.value;
  const hasSupabaseSessionCookie = allCookies.some(
    (c) => c.name.startsWith('sb-') && c.name.includes('auth-token') && c.value.length > 0
  );

  // 1. Primary: Try Supabase Auth session ONLY when a Supabase session cookie exists
  if (hasSupabaseSessionCookie) {
    const supabase = await getSupabaseServerClient();
    if (supabase) {
      try {
        const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        // Query authoritative profile from Supabase PostgreSQL
        let profile = await repository.getProfileById(user.id);

        // Self-heal: If user exists in auth.users but has no profile in PostgreSQL yet, provision it now
        if (!profile) {
          const resolvedRole = (user.user_metadata?.role as UserRole) || 'customer';
          const resolvedName = (user.user_metadata?.full_name as string) || (user.email ? user.email.split('@')[0] : 'Valued User');
          try {
            profile = await repository.upsertProfile({
              id: user.id,
              customer_public_id: generateCustomerPublicId(),
              full_name: resolvedName,
              email: user.email || null,
              phone: user.phone || null,
              phone_verified: !!user.phone,
              role: resolvedRole,
              status: 'active',
            });
            if (resolvedRole === 'provider') {
              await repository.upsertProviderProfile({
                id: user.id,
                provider_type: 'individual_residential',
                verification_status: 'approved',
              });
            }
          } catch {
            // Non-blocking in case of momentary connection glitch
          }
        }

        // Strictly require an active database profile; never expose an authenticated session without a valid profile.
        if (!profile || profile.status === 'suspended') {
          return {
            user: null,
            profile: null,
            role: 'customer',
            isAuthenticated: false,
          };
        }

        const effectiveRole = profile.role || (user.user_metadata?.role as UserRole) || 'customer';

        return {
          user: {
            id: profile.id,
            email: profile.email || user.email || '',
            phone: profile.phone || user.phone || null,
          },
          profile,
          role: effectiveRole,
          isAuthenticated: true,
        };
      }
    } catch {
      // Continue to signed cryptographic session check
    }
    }
  }

  // 2. Fallback: Read and cryptographically verify signed persistent session token
  if (localAuthCookie) {
    try {
      const tokenPayload = verifySessionToken(localAuthCookie);

      if (tokenPayload) {
        // Resolve from persistent Supabase PostgreSQL, distinguishing transient DB errors
        // from affirmative "user not found" so temporary glitches never wipe the auth cookie.
        let lookup: Awaited<ReturnType<typeof repository.getProfileLookupById>> = {
          status: 'error',
        };
        try {
          lookup = await repository.getProfileLookupById(tokenPayload.sub);
        } catch {
          // Cold start / transient timeout
        }

        if (lookup.status === 'error') {
          return {
            user: null,
            profile: null,
            role: 'customer',
            isAuthenticated: false,
          };
        }

        // Strictly verify that the user profile actually exists in the database.
        // Only delete the cookie when Postgres affirmatively confirms the user does not exist.
        if (lookup.status === 'not_found') {
          try {
            cookieStore.set('parkbnb_auth_token', '', {
              httpOnly: true,
              secure: process.env.NODE_ENV === 'production',
              sameSite: 'lax',
              maxAge: 0,
              expires: new Date(0),
              path: '/',
            });
            cookieStore.delete('parkbnb_auth_token');
          } catch {
            // Read-only cookie context in some Next.js edge cases
          }
          return {
            user: null,
            profile: null,
            role: 'customer',
            isAuthenticated: false,
          };
        }

        const profile = lookup.profile;

        if (profile.status !== 'suspended') {
          return {
            user: {
              id: profile.id,
              email: profile.email || tokenPayload.email || '',
              phone: profile.phone || tokenPayload.phone || null,
            },
            profile,
            role: profile.role || tokenPayload.role || 'customer',
            isAuthenticated: true,
          };
        }
      }
    } catch {
      // Ignore invalid or tampered session
    }
  }

  return {
    user: null,
    profile: null,
    role: 'customer',
    isAuthenticated: false,
  };
};

// Per-request React deduplication so layouts + nested pages never double-query Auth & Profile
export const getServerSession = cache(getServerSessionImpl);
