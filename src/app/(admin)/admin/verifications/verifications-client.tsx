'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { verifySpaceAction } from '@/server/actions/admin-actions';
import {
  CheckCircle2,
  XCircle,
  AlertCircle,
  MapPin,
  Clock,
  Loader2,
  ExternalLink,
  Car,
  Search,
  Filter,
} from 'lucide-react';
import { ParkingSpace, WeeklyScheduleRule } from '@/types/database';
import { AdminSpacePhotoGallery } from '@/components/admin/space-photo-gallery';
import {
  SpaceFullDetailsPanel,
  SpaceOwnerDetailsBundle,
} from '@/components/admin/space-full-details-panel';
import { formatSpaceFullAddress } from '@/lib/constants/space-labels';
import { matchesSpaceSearch } from '@/lib/search/search-normalizer';

const PENDING_STATUSES = new Set(['submitted', 'under_review', 'more_info_needed']);

export function VerificationsClient({
  initialSpaces,
  ownerBySpaceId = {},
  regionBySpaceId = {},
  weeklyRulesBySpaceId = {},
  defaultCommissionRate = 0.15,
}: {
  initialSpaces: ParkingSpace[];
  ownerBySpaceId?: Record<string, SpaceOwnerDetailsBundle>;
  regionBySpaceId?: Record<string, { stateName?: string; countryName?: string }>;
  weeklyRulesBySpaceId?: Record<string, WeeklyScheduleRule[]>;
  defaultCommissionRate?: number;
}) {
  const router = useRouter();
  const [spaces, setSpaces] = useState<ParkingSpace[]>(initialSpaces);
  useEffect(() => {
    setSpaces(initialSpaces);
  }, [initialSpaces]);

  const [tab, setTab] = useState<'pending' | 'rejected'>('pending');
  const [query, setQuery] = useState('');
  const [reasonById, setReasonById] = useState<Record<string, string>>({});
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const pendingCount = useMemo(
    () => spaces.filter((s) => PENDING_STATUSES.has(s.status)).length,
    [spaces]
  );
  const rejectedCount = useMemo(
    () => spaces.filter((s) => s.status === 'rejected').length,
    [spaces]
  );

  const filteredSpaces = useMemo(() => {
    return spaces.filter((s) => {
      if (tab === 'pending' && !PENDING_STATUSES.has(s.status)) return false;
      if (tab === 'rejected' && s.status !== 'rejected') return false;
      if (query.trim()) {
        const owner = ownerBySpaceId[s.id];
        const q = query.trim().toLowerCase();
        const matchesOwner =
          owner?.profile?.full_name?.toLowerCase().includes(q) ||
          owner?.profile?.email?.toLowerCase().includes(q) ||
          owner?.profile?.phone?.includes(q) ||
          owner?.provider?.business_name?.toLowerCase().includes(q);
        if (
          !matchesSpaceSearch(s, query) &&
          !s.identifier?.toLowerCase().includes(q) &&
          !s.space_public_id?.toLowerCase().includes(q) &&
          !matchesOwner
        ) {
          return false;
        }
      }
      return true;
    });
  }, [spaces, tab, query, ownerBySpaceId]);

  async function handleAction(spaceId: string, status: 'approved' | 'rejected') {
    const customReason = (reasonById[spaceId] || '').trim();
    if (status === 'rejected' && !customReason) {
      setFeedback({
        type: 'error',
        text: 'Please enter a rejection reason / audit note before rejecting the listing so the host knows what to fix.',
      });
      return;
    }

    setProcessingId(spaceId);
    setFeedback(null);

    const result = await verifySpaceAction({
      spaceId,
      status,
      rejectionReason:
        status === 'rejected'
          ? customReason
          : customReason || 'Approved after full property & safety audit',
    });

    if (result.success) {
      if (status === 'approved') {
        setSpaces((prev) => prev.filter((s) => s.id !== spaceId));
      } else {
        setSpaces((prev) =>
          prev.map((s) => (s.id === spaceId ? { ...s, status: 'rejected', is_active: false } : s))
        );
      }
      router.refresh();
      setFeedback({
        type: 'success',
        text:
          status === 'approved'
            ? 'Space approved! It is now ACTIVE and visible on the user search side, and the host has been notified.'
            : 'Space rejected. Rejection reason recorded and host notified.',
      });
    } else {
      setFeedback({
        type: 'error',
        text: result.error || 'Verification action failed',
      });
    }
    setProcessingId(null);
  }

  return (
    <div className="space-y-6 max-w-7xl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="text-[11px] font-mono text-purple-400 uppercase tracking-wider font-semibold">
            Legal &amp; Property Audit
          </span>
          <h1 className="text-2xl font-black text-white mt-1">Host Listing Verification Queue</h1>
          <p className="text-xs text-slate-400 mt-1">
            Inspect every submitted property detail, photo, GPS pin, pricing rate, gate instruction, and owner payout info before approving.
          </p>
        </div>

        <Link
          href="/admin/listings"
          className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold rounded-control border border-slate-700 transition-colors flex items-center gap-1.5 w-fit"
        >
          <Car className="w-3.5 h-3.5" />
          <span>View All Listings</span>
        </Link>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-500">
            <Search className="w-4 h-4" />
          </div>
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by space title, building, city, area, PIN, identifier, or owner name/phone..."
            className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs text-white placeholder-slate-500 focus:outline-none focus:border-purple-500 transition-colors"
          />
        </div>

        <div className="flex items-center gap-2">
          <Filter className="w-3.5 h-3.5 text-slate-500" />
          <div className="flex rounded-lg bg-slate-950 border border-slate-800 p-0.5 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setTab('pending')}
              className={`px-3 py-1 rounded-md transition-colors ${
                tab === 'pending' ? 'bg-purple-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Pending Review ({pendingCount})
            </button>
            <button
              type="button"
              onClick={() => setTab('rejected')}
              className={`px-3 py-1 rounded-md transition-colors ${
                tab === 'rejected' ? 'bg-rose-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              Rejected ({rejectedCount})
            </button>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-4 rounded-control text-xs flex items-center gap-2 border ${
            feedback.type === 'success'
              ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
              : 'bg-red-950/60 border-red-800 text-red-300'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span className="font-semibold">{feedback.text}</span>
        </div>
      )}

      {filteredSpaces.length === 0 ? (
        <div className="bg-slate-900 border border-slate-800 rounded-card p-12 text-center space-y-3">
          <div className="w-12 h-12 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-white">
            {tab === 'pending' ? 'All Host Listings Verified' : 'No Rejected Listings'}
          </h2>
          <p className="text-xs text-slate-400 max-w-sm mx-auto">
            {tab === 'pending'
              ? 'There are currently zero pending parking space submissions awaiting audit.'
              : 'No rejected listings match your current filter.'}
          </p>
          <Link
            href="/search"
            target="_blank"
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-control shadow transition-colors mt-2"
          >
            <span>Preview User Search Side</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </Link>
        </div>
      ) : (
        <div className="space-y-6">
          {filteredSpaces.map((s) => {
            const owner = ownerBySpaceId[s.id];
            const region = regionBySpaceId[s.id];
            const weeklyRules = weeklyRulesBySpaceId[s.id] || [];
            const fullAddress = formatSpaceFullAddress(s, region);

            return (
              <div
                key={s.id}
                className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-5 shadow-lg"
              >
                {/* Header & Primary Action Bar */}
                <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 border-b border-slate-800/80 pb-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full flex items-center gap-1 border ${
                          s.status === 'rejected'
                            ? 'bg-rose-500/20 text-rose-300 border-rose-500/30'
                            : 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                        }`}
                      >
                        <Clock className="w-3 h-3" />
                        {s.status === 'rejected' ? 'Rejected Listing' : `Awaiting Review (${s.status})`}
                      </span>
                      {s.space_public_id && (
                        <span className="text-[11px] text-cyan-300 font-mono font-bold bg-cyan-500/10 border border-cyan-500/20 px-2 py-0.5 rounded-md">
                          {s.space_public_id}
                        </span>
                      )}
                      <span className="text-[11px] text-slate-400 font-mono">Slot: {s.identifier}</span>
                      <span className="text-[11px] text-slate-500 font-mono">UUID: {s.id}</span>
                    </div>

                    <h3 className="text-lg font-black text-white">{s.title}</h3>
                    <div className="text-xs text-slate-300 flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-purple-400 shrink-0" />
                      <span>{fullAddress}</span>
                    </div>
                  </div>

                  {/* Quick Links + Approve/Reject */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <Link
                      href={`/admin/listings/${s.id}`}
                      className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-cyan-300 border border-slate-700 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
                    >
                      <span>Open Full Console</span>
                      <ExternalLink className="w-3.5 h-3.5" />
                    </Link>

                    <button
                      type="button"
                      onClick={() => handleAction(s.id, 'approved')}
                      disabled={processingId === s.id}
                      className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow transition-colors flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {processingId === s.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Approve &amp; Make Live</span>
                        </>
                      )}
                    </button>

                    {s.status !== 'rejected' && (
                      <button
                        type="button"
                        onClick={() => handleAction(s.id, 'rejected')}
                        disabled={processingId === s.id}
                        className="px-4 py-2 bg-red-950/50 hover:bg-red-900/70 text-red-300 border border-red-800 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Reject</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Photos Gallery with Enlarge Lightbox */}
                <AdminSpacePhotoGallery photos={s.photos} title={s.title} />

                {/* Complete Full Details Panel */}
                <SpaceFullDetailsPanel
                  space={s}
                  owner={owner}
                  resolvedRegion={region}
                  weeklyRules={weeklyRules}
                  defaultCommissionRate={defaultCommissionRate}
                />

                {/* Audit Note / Rejection Reason Input */}
                <div className="p-3.5 rounded-xl bg-slate-950 border border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 text-xs">
                  <label className="text-[11px] font-bold text-slate-300 shrink-0">
                    Audit Note / Rejection Reason:
                  </label>
                  <input
                    type="text"
                    value={reasonById[s.id] || ''}
                    onChange={(e) =>
                      setReasonById((prev) => ({ ...prev, [s.id]: e.target.value }))
                    }
                    placeholder="Required when rejecting (e.g. Unclear gate photo, Incomplete address, Society NOC needed)..."
                    className="flex-1 px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white placeholder-slate-500 focus:outline-none focus:border-purple-500"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {['Unclear gate photo', 'Incomplete address', 'Missing ownership proof'].map(
                      (preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() =>
                            setReasonById((prev) => ({ ...prev, [s.id]: preset }))
                          }
                          className="px-2 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-[10px] text-slate-300 font-semibold"
                        >
                          {preset}
                        </button>
                      )
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
