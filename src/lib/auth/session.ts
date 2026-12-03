import { cache } from 'react';
import { cookies } from 'next/headers';
import { getSupabaseServerClient } from '../supabase/server';
import { Profile, UserRole } from '@/types/database';
import { getLocalStore } from '../store/marketplace-store';
import { repository } from '../db/supabase-repository';
import { generateCustomerPublicId } from '../privacy/customer-privacy';
import { verifySessionToken } from './session-token';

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

export function getPortalHomePath(role?: string | null): '/admin' | '/host' | '/account' {
  if (
    role === 'admin' ||
    role === 'super_admin' ||
    role === 'operations_manager' ||
    role === 'finance_manager' ||
    role === 'support_agent' ||
    role === 'verification_manager'
  ) {
    return '/admin';
  }
  if (role === 'provider') {
    return '/host';
  }
  return '/account';
}

const getServerSessionImpl = async (): Promise<UserSession> => {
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

        const effectiveRole = profile?.role || (user.user_metadata?.role as UserRole) || 'customer';

        if (profile && profile.status === 'suspended') {
          return {
            user: null,
            profile: null,
            role: 'customer',
            isAuthenticated: false,
          };
        }

        return {
          user: {
            id: user.id,
            email: user.email || '',
            phone: profile?.phone || user.phone || null,
          },
          profile: profile || null,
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
        // Resolve from persistent Supabase PostgreSQL
        let profile: Profile | null = null;
        try {
          profile = await repository.getProfileById(tokenPayload.sub);
        } catch {
          // Cold start
        }

        // Strictly verify that the user profile actually exists in the database.
        // If the user was deleted, purged, or does not exist, reject the session immediately.
        // Never synthesize a ghost user from a stale or orphaned cookie.
        if (!profile) {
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
