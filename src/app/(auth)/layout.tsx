import { redirect } from 'next/navigation';
import { getPortalHomePath, getServerSession } from '@/lib/auth/session';
import { Navbar } from '@/components/ui/navbar';
import { Footer } from '@/components/ui/footer';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';
import { MaintenanceGuard } from '@/components/maintenance/maintenance-guard';
import { MaintenanceScreen } from '@/components/maintenance/maintenance-screen';

export const dynamic = 'force-dynamic';

export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  const [session, maintenance] = await Promise.all([
    getServerSession(),
    getMaintenanceState(),
  ]);
  if (session.isAuthenticated) {
    redirect(getPortalHomePath(session.role));
  }

  if (maintenance.enabled) {
    return (
      <MaintenanceScreen
        supportHotline={maintenance.supportHotline}
        supportEmail={maintenance.supportEmail}
        portalType="public"
      />
    );
  }

  return (
    <MaintenanceGuard
      initialEnabled={maintenance.enabled}
      supportHotline={maintenance.supportHotline}
      supportEmail={maintenance.supportEmail}
      portalType="public"
    >
      <div className="min-h-screen flex flex-col bg-surface-muted/40">
        <Navbar />
        <main className="flex-1 flex flex-col">{children}</main>
        <Footer />
      </div>
    </MaintenanceGuard>
  );
}
