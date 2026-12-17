import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { redirect } from 'next/navigation';
import { SupportClient } from './support-client';

export const dynamic = 'force-dynamic';

export default async function CustomerSupportPage() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    redirect('/login');
  }

  const tickets = await repository.getSupportTicketsByUser(session.user.id);

  return <SupportClient initialTickets={tickets} />;
}
