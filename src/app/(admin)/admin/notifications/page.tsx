import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { notificationService } from '@/lib/notifications/notification-service';
import { NotificationCenter } from '@/components/notifications/notification-center';
import { AdminNotificationTester } from '@/components/admin/admin-notification-tester';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Admin Alert Centre | ParkBnB',
};

export default async function AdminNotificationsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user || !isStaffRole(session.role)) {
    redirect('/admin/login');
  }

  const [inbox, preferences, devices] = await Promise.all([
    notificationService.getUserNotifications(session.user.id, 80),
    notificationService.getPreferences(session.user.id),
    notificationService.getUserDevicesForClient(session.user.id, false),
  ]);

  return (
    <div className="space-y-6">
      <div className="bg-surface text-foreground rounded-card p-5 sm:p-6 border border-border">
        <NotificationCenter
          userId={session.user.id}
          portalTitle="Admin Operations"
          initialNotifications={inbox.notifications}
          initialPreferences={preferences}
          initialDevices={devices}
        />
      </div>
      <AdminNotificationTester />
    </div>
  );
}
