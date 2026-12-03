import { cookies } from 'next/headers';
import { getServerSession } from '@/lib/auth/session';
import { redirect } from 'next/navigation';
import { UserNavbar } from '@/components/layout/user-navbar';
import { UserFooter } from '@/components/layout/user-footer';
import { CustomerBottomNav } from '@/components/layout/customer-bottom-nav';
import { CustomerContextBar } from '@/components/layout/customer-context-bar';
import { notificationService } from '@/lib/notifications/notification-service';

export const dynamic = 'force-dynamic';

export default async function CustomerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated) {
    redirect('/login');
  }
  if (session.role === 'provider') {
    redirect('/host');
  }

  const cookieStore = await cookies();
  const initialCityName =
    cookieStore.get('parkbnb_city_name')?.value ||
    session.profile?.preferred_city ||
    null;

  const inbox = session.user?.id
    ? await notificationService.getUserNotifications(session.user.id, 30)
    : { unreadCount: 0 };
  const unreadAlerts = inbox.unreadCount;
  const firstName = session.profile?.full_name?.split(' ')[0] || 'Driver';

  return (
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

        {/* Content View */}
        <div>{children}</div>
      </main>

      {/* Dedicated Customer / Driver Footer on Desktop */}
      <div className="hidden md:block">
        <UserFooter initialCityLabel={initialCityName} />
      </div>

      {/* Mobile-First Persistent Bottom Navigation */}
      <CustomerBottomNav isAuthenticated unreadAlertsCount={unreadAlerts} />
    </div>
  );
}
