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

  // 1. Try Supabase Auth if configured
  if (supabase) {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user) {
        const { data: profile } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', user.id)
          .single();

        return {
          user: {
            id: user.id,
            email: user.email || '',
            phone: profile?.phone || user.phone || null,
          },
          profile: profile || null,
          role: profile?.role || 'customer',
          isAuthenticated: true,
        };
      }
    } catch {
      // Continue to signed cryptographic session check
    }
  }

  // 2. Read and cryptographically verify session token
  if (localAuthCookie) {
    try {
      // Strictly require cryptographic verification of HMAC-SHA256 signed token
      const tokenPayload = verifySessionToken(localAuthCookie);

      if (tokenPayload) {
        // Token is cryptographically authenticated and non-expired
        const store = getLocalStore();
        let profile = store.getProfileById(tokenPayload.sub);

        // If not in ephemeral in-memory store, resolve from persistent Supabase PostgreSQL
        if (!profile) {
          try {
            profile = (await repository.getProfileById(tokenPayload.sub)) || undefined;
          } catch {
            // DB connection offline or cold start
          }
        }

        // Multi-container fail-safe: Synthesize verified profile directly from authenticated JWT claims
        // Prevents unexpected automatic logout when serverless lambda instances recycle or cold start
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
              data_retention_days: 365,
            },
            created_at: new Date(tokenPayload.iat * 1000).toISOString(),
            updated_at: new Date().toISOString(),
          };
          store.createProfile(profile);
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
      // Never allow raw session IDs or unsigned cookies as credentials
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
