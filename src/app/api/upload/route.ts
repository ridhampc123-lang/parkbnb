import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getServerSession } from '@/lib/auth/session';
import { getSupabaseServiceRoleClient } from '@/lib/supabase/service-role';
import { rejectIfMaintenanceForApi } from '@/lib/maintenance/maintenance-service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ALLOWED_IMAGE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/jpg',
  'image/heic',
]);

const ALLOWED_VIDEO_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

const MAX_IMAGE_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB
const MAX_VIDEO_SIZE_BYTES = 40 * 1024 * 1024; // 40 MB

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession();
    if (!session.isAuthenticated || !session.user) {
      return NextResponse.json({ error: 'Authentication required to upload media.' }, { status: 401 });
    }
    const maintRes = await rejectIfMaintenanceForApi(session.role);
    if (maintRes) return maintRes;

    const formData = await req.formData();
    const file = formData.get('file') as File | null;
    const scope = (formData.get('scope') as string) || 'spaces';

    if (!file) {
      return NextResponse.json({ error: 'No media file provided.' }, { status: 400 });
    }

    const mime = file.type.toLowerCase();
    const isImage = ALLOWED_IMAGE_TYPES.has(mime);
    const isVideo = ALLOWED_VIDEO_TYPES.has(mime);
    const isAdmin = session.role === 'admin' || session.role === 'super_admin' || session.role === 'operations_manager';

    if (isVideo && !isAdmin) {
      return NextResponse.json(
        { error: 'Only authorized admins can upload video guides.' },
        { status: 403 }
      );
    }

    if (!isImage && !isVideo) {
      return NextResponse.json(
        { error: isAdmin ? 'Invalid file format. Upload JPG, PNG, WebP images or MP4/WebM videos.' : 'Invalid file format. Please upload JPG, PNG, or WebP images.' },
        { status: 400 }
      );
    }

    const maxBytes = isVideo ? MAX_VIDEO_SIZE_BYTES : MAX_IMAGE_SIZE_BYTES;
    if (file.size > maxBytes) {
      return NextResponse.json(
        { error: `File exceeds maximum size of ${isVideo ? '40 MB' : '8 MB'}.` },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Generate unique sanitized filename
    const ext = file.name.split('.').pop()?.toLowerCase() || (isVideo ? 'mp4' : 'jpg');
    const uniqueId = crypto.randomBytes(8).toString('hex');
    const folder = scope === 'guides' && isAdmin ? 'guides' : 'spaces';
    const storagePath = `${folder}/${session.user.id}/${Date.now()}-${uniqueId}.${ext}`;

    // 1. Attempt upload to Supabase Storage bucket 'parking-photos'
    const supabase = getSupabaseServiceRoleClient();
    if (supabase) {
      try {
        const { error: uploadError } = await supabase.storage
          .from('parking-photos')
          .upload(storagePath, buffer, {
            contentType: file.type,
            upsert: true,
          });

        if (!uploadError) {
          const { data: urlData } = supabase.storage
            .from('parking-photos')
            .getPublicUrl(storagePath);

          if (urlData?.publicUrl) {
            return NextResponse.json({
              success: true,
              url: urlData.publicUrl,
              storagePath,
              name: file.name,
              size: file.size,
              mediaType: isVideo ? 'video' : 'image',
              storage: 'supabase',
            });
          }
        }
      } catch (err) {
        console.warn('[Upload] Supabase Storage upload fallback triggered:', err);
      }
    }

    if (isVideo && file.size > 6 * 1024 * 1024) {
      return NextResponse.json(
        { error: 'Video storage upload failed and file is too large for inline fallback. Paste a YouTube/Vimeo link or use a smaller MP4.' },
        { status: 400 }
      );
    }

    // 2. High-res Data-URL Fallback (guarantees zero-failure in local dev and staging without bucket provisioning)
    const base64Data = buffer.toString('base64');
    const dataUrl = `data:${file.type};base64,${base64Data}`;

    return NextResponse.json({
      success: true,
      url: dataUrl,
      storagePath: `data-url-${uniqueId}`,
      name: file.name,
      size: file.size,
      mediaType: isVideo ? 'video' : 'image',
      storage: 'inline_data',
    });
  } catch (err) {
    console.error('[Upload] Error processing image upload:', err);
    return NextResponse.json(
      { error: 'Server error processing image. Please try again.' },
      { status: 500 }
    );
  }
}
