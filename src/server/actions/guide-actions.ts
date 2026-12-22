'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { getServerSession } from '@/lib/auth/session';
import { isStaffRole } from '@/lib/auth/rbac';
import { repository } from '@/lib/db/supabase-repository';
import { parseGuideVideoUrl } from '@/lib/guides/video-utils';
import { realtimeBus } from '@/lib/realtime/event-bus';

const guideSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(4, 'Title must be at least 4 characters').max(140),
  content_type: z.enum(['video', 'post']),
  category: z.enum(['driver', 'host', 'safety', 'general']),
  summary: z.string().min(10, 'Summary must be at least 10 characters').max(320),
  body: z.string().max(8000).default(''),
  video_url: z.string().optional().nullable(),
  thumbnail_url: z.string().optional().nullable(),
  duration_label: z.string().max(40).optional().nullable(),
  display_order: z.coerce.number().int().min(0).max(999).default(0),
  is_published: z.boolean().default(true),
});

async function requireGuideAdminSession() {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user || !isStaffRole(session.role)) {
    return null;
  }
  return session;
}

export async function saveHowItWorksGuideAction(input: z.input<typeof guideSchema>) {
  const session = await requireGuideAdminSession();
  if (!session) {
    return { error: 'Unauthorized: Admin privileges required.' };
  }

  const parsed = guideSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message || 'Invalid guide details.' };
  }

  const data = parsed.data;
  let resolvedThumbnail = data.thumbnail_url?.trim() || null;

  if (data.content_type === 'video') {
    const videoSource = parseGuideVideoUrl(data.video_url);
    if (!videoSource || videoSource.kind === 'invalid') {
      return {
        error: 'Please provide a valid YouTube, Vimeo, or MP4/WebM video URL (or upload a video file).',
      };
    }
    if (!resolvedThumbnail && videoSource.kind === 'youtube') {
      resolvedThumbnail = videoSource.thumbnailUrl;
    }
  } else if (data.body.trim().length < 20) {
    return {
      error: 'Guide post body must contain at least 20 characters so customers get clear instructions.',
    };
  }

  try {
    const result = await repository.upsertHowItWorksGuide({
      id: data.id || undefined,
      title: data.title,
      content_type: data.content_type,
      category: data.category,
      summary: data.summary,
      body: data.body || data.summary,
      video_url: data.content_type === 'video' ? data.video_url?.trim() || null : null,
      thumbnail_url: resolvedThumbnail,
      duration_label:
        data.duration_label?.trim() ||
        (data.content_type === 'video' ? '2 min video' : '2 min read'),
      display_order: data.display_order,
      is_published: data.is_published,
      created_by: session.user?.id || null,
    });

    await repository.recordAuditLog({
      operator_email: session.profile?.email || 'admin@parkbnb.in',
      action: data.id ? 'GUIDE_UPDATED' : 'GUIDE_CREATED',
      category: 'settings',
      target_id: result.guide.id,
      target_name: result.guide.title,
      details: `${data.content_type.toUpperCase()} guide "${result.guide.title}" (${result.guide.category}) saved (${result.persistedToDb ? 'PostgreSQL' : 'Local store pending SQL migration'}).`,
    });

    revalidatePath('/how-it-works');
    revalidatePath('/admin/guides');

    realtimeBus.emit({
      domain: 'guide',
      action: data.id ? 'GUIDE_UPDATED' : 'GUIDE_CREATED',
      entityId: result.guide.id,
      isPublic: true,
    });

    return {
      success: true,
      guide: result.guide,
      persistedToDb: result.persistedToDb,
    };
  } catch (err: any) {
    return { error: err?.message || 'Failed to save guide.' };
  }
}

export async function toggleHowItWorksGuideAction(id: string, isPublished: boolean) {
  const session = await requireGuideAdminSession();
  if (!session) {
    return { error: 'Unauthorized: Admin privileges required.' };
  }

  try {
    const { guides } = await repository.getHowItWorksGuides(false);
    const target = guides.find((g) => g.id === id);
    if (!target) {
      return { error: 'Guide not found.' };
    }

    const result = await repository.upsertHowItWorksGuide({
      ...target,
      is_published: isPublished,
    });

    revalidatePath('/how-it-works');
    revalidatePath('/admin/guides');
    realtimeBus.emit({
      domain: 'guide',
      action: 'GUIDE_TOGGLED',
      entityId: id,
      isPublic: true,
      patch: { is_published: isPublished },
    });
    return { success: true, guide: result.guide };
  } catch (err: any) {
    return { error: err?.message || 'Failed to update publication status.' };
  }
}

export async function deleteHowItWorksGuideAction(id: string) {
  const session = await requireGuideAdminSession();
  if (!session) {
    return { error: 'Unauthorized: Admin privileges required.' };
  }

  try {
    const { guides } = await repository.getHowItWorksGuides(false);
    const target = guides.find((g) => g.id === id);

    await repository.deleteHowItWorksGuide(id);

    await repository.recordAuditLog({
      operator_email: session.profile?.email || 'admin@parkbnb.in',
      action: 'GUIDE_DELETED',
      category: 'settings',
      target_id: id,
      target_name: target?.title || id,
      details: `Removed How It Works guide "${target?.title || id}".`,
    });

    revalidatePath('/how-it-works');
    revalidatePath('/admin/guides');
    realtimeBus.emit({
      domain: 'guide',
      action: 'GUIDE_DELETED',
      entityId: id,
      isPublic: true,
    });
    return { success: true };
  } catch (err: any) {
    return { error: err?.message || 'Failed to delete guide.' };
  }
}
