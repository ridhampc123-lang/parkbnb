'use server';

import crypto from 'crypto';
import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { SupportTicket } from '@/types/database';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';

export async function createSupportTicketAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'You must be signed in to submit a support request.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const subject = ((formData.get('subject') as string) || '').trim();
  const category = ((formData.get('category') as string) || 'general').trim() || 'general';
  const booking_id = ((formData.get('booking_id') as string) || '').trim() || undefined;
  const description = ((formData.get('description') as string) || '').trim();
  const priority = (formData.get('priority') as 'low' | 'medium' | 'high' | 'urgent') || 'medium';

  if (!subject || subject.length < 5) {
    return { error: 'Please enter a descriptive subject for your ticket (min 5 characters).' };
  }

  const now = new Date().toISOString();
  const ticketNum = 'TKT-' + Math.floor(100000 + Math.random() * 900000);
  const ticketId = crypto.randomUUID();

  const initialMessages = description
    ? [
        {
          id: crypto.randomUUID(),
          sender_id: session.user.id,
          sender_role: session.role,
          sender_name:
            session.profile?.full_name || (session.role === 'provider' ? 'Host' : 'Driver'),
          body: description,
          message: description,
          created_at: now,
        },
      ]
    : [];

  const ticket: SupportTicket = {
    id: ticketId,
    ticket_number: ticketNum,
    user_id: session.user.id,
    booking_id,
    subject,
    category,
    priority,
    status: 'open',
    messages: initialMessages,
    created_at: now,
    updated_at: now,
  };

  let created: SupportTicket;
  try {
    created = await repository.createSupportTicket(ticket);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unable to submit support ticket.';
    return { error: message };
  }

  revalidatePath('/account/support');
  revalidatePath('/host/support');
  revalidatePath('/admin/disputes');
  revalidatePath('/admin', 'layout');
  revalidatePath('/admin');

  realtimeBus.emit({
    domain: 'dispute',
    action: 'ticket_created',
    entityId: created.id,
    bookingId: created.booking_id || undefined,
    userId: session.user.id,
  });

  return { success: true, ticket: created };
}
