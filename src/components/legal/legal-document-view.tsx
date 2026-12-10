'use client';

import React, { useMemo } from 'react';
import Link from 'next/link';
import {
  FileText,
  Printer,
  Calendar,
  Tag,
  AlertCircle,
  ArrowRight,
  ShieldCheck,
} from 'lucide-react';
import { LegalDocument, LegalDocumentType } from '@/types/database';
import { LEGAL_PAGE_REGISTRY } from '@/lib/legal/default-documents';

interface ParsedSection {
  id: string;
  heading: string;
  paragraphs: string[];
}

function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 64);
}

function parseMarkdownSections(content: string): ParsedSection[] {
  const lines = content.split(/\r?\n/);
  const sections: ParsedSection[] = [];
  let current: ParsedSection | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('## ')) {
      const heading = trimmed.replace(/^##\s+/, '').trim();
      current = {
        id: slugifyHeading(heading) || `section-${sections.length + 1}`,
        heading,
        paragraphs: [],
      };
      sections.push(current);
    } else if (trimmed.length > 0) {
      if (!current) {
        current = {
          id: 'overview',
          heading: 'Overview',
          paragraphs: [],
        };
        sections.push(current);
      }
      current.paragraphs.push(trimmed);
    }
  }

  return sections;
}

function renderInlineFormatting(text: string): React.ReactNode[] {
  // Supports [label](/path), **bold**, *italic*, and `code` cleanly without unsafe HTML injection
  const tokenRegex = /(\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    if (part.startsWith('[') && part.includes('](') && part.endsWith(')')) {
      const match = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (match) {
        const [, label, href] = match;
        const isInternal = href.startsWith('/');
        if (isInternal) {
          return (
            <Link key={idx} href={href} className="text-primary font-semibold underline hover:text-primary-hover">
              {label}
            </Link>
          );
        }
        return (
          <span key={idx} className="font-semibold text-foreground">
            {label}
          </span>
        );
      }
    }
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-bold text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length > 2) {
      return (
        <em key={idx} className="italic text-foreground/90">
          {part.slice(1, -1)}
        </em>
      );
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code
          key={idx}
          className="px-1.5 py-0.5 rounded bg-surface-muted border border-border font-mono text-[11px] text-foreground"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

interface LegalDocumentViewProps {
  document: LegalDocument;
  badgeLabel?: string;
  legalReviewNotice?: string;
  topBanner?: React.ReactNode;
  bottomSlot?: React.ReactNode;
}

export function LegalDocumentView({
  document,
  badgeLabel = 'ParkBnB Legal & Compliance',
  legalReviewNotice,
  topBanner,
  bottomSlot,
}: LegalDocumentViewProps) {
  const sections = useMemo(() => parseMarkdownSections(document.content), [document.content]);

  const effectiveDate = document.effective_at || document.published_at || document.updated_at;
  const formattedDate = effectiveDate
    ? new Date(effectiveDate).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : 'Current';

  const otherPolicies = (Object.keys(LEGAL_PAGE_REGISTRY) as LegalDocumentType[]).filter(
    (k) => k !== document.document_type
  );

  return (
    <div className="flex flex-col pb-24 md:pb-16 print:pb-4">
      {/* Header */}
      <section className="hero-architectural-bg border-b border-border py-10 sm:py-14 px-4 sm:px-6 lg:px-8 print:bg-white print:py-4">
        <div className="max-w-6xl mx-auto space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white border border-primary/20 shadow-xs text-primary text-xs font-bold uppercase tracking-wider">
              <ShieldCheck className="w-3.5 h-3.5 text-accent" />
              <span>{badgeLabel}</span>
            </div>

            <button
              type="button"
              onClick={() => window.print()}
              className="print:hidden inline-flex items-center gap-1.5 px-3 py-1.5 rounded-control border border-border bg-white hover:bg-surface-muted text-xs font-semibold text-foreground transition-colors"
            >
              <Printer className="w-3.5 h-3.5 text-primary" />
              <span>Print Policy</span>
            </button>
          </div>

          <h1 className="text-3xl sm:text-4xl font-extrabold text-foreground tracking-tight">
            {document.title}
          </h1>

          {document.summary && (
            <p className="text-sm text-muted-foreground max-w-3xl leading-relaxed">
              {document.summary}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground pt-1">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control bg-white border border-border">
              <Tag className="w-3.5 h-3.5 text-primary" />
              <span>Version:</span>
              <strong className="font-mono text-foreground">{document.version}</strong>
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-control bg-white border border-border">
              <Calendar className="w-3.5 h-3.5 text-primary" />
              <span>Updated / Effective:</span>
              <strong className="text-foreground">{formattedDate}</strong>
            </span>
          </div>
        </div>
      </section>

      {/* Main Content & Table of Contents */}
      <div className="max-w-6xl mx-auto w-full px-4 sm:px-6 lg:px-8 pt-8 sm:pt-10">
        {legalReviewNotice && (
          <div className="mb-6 p-4 rounded-card bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-start gap-2.5 print:border-slate-300">
            <AlertCircle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
            <div className="space-y-0.5 leading-relaxed">
              <strong className="font-bold block">Regulatory &amp; Configuration Disclosure</strong>
              <span>{legalReviewNotice}</span>
            </div>
          </div>
        )}

        {topBanner && <div className="mb-6">{topBanner}</div>}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Sidebar Table of Contents */}
          {sections.length > 1 && (
            <aside className="lg:col-span-4 lg:sticky lg:top-20 bg-surface rounded-card border border-border p-5 space-y-3 shadow-xs print:hidden">
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-foreground border-b border-border pb-2.5">
                <FileText className="w-4 h-4 text-primary" />
                <span>Table of Contents</span>
              </div>
              <nav aria-label="Policy sections">
                <ul className="space-y-1.5 text-xs">
                  {sections.map((sec) => (
                    <li key={sec.id}>
                      <a
                        href={`#${sec.id}`}
                        className="block py-1 px-2 rounded-control text-muted-foreground hover:text-primary hover:bg-primary-soft/60 transition-colors leading-snug"
                      >
                        {sec.heading}
                      </a>
                    </li>
                  ))}
                </ul>
              </nav>
            </aside>
          )}

          {/* Document Body */}
          <article
            className={`${
              sections.length > 1 ? 'lg:col-span-8' : 'lg:col-span-12'
            } bg-surface rounded-card border border-border p-6 sm:p-8 shadow-card space-y-8 print:shadow-none print:border-none print:p-0`}
          >
            {sections.map((sec) => (
              <section key={sec.id} id={sec.id} className="scroll-mt-24 space-y-3">
                <h2 className="text-base sm:text-lg font-bold text-foreground border-b border-border/80 pb-2">
                  {sec.heading}
                </h2>
                <div className="space-y-2.5 text-xs sm:text-sm text-muted-foreground leading-relaxed">
                  {sec.paragraphs.map((line, i) => {
                    if (line.startsWith('- ')) {
                      return (
                        <div key={i} className="flex items-start gap-2 pl-2">
                          <span className="mt-2 w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
                          <span>{renderInlineFormatting(line.slice(2))}</span>
                        </div>
                      );
                    }
                    return <p key={i}>{renderInlineFormatting(line)}</p>;
                  })}
                </div>
              </section>
            ))}

            {bottomSlot && <div className="pt-4 border-t border-border">{bottomSlot}</div>}

            {/* Related Policies Cross-Navigation */}
            <div className="pt-6 border-t border-border print:hidden space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                Related ParkBnB Legal &amp; Information Pages
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {otherPolicies.map((key) => {
                  const meta = LEGAL_PAGE_REGISTRY[key];
                  return (
                    <Link
                      key={meta.route}
                      href={meta.route}
                      className="p-3 rounded-control border border-border bg-surface-muted/60 hover:bg-primary-soft/50 hover:border-primary/40 transition-colors flex items-center justify-between gap-2 text-xs font-semibold text-foreground"
                    >
                      <span>{meta.label}</span>
                      <ArrowRight className="w-3.5 h-3.5 text-primary shrink-0" />
                    </Link>
                  );
                })}
              </div>
            </div>
          </article>
        </div>
      </div>
    </div>
  );
}
