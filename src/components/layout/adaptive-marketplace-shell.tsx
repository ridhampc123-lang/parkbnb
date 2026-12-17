import { cookies } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { hasVerifiedSession, isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { notificationService } from '@/lib/notifications/notification-service';
import { Navbar } from '@/components/ui/navbar';
import { Footer } from '@/components/ui/footer';
import { UserNavbar } from '@/components/layout/user-navbar';
import { UserFooter } from '@/components/layout/user-footer';
import { HostNavbar } from '@/components/layout/host-navbar';
import { HostFooter } from '@/components/layout/host-footer';
import { HostBottomNav } from '@/components/layout/host-bottom-nav';
import { CustomerBottomNav } from '@/components/layout/customer-bottom-nav';
import { legalRepository } from '@/lib/legal/legal-repository';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';
import { MaintenanceGuard } from '@/components/maintenance/maintenance-guard';
import { MaintenanceScreen } from '@/components/maintenance/maintenance-screen';

/**
 * Shared layout shell for shared marketplace/info routes:
 * Ensures authenticated owners and customers remain inside their dedicated portal shell
 * instead of reverting to the public marketing navigation.
 */
export async function AdaptiveMarketplaceShell({
  children,
}: {
  children: React.ReactNode;
}) {
  const [session, legalSettings, maintenance] = await Promise.all([
    getServerSession(),
    legalRepository.getBusinessSettings(),
    getMaintenanceState(),
  ]);
  const isVerified = hasVerifiedSession(session);

  if (maintenance.enabled && !(isVerified && isStaffRole(session.role))) {
    const portalType =
      isVerified && session.role === 'provider'
        ? 'host'
        : isVerified && session.role === 'customer'
          ? 'customer'
          : 'public';
    return (
      <MaintenanceScreen
        supportHotline={maintenance.supportHotline}
        supportEmail={maintenance.supportEmail}
        portalType={portalType}
      />
    );
  }

  if (isVerified && session.user && session.profile) {
    if (session.role === 'provider') {
      const provider = await repository.getProviderProfile(session.user.id);
      return (
        <MaintenanceGuard
          initialEnabled={maintenance.enabled}
          supportHotline={maintenance.supportHotline}
          supportEmail={maintenance.supportEmail}
          portalType="host"
        >
          <div className="min-h-screen flex flex-col bg-background text-foreground pb-20 md:pb-0">
            <HostNavbar
              user={{
                id: session.user.id,
                fullName: session.profile.full_name || 'Host',
                email: session.profile.email || '',
                role: session.role,
                verificationStatus: provider?.verification_status,
              }}
            />
            <main className="flex-1 flex flex-col">{children}</main>
            <HostFooter />
            <HostBottomNav />
          </div>
        </MaintenanceGuard>
      );
    }

    if (session.role === 'customer') {
      const cookieStore = await cookies();
      const cityLabel =
        cookieStore.get('parkbnb_city_name')?.value ||
        session.profile?.preferred_city ||
        null;
      const inbox = await notificationService.getUserNotifications(session.user.id, 1, {
        unreadOnly: true,
      });
      const unreadAlerts = inbox.unreadCount;

      return (
        <MaintenanceGuard
          initialEnabled={maintenance.enabled}
          supportHotline={maintenance.supportHotline}
          supportEmail={maintenance.supportEmail}
          portalType="customer"
        >
          <div className="min-h-screen flex flex-col bg-background text-foreground pb-20 md:pb-0">
            <UserNavbar
              user={{
                id: session.user.id,
                fullName: session.profile?.full_name || 'Driver',
                email: session.profile?.email || '',
                role: session.role,
              }}
            />
            <main className="flex-1 flex flex-col">{children}</main>
            <UserFooter initialCityLabel={cityLabel} />
            <CustomerBottomNav isAuthenticated unreadAlertsCount={unreadAlerts} />
          </div>
        </MaintenanceGuard>
      );
    }
  }

  return (
    <MaintenanceGuard
      initialEnabled={maintenance.enabled}
      supportHotline={maintenance.supportHotline}
      supportEmail={maintenance.supportEmail}
      portalType="public"
    >
      <div className="min-h-screen flex flex-col pb-20 md:pb-0">
        <Navbar />
        <main className="flex-1 flex flex-col">{children}</main>
        <Footer operatorName={legalSettings.legal_entity_name} />
        <CustomerBottomNav
          isAuthenticated={isVerified}
          userRole={isVerified ? session.role : undefined}
        />
      </div>
    </MaintenanceGuard>
  );
}
