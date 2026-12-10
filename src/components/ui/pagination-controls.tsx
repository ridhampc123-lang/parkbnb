'use client';

import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
  startIndex: number;
  endIndex: number;
}

/**
 * Slices an array deterministically for the requested 1-based page and clamps out-of-range pages.
 */
export function paginateItems<T>(
  allItems: readonly T[],
  requestedPage: number,
  pageSize = 15
): PaginatedResult<T> {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalItems = allItems.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const page = Math.min(Math.max(1, Math.floor(requestedPage || 1)), totalPages);
  const startIndex = totalItems === 0 ? 0 : (page - 1) * safeSize;
  const items = allItems.slice(startIndex, startIndex + safeSize);
  const endIndex = totalItems === 0 ? 0 : startIndex + items.length;

  return {
    items,
    page,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex,
  };
}

interface PaginationControlsProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  pageSizeOptions?: number[];
  itemLabel?: string;
  tone?: 'light' | 'dark';
  className?: string;
}

export function PaginationControls({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 15, 25, 50],
  itemLabel = 'records',
  tone = 'light',
  className = '',
}: PaginationControlsProps) {
  const safeSize = Math.max(1, pageSize);
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const clampedPage = Math.min(Math.max(1, currentPage), totalPages);
  const startDisplay = totalItems === 0 ? 0 : (clampedPage - 1) * safeSize + 1;
  const endDisplay = Math.min(totalItems, clampedPage * safeSize);

  if (totalItems <= 0) return null;
  if (totalPages <= 1 && !onPageSizeChange) return null;

  const isDark = tone === 'dark';
  const containerClass = isDark
    ? 'bg-slate-900 border-slate-800 text-slate-400'
    : 'bg-surface border-border text-muted-foreground';
  const strongClass = isDark ? 'text-white' : 'text-foreground';
  const selectClass = isDark
    ? 'border-slate-700 bg-slate-950 text-white focus:ring-purple-500'
    : 'border-border bg-surface text-foreground focus:ring-primary';
  const btnClass = isDark
    ? 'border-slate-700 bg-slate-950 text-slate-200 hover:bg-slate-800'
    : 'border-border bg-surface text-foreground hover:bg-surface-muted';
  const activeBtnClass = isDark
    ? 'bg-purple-600 text-white border-purple-500'
    : 'bg-primary text-white border-primary';

  // Compact page numbers window: 1 ... p-1 p p+1 ... totalPages
  const pageNumbers: Array<number | 'ellipsis-left' | 'ellipsis-right'> = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pageNumbers.push(i);
  } else {
    pageNumbers.push(1);
    if (clampedPage > 3) pageNumbers.push('ellipsis-left');
    const winStart = Math.max(2, clampedPage - 1);
    const winEnd = Math.min(totalPages - 1, clampedPage + 1);
    for (let i = winStart; i <= winEnd; i++) pageNumbers.push(i);
    if (clampedPage < totalPages - 2) pageNumbers.push('ellipsis-right');
    pageNumbers.push(totalPages);
  }

  return (
    <div
      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-3 border rounded-card text-xs ${containerClass} ${className}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        <span>
          Showing <strong className={`${strongClass} font-mono`}>{startDisplay}</strong>–
          <strong className={`${strongClass} font-mono`}>{endDisplay}</strong> of{' '}
          <strong className={`${strongClass} font-mono`}>{totalItems}</strong> {itemLabel}
        </span>

        {onPageSizeChange && (
          <label className="inline-flex items-center gap-1.5 text-[11px]">
            <span>Rows:</span>
            <select
              value={safeSize}
              onChange={(e) => {
                onPageSizeChange(Number(e.target.value));
                onPageChange(1);
              }}
              className={`px-2 py-1 rounded-control border font-mono text-[11px] focus:outline-none focus:ring-1 ${selectClass}`}
              aria-label="Rows per page"
            >
              {pageSizeOptions.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center gap-1 flex-wrap">
          <button
            type="button"
            disabled={clampedPage <= 1}
            onClick={() => onPageChange(Math.max(1, clampedPage - 1))}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-control border font-semibold disabled:opacity-40 disabled:pointer-events-none transition-colors ${btnClass}`}
            aria-label="Previous page"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Prev</span>
          </button>

          {pageNumbers.map((item) =>
            typeof item === 'string' ? (
              <span key={item} className="px-1.5 select-none">
                …
              </span>
            ) : (
              <button
                key={item}
                type="button"
                onClick={() => onPageChange(item)}
                className={`min-w-[30px] px-2 py-1.5 rounded-control font-mono font-bold border transition-colors ${
                  item === clampedPage ? activeBtnClass : btnClass
                }`}
                aria-current={item === clampedPage ? 'page' : undefined}
              >
                {item}
              </button>
            )
          )}

          <button
            type="button"
            disabled={clampedPage >= totalPages}
            onClick={() => onPageChange(Math.min(totalPages, clampedPage + 1))}
            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-control border font-semibold disabled:opacity-40 disabled:pointer-events-none transition-colors ${btnClass}`}
            aria-label="Next page"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
