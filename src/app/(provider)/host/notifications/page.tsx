import { redirect } from 'next/navigation';
import { getServerSession } from '@/lib/auth/session';
import { notificationService } from '@/lib/notifications/notification-service';
import { NotificationCenter } from '@/components/notifications/notification-center';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Host Notification Centre | ParkBnB',
};

export default async function HostNotificationsPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const [inbox, preferences, devices] = await Promise.all([
    notificationService.getUserNotifications(session.user.id, 80),
    notificationService.getPreferences(session.user.id),
    notificationService.getUserDevicesForClient(session.user.id, false),
  ]);

  return (
    <NotificationCenter
      userId={session.user.id}
      portalTitle="Host"
      initialNotifications={inbox.notifications}
      initialPreferences={preferences}
      initialDevices={devices}
    />
  );
}
