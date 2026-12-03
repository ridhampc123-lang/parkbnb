'use client';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import {
  Video,
  FileText,
  Plus,
  Pencil,
  Trash2,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  Upload,
  Loader2,
  ExternalLink,
  Copy,
  Check,
  Database,
  PlayCircle,
  X,
} from 'lucide-react';
import {
  GuideAudienceCategory,
  GuideContentType,
  HowItWorksGuide,
} from '@/types/database';
import {
  saveHowItWorksGuideAction,
  toggleHowItWorksGuideAction,
  deleteHowItWorksGuideAction,
} from '@/server/actions/guide-actions';
import { parseGuideVideoUrl } from '@/lib/guides/video-utils';

const MIGRATION_SQL = `CREATE TABLE IF NOT EXISTS public.how_it_works_guides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('video', 'post')) DEFAULT 'post',
  category text NOT NULL CHECK (category IN ('driver', 'host', 'safety', 'general')) DEFAULT 'general',
  summary text NOT NULL,
  body text NOT NULL DEFAULT '',
  video_url text,
  thumbnail_url text,
  duration_label text,
  display_order integer NOT NULL DEFAULT 0,
  is_published boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.how_it_works_guides ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public can view published guides" ON public.how_it_works_guides FOR SELECT USING (is_published = true);
CREATE POLICY "Admin staff can manage all guides" ON public.how_it_works_guides FOR ALL TO authenticated USING (EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role IN ('super_admin', 'admin', 'operations_manager')));`;

const CATEGORY_LABELS: Record<GuideAudienceCategory, string> = {
  driver: 'For Drivers',
  host: 'For Parking Owners',
  safety: 'Safety & Gate Access',
  general: 'General Platform',
};

