import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { getPortalHomePath, hasVerifiedSession, isStaffRole } from '@/lib/auth/rbac';
import { redirect } from 'next/navigation';
import { UserNavbar } from '@/components/layout/user-navbar';
import { UserFooter } from '@/components/layout/user-footer';
import { CustomerBottomNav } from '@/components/layout/customer-bottom-nav';
import { CustomerContextBar } from '@/components/layout/customer-context-bar';
import { notificationService } from '@/lib/notifications/notification-service';
import { legalRepository } from '@/lib/legal/legal-repository';
import { ReconsentBanner } from '@/components/legal/reconsent-banner';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';
import { MaintenanceGuard } from '@/components/maintenance/maintenance-guard';
import { MaintenanceScreen } from '@/components/maintenance/maintenance-screen';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function CustomerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const [session, maintenance] = await Promise.all([
    getServerSession(),
    getMaintenanceState(),
  ]);
  if (!hasVerifiedSession(session) || !session.user || !session.profile) {
    redirect('/login');
  }
  if (isStaffRole(session.role)) {
    redirect('/admin');
  }
  if (session.role === 'provider') {
    redirect('/host');
  }
  if (session.role !== 'customer') {
    redirect(getPortalHomePath(session.role));
  }

  if (maintenance.enabled) {
    return (
      <MaintenanceScreen
        supportHotline={maintenance.supportHotline}
        supportEmail={maintenance.supportEmail}
        portalType="customer"
      />
    );
  }

  const cookieStore = await cookies();
  const initialCityName =
    cookieStore.get('parkbnb_city_name')?.value ||
    session.profile.preferred_city ||
    null;

  let unreadAlerts = 0;
  let reconsentDocs: Awaited<ReturnType<typeof legalRepository.getReconsentRequiredDocuments>> = [];
  try {
    const [inbox, docs] = await Promise.all([
      notificationService.getUserNotifications(session.user.id, 1, { unreadOnly: true }),
      legalRepository.getReconsentRequiredDocuments(session.user.id),
    ]);
    unreadAlerts = inbox.unreadCount;
    reconsentDocs = docs;
  } catch {
    unreadAlerts = 0;
  }
  const firstName = session.profile.full_name?.split(' ')[0] || 'Driver';

  return (
    <MaintenanceGuard
      initialEnabled={maintenance.enabled}
      supportHotline={maintenance.supportHotline}
      supportEmail={maintenance.supportEmail}
      portalType="customer"
    >
      <div className="min-h-screen flex flex-col bg-background text-foreground pb-20 md:pb-0">
      {/* Dedicated Customer / Driver Portal Navbar */}
      <UserNavbar
        user={{
          id: session.user?.id || '',
          fullName: session.profile?.full_name || 'Driver',
          email: session.profile?.email || '',
          role: session.role,
        }}
      />

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl mx-auto w-full px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4 sm:space-y-6">
        {/* Dynamic City-Aware Context Subheader Bar */}
        <CustomerContextBar firstName={firstName} initialCityName={initialCityName} />

        {reconsentDocs.length > 0 && (
          <ReconsentBanner
            pendingDocs={reconsentDocs.map((d) => ({
              document_type: d.document_type as any,
              title: d.title,
              version: d.version,
              slug: d.slug,
            }))}
          />
        )}

        {/* Content View */}
        <div>{children}</div>
      </main>

      {/* Dedicated Customer / Driver Footer on Desktop */}
      <div className="hidden md:block">
        <UserFooter initialCityLabel={initialCityName} />
      </div>

      {/* Mobile-First Persistent Bottom Navigation */}
      <CustomerBottomNav
        isAuthenticated
        unreadAlertsCount={unreadAlerts}
        userRole={session.role}
      />
      </div>
    </MaintenanceGuard>
  );
}
