import type { Metadata } from 'next';
import { getServerSession } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { hasVerifiedSession, isStaffRole, hasPermission } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { getSupabaseConfigStatus } from '@/lib/supabase/config';
import { getMaintenanceState } from '@/lib/maintenance/maintenance-service';
import { AdminSidebar } from '@/components/layout/admin-sidebar';
import { AdminMaintenanceToggle } from '@/components/admin/admin-maintenance-toggle';
import { Database, ShieldCheck } from 'lucide-react';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession();

  // Strict Server-Side Security Guard: Redirect directly to Dedicated Admin Login
  if (!hasVerifiedSession(session) || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [metrics, maintenanceState] = await Promise.all([
    repository.getAdminMetrics(),
    getMaintenanceState(true),
  ]);
  const store = getLocalStore();
  const dbStatus = getSupabaseConfigStatus();
  const canToggleMaintenance = hasPermission(session, 'admin:full_access');

  return (
    <div className="min-h-screen md:h-screen md:overflow-hidden bg-slate-950 text-slate-100 flex flex-col md:flex-row antialiased selection:bg-purple-600 selection:text-white">
      {/* Responsive Admin Sidebar (Desktop sticky viewport sidebar + Mobile drawer) */}
      <AdminSidebar
        operator={{
          id: session.user?.id || '',
          fullName: session.profile?.full_name || 'ParkBnB Administrator',
          email: session.profile?.email || 'admin@parkbnb.in',
          role: session.role,
        }}
        metrics={{
          pendingVerifications: metrics.pendingVerifications ?? metrics.pendingListings ?? 0,
          openDisputes: metrics.openDisputes || 0,
        }}
        isDbConfigured={dbStatus.isConfigured}
        maintenanceMode={maintenanceState.enabled}
      />

      {/* Main Content Area (scrolls independently from sidebar on desktop) */}
      <div className="flex-1 flex flex-col min-w-0 md:h-full md:overflow-hidden">
        {/* Top System Health Bar */}
        <header className="h-14 border-b border-slate-800 bg-slate-900/60 backdrop-blur px-4 sm:px-6 flex items-center justify-between text-xs shrink-0 sticky top-0 md:static z-20">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
              <span className="font-mono text-slate-300 font-semibold text-[11px] sm:text-xs">
                PARKBNB OPS NODE
              </span>
            </div>

            <AdminMaintenanceToggle
              initialEnabled={maintenanceState.enabled}
              canToggle={canToggleMaintenance}
            />
          </div>

          <div className="flex items-center gap-3 sm:gap-5 text-slate-400 font-mono text-[11px]">
            <div className="flex items-center gap-1.5">
              <Database className="w-3.5 h-3.5 text-emerald-400" />
              <span className="hidden sm:inline">DB:</span>
              <span className="text-slate-300 font-semibold">
                {dbStatus.isConfigured ? 'Supabase' : 'Local Store'}
              </span>
            </div>

            <div className="hidden sm:flex items-center gap-1.5 text-emerald-400">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Audit Active</span>
            </div>
          </div>
        </header>

        {/* Page Children with independent vertical scrolling on desktop */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 md:overflow-y-auto overscroll-contain">
          {children}
        </main>
      </div>
    </div>
  );
}
