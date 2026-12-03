export type ParsedVideoSource =
  | { kind: 'youtube'; embedUrl: string; thumbnailUrl: string }
  | { kind: 'vimeo'; embedUrl: string }
  | { kind: 'direct'; videoUrl: string }
  | { kind: 'invalid' };

/**
 * Safely validates and converts a video URL into a safe embed or direct stream descriptor.
 * Rejects unsafe schemes (e.g., javascript:, vbscript:) while supporting YouTube, Vimeo,
 * Supabase Storage URLs, direct MP4/WebM streams, and inline uploaded video data URLs.
 */
export function parseGuideVideoUrl(rawUrl?: string | null): ParsedVideoSource | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  const trimmed = rawUrl.trim();

  if (trimmed.startsWith('data:video/')) {
    return { kind: 'direct', videoUrl: trimmed };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { kind: 'invalid' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { kind: 'invalid' };
  }

  const host = parsed.hostname.toLowerCase();

  // YouTube standard, short, embed, and shorts links
  if (host.includes('youtube.com') || host === 'youtu.be' || host === 'www.youtu.be') {
    let videoId = '';
    if (host.includes('youtu.be')) {
      videoId = parsed.pathname.replace(/^\//, '').split('/')[0] || '';
    } else if (parsed.pathname.startsWith('/embed/')) {
      videoId = parsed.pathname.split('/')[2] || '';
    } else if (parsed.pathname.startsWith('/shorts/')) {
      videoId = parsed.pathname.split('/')[2] || '';
    } else {
      videoId = parsed.searchParams.get('v') || '';
    }

    const sanitizedId = videoId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!sanitizedId) return { kind: 'invalid' };

    return {
      kind: 'youtube',
      embedUrl: `https://www.youtube.com/embed/${sanitizedId}?rel=0`,
      thumbnailUrl: `https://img.youtube.com/vi/${sanitizedId}/hqdefault.jpg`,
    };
  }

  // Vimeo links
  if (host.includes('vimeo.com')) {
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1] || '';
    const vimeoId = last.replace(/[^0-9]/g, '');
    if (!vimeoId) return { kind: 'invalid' };

    return {
      kind: 'vimeo',
      embedUrl: `https://player.vimeo.com/video/${vimeoId}`,
    };
  }

  // Direct MP4 / WebM / OGG / Storage video URL
  return {
    kind: 'direct',
    videoUrl: parsed.toString(),
  };
}