export function GuidesAdminClient({
  initialGuides,
  tableMissing,
}: {
  initialGuides: HowItWorksGuide[];
  tableMissing: boolean;
}) {
  const [guides, setGuides] = useState<HowItWorksGuide[]>(initialGuides);
  const [filterType, setFilterType] = useState<'all' | GuideContentType>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Modal editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [contentType, setContentType] = useState<GuideContentType>('video');
  const [category, setCategory] = useState<GuideAudienceCategory>('driver');
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [body, setBody] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const [thumbnailUrl, setThumbnailUrl] = useState('');
  const [durationLabel, setDurationLabel] = useState('');
  const [displayOrder, setDisplayOrder] = useState(1);
  const [isPublished, setIsPublished] = useState(true);

  const [saving, setSaving] = useState(false);
  const [uploadingVideo, setUploadingVideo] = useState(false);
  const [uploadingThumb, setUploadingThumb] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [copiedSql, setCopiedSql] = useState(false);

  const filteredGuides = useMemo(() => {
    return guides.filter((g) => {
      if (filterType !== 'all' && g.content_type !== filterType) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          g.title.toLowerCase().includes(q) ||
          g.summary.toLowerCase().includes(q) ||
          g.category.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [guides, filterType, searchQuery]);

  const parsedPreview = useMemo(() => {
    if (contentType !== 'video') return null;
    return parseGuideVideoUrl(videoUrl);
  }, [contentType, videoUrl]);

  const openCreateModal = (type: GuideContentType) => {
    setEditingId(null);
    setContentType(type);
    setCategory('driver');
    setTitle('');
    setSummary('');
    setBody('');
    setVideoUrl('');
    setThumbnailUrl('');
    setDurationLabel(type === 'video' ? '2 min video' : '3 min read');
    setDisplayOrder(guides.length + 1);
    setIsPublished(true);
    setFeedback(null);
    setEditorOpen(true);
  };

  const openEditModal = (guide: HowItWorksGuide) => {
    setEditingId(guide.id);
    setContentType(guide.content_type);
    setCategory(guide.category);
    setTitle(guide.title);
    setSummary(guide.summary);
    setBody(guide.body || '');
    setVideoUrl(guide.video_url || '');
    setThumbnailUrl(guide.thumbnail_url || '');
    setDurationLabel(guide.duration_label || '');
    setDisplayOrder(guide.display_order || 0);
    setIsPublished(guide.is_published);
    setFeedback(null);
    setEditorOpen(true);
  };

  async function handleFileUpload(file: File, target: 'video' | 'thumbnail') {
    if (target === 'video') setUploadingVideo(true);
    else setUploadingThumb(true);
    setFeedback(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('scope', 'guides');

      const res = await fetch('/api/upload', {
        method: 'POST',
        body: formData,
      });
      const json = await res.json();
      if (!res.ok || !json.success || !json.url) {
        setFeedback({ type: 'error', text: json.error || 'Media upload failed.' });
        return;
      }

      if (target === 'video') {
        setVideoUrl(json.url);
      } else {
        setThumbnailUrl(json.url);
      }
      setFeedback({
        type: 'success',
        text: `${target === 'video' ? 'Video' : 'Thumbnail image'} uploaded successfully.`,
      });
    } catch {
      setFeedback({ type: 'error', text: 'Network error during file upload.' });
    } finally {
      if (target === 'video') setUploadingVideo(false);
      else setUploadingThumb(false);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);

    const res = await saveHowItWorksGuideAction({
      id: editingId || undefined,
      title,
      content_type: contentType,
      category,
      summary,
      body,
      video_url: contentType === 'video' ? videoUrl : null,
      thumbnail_url: thumbnailUrl || null,
      duration_label: durationLabel || null,
      display_order: Number(displayOrder) || 0,
      is_published: isPublished,
    });

    setSaving(false);

    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
      return;
    }

    if (res.guide) {
      setGuides((prev) => {
        const exists = prev.some((g) => g.id === res.guide!.id);
        const next = exists
          ? prev.map((g) => (g.id === res.guide!.id ? res.guide! : g))
          : [...prev, res.guide!];
        return [...next].sort((a, b) => a.display_order - b.display_order);
      });
      setEditorOpen(false);
      setFeedback({
        type: 'success',
        text: `Guide "${res.guide.title}" saved and published to /how-it-works.`,
      });
    }
  }

  async function handleTogglePublish(guide: HowItWorksGuide) {
    const res = await toggleHowItWorksGuideAction(guide.id, !guide.is_published);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
      return;
    }
    if (res.guide) {
      setGuides((prev) => prev.map((g) => (g.id === guide.id ? res.guide! : g)));
    }
  }

  async function handleDelete(guide: HowItWorksGuide) {
    if (!confirm(`Delete guide "${guide.title}" permanently?`)) return;
    const res = await deleteHowItWorksGuideAction(guide.id);
    if (res.error) {
      setFeedback({ type: 'error', text: res.error });
      return;
    }
    setGuides((prev) => prev.filter((g) => g.id !== guide.id));
    setFeedback({ type: 'success', text: `Deleted "${guide.title}".` });
  }

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(MIGRATION_SQL);
      setCopiedSql(true);
      setTimeout(() => setCopiedSql(false), 2500);
    } catch {}
  };

  const videoCount = guides.filter((g) => g.content_type === 'video').length;
  const postCount = guides.filter((g) => g.content_type === 'post').length;
  const publishedCount = guides.filter((g) => g.is_published).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <span className="text-[11px] font-bold uppercase tracking-wider text-purple-400">
            Customer & Host Education CMS
          </span>
          <h1 className="text-2xl font-black text-white mt-0.5">
            How It Works — Videos & Guide Posts
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Publish walkthrough videos and step-by-step posts so drivers and parking owners understand the platform immediately.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/how-it-works"
            target="_blank"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-control text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>View Public Page</span>
          </Link>
          <button
            type="button"
            onClick={() => openCreateModal('video')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-control text-xs font-bold bg-purple-600 hover:bg-purple-500 text-white shadow transition-colors"
          >
            <Video className="w-3.5 h-3.5" />
            <span>Add Video Guide</span>
          </button>
          <button
            type="button"
            onClick={() => openCreateModal('post')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-control text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Write Guide Post</span>
          </button>
        </div>
      </div>

      {/* PostgreSQL Migration Notice if table not provisioned yet */}
      {tableMissing && (
        <div className="p-4 rounded-card bg-amber-950/40 border border-amber-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-amber-200">
            <Database className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div>
              <strong className="text-amber-100">Supabase Table Pending Migration:</strong> Guides work immediately in local storage, and will sync directly to PostgreSQL once{' '}
              <code className="px-1.5 py-0.5 rounded bg-slate-900 text-amber-300 font-mono">
                20261202000001_how_it_works_guides.sql
              </code>{' '}
              is run in your Supabase SQL Editor.
            </div>
          </div>
          <button
            type="button"
            onClick={handleCopySql}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-100 text-xs font-bold shrink-0 transition-colors"
          >
            {copiedSql ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copiedSql ? 'SQL Copied!' : 'Copy SQL Migration'}</span>
          </button>
        </div>
      )}

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`p-3.5 rounded-control border text-xs flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-950/50 border-emerald-500/30 text-emerald-200'
              : 'bg-rose-950/50 border-rose-500/30 text-rose-200'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* Metrics Row */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bg-slate-900 border border-slate-800 rounded-card p-4">
          <div className="text-[10px] uppercase font-bold text-slate-400">Total Guides</div>
          <div className="text-2xl font-black text-white mt-1">{guides.length}</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-card p-4">
          <div className="text-[10px] uppercase font-bold text-slate-400">Video Walkthroughs</div>
          <div className="text-2xl font-black text-purple-400 mt-1">{videoCount}</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-card p-4">
          <div className="text-[10px] uppercase font-bold text-slate-400">Written Posts</div>
          <div className="text-2xl font-black text-emerald-400 mt-1">{postCount}</div>
        </div>
        <div className="bg-slate-900 border border-slate-800 rounded-card p-4">
          <div className="text-[10px] uppercase font-bold text-slate-400">Live Published</div>
          <div className="text-2xl font-black text-amber-400 mt-1">{publishedCount}</div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          {(['all', 'video', 'post'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setFilterType(t)}
              className={`px-3 py-1.5 rounded-control text-xs font-bold transition-colors border ${
                filterType === t
                  ? 'bg-purple-600/20 text-purple-200 border-purple-500/40'
                  : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
              }`}
            >
              {t === 'all' ? 'All Content' : t === 'video' ? 'Videos Only' : 'Posts Only'}
            </button>
          ))}
        </div>

        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search guides by title or topic..."
          className="px-3.5 py-2 text-xs bg-slate-900 border border-slate-800 rounded-control text-white placeholder:text-slate-500 focus:outline-none focus:border-purple-500 w-full sm:w-72"
        />
      </div>

      {/* Guides List */}
      {filteredGuides.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-card p-12 text-center space-y-3">
          <PlayCircle className="w-10 h-10 text-slate-500 mx-auto" />
          <div className="text-sm font-bold text-white">No guides match your filter</div>
          <p className="text-xs text-slate-400 max-w-md mx-auto">
            Click &quot;Add Video Guide&quot; or &quot;Write Guide Post&quot; above to publish clear instructions for customers and parking hosts.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filteredGuides.map((guide) => (
            <div
              key={guide.id}
              className="bg-slate-900 border border-slate-800 rounded-card p-5 flex flex-col justify-between gap-4 hover:border-slate-700 transition-colors"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        guide.content_type === 'video'
                          ? 'bg-purple-500/20 text-purple-300 border border-purple-500/30'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}
                    >
                      {guide.content_type === 'video' ? (
                        <Video className="w-3 h-3" />
                      ) : (
                        <FileText className="w-3 h-3" />
                      )}
                      {guide.content_type === 'video' ? 'Video' : 'Post'}
                    </span>

                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-300 border border-slate-700">
                      {CATEGORY_LABELS[guide.category] || guide.category}
                    </span>

                    <span className="text-[10px] font-mono text-slate-500">
                      Order #{guide.display_order}
                    </span>
                  </div>

                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      guide.is_published
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-slate-800 text-slate-400 border border-slate-700'
                    }`}
                  >
                    {guide.is_published ? 'Published' : 'Hidden Draft'}
                  </span>
                </div>

                <div>
                  <h3 className="text-sm font-bold text-white leading-snug">{guide.title}</h3>
                  <p className="text-xs text-slate-400 mt-1 line-clamp-2">{guide.summary}</p>
                </div>

                {guide.video_url && (
                  <div className="text-[11px] font-mono text-purple-300 bg-slate-950/70 px-2.5 py-1.5 rounded border border-slate-800 truncate">
                    Video: {guide.video_url}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-800 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => handleTogglePublish(guide)}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white transition-colors"
                >
                  {guide.is_published ? (
                    <>
                      <EyeOff className="w-3.5 h-3.5 text-amber-400" />
                      <span>Unpublish</span>
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Publish Live</span>
                    </>
                  )}
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openEditModal(guide)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-control bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold transition-colors"
                  >
                    <Pencil className="w-3 h-3" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(guide)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-control bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 border border-rose-500/20 text-xs font-semibold transition-colors"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Editor Modal */}
      {editorOpen && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-bold text-white flex items-center gap-2">
                {contentType === 'video' ? (
                  <Video className="w-4 h-4 text-purple-400" />
                ) : (
                  <FileText className="w-4 h-4 text-emerald-400" />
                )}
                <span>{editingId ? 'Edit Guide' : contentType === 'video' ? 'Add Video Walkthrough' : 'Create Guide Post'}</span>
              </h2>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-6 space-y-4 overflow-y-auto flex-1 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Content Format</label>
                  <select
                    value={contentType}
                    onChange={(e) => setContentType(e.target.value as GuideContentType)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white"
                  >
                    <option value="video">Video Walkthrough (YouTube / Vimeo / MP4)</option>
                    <option value="post">Written Guide Post</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-300 mb-1">Audience Category</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as GuideAudienceCategory)}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white"
                  >
                    <option value="driver">For Drivers</option>
                    <option value="host">For Parking Owners</option>
                    <option value="safety">Safety & Gate Access</option>
                    <option value="general">General Platform</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">Guide Title *</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. How to Book & Unlock Gate Access in 60 Seconds"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">Short Summary *</label>
                <input
                  type="text"
                  required
                  value={summary}
                  onChange={(e) => setSummary(e.target.value)}
                  placeholder="One-line explanation shown on the How It Works card"
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white"
                />
              </div>

              {contentType === 'video' && (
                <div className="p-4 rounded-card bg-slate-950/70 border border-slate-800 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <label className="font-bold text-purple-300">
                      Video Link (YouTube, Vimeo, or MP4) OR Upload File *
                    </label>
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control bg-purple-600/20 hover:bg-purple-600/30 border border-purple-500/40 text-purple-200 font-semibold cursor-pointer">
                      {uploadingVideo ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5" />
                      )}
                      <span>{uploadingVideo ? 'Uploading Video...' : 'Upload MP4 / WebM'}</span>
                      <input
                        type="file"
                        accept="video/mp4,video/webm,video/quicktime"
                        className="hidden"
                        disabled={uploadingVideo}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleFileUpload(file, 'video');
                        }}
                      />
                    </label>
                  </div>

                  <input
                    type="text"
                    value={videoUrl}
                    onChange={(e) => setVideoUrl(e.target.value)}
                    placeholder="https://www.youtube.com/watch?v=... or https://.../guide.mp4"
                    className="w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-control text-white font-mono"
                  />

                  {parsedPreview && parsedPreview.kind !== 'invalid' && (
                    <div className="rounded-control overflow-hidden border border-slate-700 bg-black aspect-video">
                      {parsedPreview.kind === 'direct' ? (
                        <video src={parsedPreview.videoUrl} controls className="w-full h-full" />
                      ) : (
                        <iframe
                          src={parsedPreview.embedUrl}
                          title="Guide video preview"
                          className="w-full h-full"
                          allowFullScreen
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-bold text-slate-300">Cover Thumbnail URL (Optional)</label>
                    <label className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer">
                      {uploadingThumb ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Upload className="w-3 h-3" />
                      )}
                      <span>{uploadingThumb ? 'Uploading...' : 'Upload Image'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        disabled={uploadingThumb}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleFileUpload(file, 'thumbnail');
                        }}
                      />
                    </label>
                  </div>
                  <input
                    type="text"
                    value={thumbnailUrl}
                    onChange={(e) => setThumbnailUrl(e.target.value)}
                    placeholder="Auto-filled for YouTube or paste/upload an image"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-300 mb-1">Duration / Read Time</label>
                  <input
                    type="text"
                    value={durationLabel}
                    onChange={(e) => setDurationLabel(e.target.value)}
                    placeholder="e.g. 2 min watch"
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-300 mb-1">
                  Detailed Step-by-Step Guide / Notes {contentType === 'post' ? '*' : '(Optional transcript or steps)'}
                </label>
                <textarea
                  rows={6}
                  required={contentType === 'post'}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder="Write clear step-by-step instructions (separate paragraphs with blank lines)..."
                  className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white leading-relaxed"
                />
              </div>

              <div className="grid grid-cols-2 gap-3 items-center pt-1">
                <div>
                  <label className="block font-bold text-slate-300 mb-1">Display Order</label>
                  <input
                    type="number"
                    min={0}
                    max={999}
                    value={displayOrder}
                    onChange={(e) => setDisplayOrder(Number(e.target.value))}
                    className="w-full px-3 py-2 bg-slate-950 border border-slate-700 rounded-control text-white"
                  />
                </div>

                <label className="flex items-center gap-2.5 pt-5 cursor-pointer text-slate-200 font-semibold">
                  <input
                    type="checkbox"
                    checked={isPublished}
                    onChange={(e) => setIsPublished(e.target.checked)}
                    className="w-4 h-4 rounded accent-emerald-500"
                  />
                  <span>Publish immediately on /how-it-works</span>
                </label>
              </div>

              {feedback?.type === 'error' && (
                <div className="p-3 rounded-control bg-rose-950/60 border border-rose-500/40 text-rose-200 flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{feedback.text}</span>
                </div>
              )}

              <div className="pt-4 border-t border-slate-800 flex items-center justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => setEditorOpen(false)}
                  className="px-4 py-2 rounded-control bg-slate-800 hover:bg-slate-700 text-slate-300 font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-5 py-2 rounded-control bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-60"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{saving ? 'Saving...' : editingId ? 'Save Changes' : 'Publish Guide'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
