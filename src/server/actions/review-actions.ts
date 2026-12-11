'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';

export async function submitReviewAction(params: {
  bookingId: string;
  rating: number;
  comment?: string;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'You must be signed in to submit a review.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  if (params.rating < 1 || params.rating > 5) {
    return { error: 'Rating must be between 1 and 5 stars.' };
  }

  const store = getLocalStore();
  const booking = (await repository.getBookingById(params.bookingId)) || store.getBookingById(params.bookingId);
  if (!booking) {
    return { error: 'Booking not found.' };
  }

  if (booking.customer_id !== session.user.id && session.role !== 'admin') {
    return { error: 'You can only review bookings made on your own account.' };
  }

  if (booking.status !== 'completed' && booking.status !== 'confirmed' && booking.status !== 'active') {
    return { error: 'Reviews can only be submitted for valid bookings.' };
  }

  // Prevent duplicate reviews for the same booking
  const existing = await repository.getReviewByBookingId(booking.id);
  if (existing) {
    return { error: 'You have already submitted a review for this booking.', review: existing };
  }

  try {
    const review = await repository.createReview({
      booking_id: booking.id,
      space_id: booking.space_id,
      customer_id: session.user.id,
      rating: params.rating,
      comment: params.comment ? params.comment.trim() : null,
      is_approved: true,
    });

    // Revalidate owner, customer, and public listing views
    revalidatePath('/host/reviews');
    revalidatePath('/host');
    revalidatePath('/host/spaces');
    revalidatePath(`/host/spaces/${booking.space_id}`);
    revalidatePath(`/parking/${booking.space_id}`);
    revalidatePath('/account/bookings');
    revalidatePath(`/account/bookings/${booking.id}`);

    realtimeBus.emit({
      domain: 'review',
      action: 'review_created',
      entityId: review.id,
      bookingId: booking.id,
      spaceId: booking.space_id,
      customerId: booking.customer_id,
      providerId: booking.provider_id,
      isPublic: true,
    });

    return { success: true, review };
  } catch (err: any) {
    return { error: err?.message || 'Unable to save review to database. Please try again.' };
  }
}
