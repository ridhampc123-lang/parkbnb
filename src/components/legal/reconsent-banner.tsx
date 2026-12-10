'use client';

import { useState } from 'react';
import Link from 'next/link';
import { FileCheck2, Loader2, AlertCircle } from 'lucide-react';
import { acceptPolicyUpdateConsentAction } from '@/server/actions/legal-actions';
import { LegalAcceptanceType } from '@/types/database';

interface PendingDocItem {
  document_type: LegalAcceptanceType;
  title: string;
  version: string;
  slug: string;
}

export function ReconsentBanner({ pendingDocs }: { pendingDocs: PendingDocItem[] }) {
  const [checked, setChecked] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (dismissed || pendingDocs.length === 0) {
    return null;
  }

  async function handleAccept() {
    if (!checked) return;
    setSubmitting(true);
    setError(null);
    const res = await acceptPolicyUpdateConsentAction({
      documentTypes: pendingDocs.map((d) => d.document_type),
    });
    setSubmitting(false);
    if (res.error) {
      setError(res.error);
    } else {
      setDismissed(true);
    }
  }

  return (
    <div className="bg-amber-50 border border-amber-300 rounded-card p-4 text-xs text-amber-950 space-y-2.5 shadow-xs">
      <div className="flex items-start gap-2">
        <FileCheck2 className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
        <div className="space-y-1">
          <strong className="font-bold block">Updated Legal Policies Require Review &amp; Acceptance</strong>
          <p className="text-amber-900">
            ParkBnB has published updated legal policies:{' '}
            {pendingDocs.map((d, i) => (
              <span key={d.document_type}>
                {i > 0 && ', '}
                <Link href={`/${d.slug}`} target="_blank" className="font-bold underline text-primary">
                  {d.title} ({d.version})
                </Link>
              </span>
            ))}
            .
          </p>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-1.5 text-red-700 font-semibold">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="rounded border-amber-400 text-primary focus:ring-primary"
          />
          <span className="font-semibold">
            I have reviewed and accept the updated policy version(s) above.
          </span>
        </label>

        <button
          type="button"
          disabled={!checked || submitting}
          onClick={() => void handleAccept()}
          className="px-4 py-1.5 bg-primary hover:bg-primary-hover text-white font-bold rounded-control inline-flex items-center gap-1.5 disabled:opacity-50 shrink-0"
        >
          {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          <span>Record Acceptance</span>
        </button>
      </div>
    </div>
  );
}
