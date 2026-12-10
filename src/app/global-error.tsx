'use client';

import { useEffect } from 'react';
import { AlertCircle, RotateCcw } from 'lucide-react';
import { recoverFromStaleServerAction } from '@/lib/ui/stale-action-recovery';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('[GlobalError]', error);
    recoverFromStaleServerAction(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col items-center justify-center bg-[#F7F9FC] text-[#172033] p-6 text-center font-sans">
        <div className="max-w-md w-full bg-white border border-[#E3E8EF] rounded-2xl p-8 shadow-sm space-y-4">
          <div className="p-3 bg-red-50 text-[#C43D4B] rounded-full w-fit mx-auto">
            <AlertCircle className="w-8 h-8" />
          </div>
          <h1 className="text-xl font-bold">Something went wrong</h1>
          <p className="text-xs text-[#667085]">
            A temporary error occurred while loading this page. Please retry or return to the homepage.
          </p>
          <div className="flex items-center justify-center gap-2 pt-2">
            <button
              type="button"
              onClick={() => reset()}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#176B5B] hover:bg-[#115648] text-white text-xs font-semibold rounded-lg shadow transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Try Again</span>
            </button>
            <a
              href="/"
              className="px-4 py-2 bg-[#F0F4F8] hover:bg-slate-200 border border-[#E3E8EF] text-[#172033] text-xs font-semibold rounded-lg transition-colors"
            >
              Return Home
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
