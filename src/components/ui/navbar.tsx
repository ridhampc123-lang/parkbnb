import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession } from '@/lib/auth/rbac';
import { NavbarClient } from './navbar-client';

export async function Navbar() {
  const session = await getServerSession();
  const isVerified = hasVerifiedSession(session);

  return (
    <NavbarClient
      session={{
        isAuthenticated: isVerified,
        role: isVerified ? session.role : undefined,
        profile:
          isVerified && session.profile
            ? {
                full_name: session.profile.full_name,
                email: session.profile.email,
              }
            : null,
      }}
    />
  );
}
