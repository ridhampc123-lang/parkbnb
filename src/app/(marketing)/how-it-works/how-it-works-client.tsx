'use client';

import { useState, useMemo } from 'react';
import Link from 'next/link';
import {
  Search,
  CreditCard,
  Key,
  ArrowRight,
  Play,
  Video,
  FileText,
  Clock,
  ShieldCheck,
  Car,
  Building,
  X,
  BookOpen,
  Sparkles,
} from 'lucide-react';
import { GuideAudienceCategory, HowItWorksGuide } from '@/types/database';
import { parseGuideVideoUrl } from '@/lib/guides/video-utils';

const CATEGORY_META: Record<
  GuideAudienceCategory,
  { label: string; badgeClass: string }
> = {
  driver: {
    label: 'For Drivers',
    badgeClass: 'bg-primary-soft text-primary border-primary/20',
  },
  host: {
    label: 'For Parking Owners',
    badgeClass: 'bg-accent-soft text-amber-900 border-amber-300/60',
  },
  safety: {
    label: 'Safety & Gate Access',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  general: {
    label: 'Platform Overview',
    badgeClass: 'bg-surface-muted text-foreground border-border',
  },
};

export function HowItWorksClient({ guides }: { guides: HowItWorksGuide[] }) {
  const [audienceFilter, setAudienceFilter] = useState<'all' | GuideAudienceCategory>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'video' | 'post'>('all');
  const [activeGuide, setActiveGuide] = useState<HowItWorksGuide | null>(null);

  const filteredGuides = useMemo(() => {
    return guides.filter((g) => {
      if (audienceFilter !== 'all' && g.category !== audienceFilter) return false;
      if (typeFilter !== 'all' && g.content_type !== typeFilter) return false;
      return true;
    });
  }, [guides, audienceFilter, typeFilter]);

  const activeVideoSource = useMemo(() => {
    if (!activeGuide || activeGuide.content_type !== 'video') return null;
    return parseGuideVideoUrl(activeGuide.video_url);
  }, [activeGuide]);

  const hasVideos = guides.some((g) => g.content_type === 'video');

  return (
    <div className="flex flex-col">
      {/* Hero Banner */}
      <section className="hero-architectural-bg border-b border-border py-14 sm:py-20 px-4 sm:px-6 lg:px-8">
        <div className="max-w-4xl mx-auto text-center space-y-5">
          <div className="animate-fade-up inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-white border border-primary/20 shadow-xs text-primary text-xs font-bold uppercase tracking-wider">
            <BookOpen className="w-3.5 h-3.5 text-accent" />
            <span>Interactive Product Guide</span>
          </div>

          <h1 className="animate-fade-up stagger-1 text-3xl sm:text-5xl font-extrabold text-foreground tracking-tight leading-tight">
            How Park<span className="text-primary">BnB</span> Works
          </h1>

          <p className="animate-fade-up stagger-2 text-muted-foreground text-sm sm:text-base max-w-2xl mx-auto leading-relaxed">
            Verified discovery, concurrency-locked slot holds, transparent payments, and zero-friction gate clearance — built cleanly for both drivers and property owners across India.
          </p>

          <div className="animate-fade-up stagger-3 flex flex-wrap items-center justify-center gap-3 pt-2">
            <Link
              href="/search"
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-primary hover:bg-primary-hover text-white text-xs sm:text-sm font-bold rounded-control shadow-sm transition-all duration-200 hover:-translate-y-0.5 active:scale-[0.98]"
            >
              <Search className="w-4 h-4" />
              <span>Find Parking Now</span>
            </Link>
            <a
              href="#guides-library"
              className="inline-flex items-center gap-2 px-5 py-2.5 bg-surface hover:bg-surface-muted text-foreground border border-border text-xs sm:text-sm font-semibold rounded-control shadow-xs transition-all duration-200"
            >
              <Play className="w-4 h-4 text-primary" />
              <span>{hasVideos ? 'Watch Videos & Guides' : 'Read Step-by-Step Guides'}</span>
            </a>
          </div>
        </div>
      </section>

      {/* Core 3-Step Architecture */}
      <section className="max-w-5xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-14 space-y-8">
        <div className="text-center space-y-2">
          <span className="text-xs font-bold uppercase tracking-wider text-primary">
            End-to-End Lifecycle
          </span>
          <h2 className="text-2xl sm:text-3xl font-bold text-foreground">
            Three deterministic steps from search to gate entry
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="p-3 bg-primary-soft text-primary rounded-control border border-primary/15">
                <Search className="w-5 h-5" />
              </div>
              <span className="font-mono text-xs font-bold text-muted-foreground">STEP 01</span>
            </div>
            <h3 className="text-base font-bold text-foreground">
              Real-Time City & Slot Discovery
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Select your city, destination landmark, and arrival window. Our availability engine filters exclusively through legally verified spaces matching your vehicle size, height limit, and EV needs.
            </p>
          </div>

          <div className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="p-3 bg-accent-soft text-accent rounded-control border border-amber-200">
                <CreditCard className="w-5 h-5" />
              </div>
              <span className="font-mono text-xs font-bold text-muted-foreground">STEP 02</span>
            </div>
            <h3 className="text-base font-bold text-foreground">
              10-Minute Hold & Transparent Checkout
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Checkout places an atomic temporary hold on your exact slot so nobody else can double-book while you pay via UPI, Card, or Net Banking with itemized base rate and GST pricing.
            </p>
          </div>

          <div className="card-elevated bg-surface p-6 rounded-card border border-border shadow-xs space-y-3">
            <div className="flex items-center justify-between">
              <div className="p-3 bg-emerald-50 text-emerald-700 rounded-control border border-emerald-200">
                <Key className="w-5 h-5" />
              </div>
              <span className="font-mono text-xs font-bold text-muted-foreground">STEP 03</span>
            </div>
            <h3 className="text-base font-bold text-foreground">
              Digital Gate Pass & Escrow Payout
            </h3>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Your instant Booking Pass unlocks exact slot directions, checkpoint notes, and plate-verified security entry — while keeping both driver and owner phone numbers private.
            </p>
          </div>
        </div>
      </section>

      {/* Admin-Managed Videos & Educational Posts */}
      <section
        id="guides-library"
        className="bg-surface-muted/60 border-y border-border py-16 px-4 sm:px-6 lg:px-8"
      >
        <div className="max-w-6xl mx-auto space-y-8">
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
            <div>
              <div className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-primary">
                <Sparkles className="w-3.5 h-3.5 text-accent" />
                <span>Walkthrough Videos & Visual Guides</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-foreground mt-1">
                Learn every workflow in minutes
              </h2>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1 max-w-xl">
                Curated guides published by the ParkBnB operations team to help drivers and hosts get started smoothly.
              </p>
            </div>

            {/* Format Filter */}
            <div className="flex items-center gap-1.5 bg-surface p-1 rounded-control border border-border shadow-xs self-start">
              {(['all', 'video', 'post'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => setTypeFilter(fmt)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                    typeFilter === fmt
                      ? 'bg-primary text-white shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {fmt === 'all' ? 'All' : fmt === 'video' ? 'Videos' : 'Guide Posts'}
                </button>
              ))}
            </div>
          </div>

          {/* Audience Tabs */}
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'all', label: 'All Topics', icon: BookOpen },
                { id: 'driver', label: 'For Drivers', icon: Car },
                { id: 'host', label: 'For Parking Owners', icon: Building },
                { id: 'safety', label: 'Safety & Gate Access', icon: ShieldCheck },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = audienceFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setAudienceFilter(tab.id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full text-xs font-bold border transition-all duration-200 ${
                    active
                      ? 'bg-primary text-white border-primary shadow-xs'
                      : 'bg-surface text-foreground border-border hover:border-primary/40 hover:text-primary'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {/* Guides Grid */}
          {filteredGuides.length === 0 ? (
            <div className="bg-surface rounded-card border border-border p-12 text-center space-y-2">
              <BookOpen className="w-9 h-9 text-muted-foreground mx-auto opacity-60" />
              <h3 className="text-sm font-bold text-foreground">
                No guides in this filter yet
              </h3>
              <p className="text-xs text-muted-foreground">
                Switch tabs above or view all topics to see available walkthroughs.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {filteredGuides.map((guide) => {
                const cat = CATEGORY_META[guide.category] || CATEGORY_META.general;
                const videoInfo =
                  guide.content_type === 'video'
                    ? parseGuideVideoUrl(guide.video_url)
                    : null;
                const coverImg =
                  guide.thumbnail_url ||
                  (videoInfo?.kind === 'youtube' ? videoInfo.thumbnailUrl : null);

                return (
                  <button
                    key={guide.id}
                    type="button"
                    onClick={() => setActiveGuide(guide)}
                    className="group card-elevated text-left bg-surface rounded-card border border-border overflow-hidden flex flex-col justify-between shadow-xs"
                  >
                    <div>
                      {/* Media Preview Banner */}
                      <div className="relative h-44 bg-surface-muted overflow-hidden border-b border-border/60">
                        {coverImg ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={coverImg}
                            alt={guide.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500 ease-out"
                          />
                        ) : (
                          <div className="w-full h-full hero-dark-editorial flex items-center justify-center p-6">
                            <div className="text-center space-y-2">
                              <div className="w-11 h-11 rounded-full bg-white/15 border border-white/25 text-white flex items-center justify-center mx-auto">
                                {guide.content_type === 'video' ? (
                                  <Video className="w-5 h-5 text-accent" />
                                ) : (
                                  <FileText className="w-5 h-5 text-accent" />
                                )}
                              </div>
                              <span className="block text-[11px] font-semibold uppercase tracking-wider text-white/80">
                                {guide.content_type === 'video'
                                  ? 'Video Walkthrough'
                                  : 'Illustrated Guide'}
                              </span>
                            </div>
                          </div>
                        )}

                        {/* Play Overlay for Videos */}
                        {guide.content_type === 'video' && (
                          <div className="absolute inset-0 bg-black/25 group-hover:bg-black/35 transition-colors flex items-center justify-center">
                            <div className="w-12 h-12 rounded-full bg-white/95 text-primary shadow-lg flex items-center justify-center group-hover:scale-110 transition-transform duration-200">
                              <Play className="w-5 h-5 fill-primary ml-0.5" />
                            </div>
                          </div>
                        )}

                        {/* Format Pill */}
                        <span className="absolute top-3 left-3 inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-white/95 text-foreground shadow-xs border border-border/60">
                          {guide.content_type === 'video' ? (
                            <Video className="w-3 h-3 text-primary" />
                          ) : (
                            <FileText className="w-3 h-3 text-primary" />
                          )}
                          <span>{guide.content_type === 'video' ? 'Video' : 'Post'}</span>
                        </span>

                        {guide.duration_label && (
                          <span className="absolute bottom-3 right-3 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-950/80 text-white text-[10px] font-semibold">
                            <Clock className="w-3 h-3 text-accent" />
                            <span>{guide.duration_label}</span>
                          </span>
                        )}
                      </div>

                      {/* Body */}
                      <div className="p-5 space-y-2.5">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${cat.badgeClass}`}
                        >
                          {cat.label}
                        </span>
                        <h3 className="text-base font-bold text-foreground group-hover:text-primary transition-colors leading-snug">
                          {guide.title}
                        </h3>
                        <p className="text-xs text-muted-foreground leading-relaxed line-clamp-3">
                          {guide.summary}
                        </p>
                      </div>
                    </div>

                    <div className="px-5 pb-4 pt-2 flex items-center justify-between text-xs font-bold text-primary border-t border-border/50">
                      <span>
                        {guide.content_type === 'video' ? 'Watch Walkthrough' : 'Read Full Guide'}
                      </span>
                      <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Bottom CTA Banner */}
      <section className="max-w-5xl mx-auto w-full px-4 sm:px-6 lg:px-8 py-14">
        <div className="hero-dark-editorial text-white rounded-card p-8 sm:p-10 flex flex-col sm:flex-row items-center justify-between gap-6 shadow-card">
          <div className="space-y-2 text-center sm:text-left">
            <h2 className="text-xl sm:text-2xl font-extrabold">
              Ready to reserve or monetize a parking bay?
            </h2>
            <p className="text-xs sm:text-sm text-primary-soft/90 max-w-lg">
              Search live verified spots in seconds or onboard your residential/commercial slot with full legal verification.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <Link
              href="/search"
              className="px-5 py-2.5 bg-accent hover:bg-amber-500 text-slate-900 text-xs sm:text-sm font-bold rounded-control shadow transition-all duration-200 hover:-translate-y-0.5"
            >
              Find Parking
            </Link>
            <Link
              href="/list-your-space"
              className="px-5 py-2.5 bg-white/10 hover:bg-white/20 text-white border border-white/20 text-xs sm:text-sm font-semibold rounded-control transition-colors"
            >
              List Your Space
            </Link>
          </div>
        </div>
      </section>

      {/* Interactive Video Player & Guide Reader Modal */}
      {activeGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-surface border border-border rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden animate-fade-up">
            {/* Modal Header */}
            <div className="px-6 py-4 border-b border-border flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                      (CATEGORY_META[activeGuide.category] || CATEGORY_META.general).badgeClass
                    }`}
                  >
                    {(CATEGORY_META[activeGuide.category] || CATEGORY_META.general).label}
                  </span>
                  {activeGuide.duration_label && (
                    <span className="text-[11px] text-muted-foreground font-medium flex items-center gap-1">
                      <Clock className="w-3 h-3" />
                      {activeGuide.duration_label}
                    </span>
                  )}
                </div>
                <h2 className="text-lg sm:text-xl font-extrabold text-foreground leading-snug">
                  {activeGuide.title}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setActiveGuide(null)}
                className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-colors"
                aria-label="Close guide"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-6 space-y-5 overflow-y-auto flex-1">
              {activeGuide.content_type === 'video' &&
                activeVideoSource &&
                activeVideoSource.kind !== 'invalid' && (
                  <div className="rounded-card overflow-hidden border border-border bg-black aspect-video shadow-card">
                    {activeVideoSource.kind === 'direct' ? (
                      <video
                        src={activeVideoSource.videoUrl}
                        controls
                        autoPlay
                        className="w-full h-full"
                      />
                    ) : (
                      <iframe
                        src={activeVideoSource.embedUrl}
                        title={activeGuide.title}
                        className="w-full h-full"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowFullScreen
                      />
                    )}
                  </div>
                )}

              {activeGuide.content_type === 'post' && activeGuide.thumbnail_url && (
                <div className="rounded-card overflow-hidden border border-border max-h-64">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={activeGuide.thumbnail_url}
                    alt={activeGuide.title}
                    className="w-full h-full object-cover"
                  />
                </div>
              )}

              <p className="text-sm font-medium text-foreground bg-surface-muted/70 p-4 rounded-control border border-border/70">
                {activeGuide.summary}
              </p>

              {activeGuide.body && (
                <div className="space-y-3 text-sm text-muted-foreground leading-relaxed">
                  {activeGuide.body
                    .split(/\n\s*\n/)
                    .map((para) => para.trim())
                    .filter(Boolean)
                    .map((para, i) => (
                      <p key={i} className="whitespace-pre-line">
                        {para}
                      </p>
                    ))}
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-border bg-surface-muted/40 flex items-center justify-between">
              <Link
                href={activeGuide.category === 'host' ? '/list-your-space' : '/search'}
                onClick={() => setActiveGuide(null)}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:underline"
              >
                <span>
                  {activeGuide.category === 'host'
                    ? 'Go to Host Onboarding'
                    : 'Search Verified Parking'}
                </span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
              <button
                type="button"
                onClick={() => setActiveGuide(null)}
                className="px-4 py-1.5 rounded-control bg-primary text-white text-xs font-bold hover:bg-primary-hover transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
