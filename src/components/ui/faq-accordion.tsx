'use client';

import { useState } from 'react';
import { ChevronDown } from 'lucide-react';

export interface FaqItem {
  question: string;
  answer: string;
}

export function FaqAccordion({ items }: { items: FaqItem[] }) {
  const [openIndex, setOpenIndex] = useState<number | null>(0);

  return (
    <div className="space-y-3">
      {items.map((item, idx) => {
        const isOpen = openIndex === idx;
        return (
          <div
            key={item.question}
            className={`bg-surface rounded-card border transition-all duration-200 ${
              isOpen
                ? 'border-primary/35 shadow-card'
                : 'border-border hover:border-primary/25 shadow-xs'
            }`}
          >
            <button
              type="button"
              onClick={() => setOpenIndex(isOpen ? null : idx)}
              aria-expanded={isOpen}
              className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left"
            >
              <span className="text-sm font-bold text-foreground leading-snug">
                {item.question}
              </span>
              <span
                className={`p-1 rounded-full shrink-0 transition-transform duration-200 ${
                  isOpen
                    ? 'rotate-180 bg-primary-soft text-primary'
                    : 'bg-surface-muted text-muted-foreground'
                }`}
              >
                <ChevronDown className="w-4 h-4" />
              </span>
            </button>

            <div
              className={`grid transition-all duration-200 ease-out ${
                isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
              }`}
            >
              <div className="overflow-hidden">
                <p className="px-5 pb-4 text-xs text-muted-foreground leading-relaxed border-t border-border/50 pt-3">
                  {item.answer}
                </p>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
