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

export async function getServerSession(): Promise<UserSession> {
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
  const supabase = await getSupabaseServerClient();

  // 1. Primary: Try Supabase Auth session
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

        // Multi-container fail-safe: Synthesize verified profile directly from authenticated JWT claims
        if (!profile) {
          profile = {
            id: tokenPayload.sub,
            customer_public_id: generateCustomerPublicId(),
            full_name: tokenPayload.name || 'Valued User',
            email: tokenPayload.email || null,
            phone: tokenPayload.phone || null,
            phone_verified: !!tokenPayload.phone,
            role: tokenPayload.role || 'customer',
            status: 'active',
            privacy_settings: {
              marketing_emails: false,
              in_app_notifications: true,
            },
            created_at: new Date(tokenPayload.iat * 1000).toISOString(),
            updated_at: new Date().toISOString(),
          };
          getLocalStore().createProfile(profile);
        }

        if (profile && profile.status !== 'suspended') {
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
}
