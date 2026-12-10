'use client';

import { useState } from 'react';
import {
  Send,
  CheckCircle2,
  AlertCircle,
  Loader2,
  MessageSquare,
} from 'lucide-react';
import { submitContactFormAction } from '@/server/actions/legal-actions';
import { ContactCategory } from '@/types/database';

interface ContactFormClientProps {
  defaultCategory?: ContactCategory;
  defaultName?: string;
  defaultEmail?: string;
}

const CATEGORY_OPTIONS: { value: ContactCategory; label: string; hint: string }[] = [
  {
    value: 'booking_support',
    label: 'Booking & Gate Access Support',
    hint: 'Active reservation help, gate clearance, check-in/checkout or extension issues.',
  },
  {
    value: 'owner_support',
    label: 'Parking Owner / Host Support',
    hint: 'Listing verification, society NOC requirements, availability or payout enquiries.',
  },
  {
    value: 'payment_refund',
    label: 'Payment & Refund Support',
    hint: 'Razorpay payment capture checks, duplicate payments, or refund status tracking.',
  },
  {
    value: 'privacy_deletion',
    label: 'Privacy & Data Deletion Enquiry',
    hint: 'Personal data access, correction, consent withdrawal, or account deletion follow-up.',
  },
  {
    value: 'complaint_grievance',
    label: 'Complaint & Formal Grievance',
    hint: 'Escalated consumer, privacy, or platform governance grievance submission.',
  },
  {
    value: 'general',
    label: 'General Enquiry',
    hint: 'Other marketplace questions.',
  },
];

export function ContactFormClient({
  defaultCategory = 'booking_support',
  defaultName = '',
  defaultEmail = '',
}: ContactFormClientProps) {
  const [name, setName] = useState(defaultName);
  const [email, setEmail] = useState(defaultEmail);
  const [phone, setPhone] = useState('');
  const [category, setCategory] = useState<ContactCategory>(defaultCategory);
  const [bookingReference, setBookingReference] = useState('');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [websiteTrap, setWebsiteTrap] = useState(''); // Honeypot spam protection
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedRef, setSubmittedRef] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const res = await submitContactFormAction({
        name,
        email,
        phone,
        category,
        bookingReference,
        subject,
        message,
        honeypot: websiteTrap,
      });

      setSubmitting(false);
      if (res.error) {
        setError(res.error);
        return;
      }
      if (res.success && res.referenceNumber) {
        setSubmittedRef(res.referenceNumber);
        setSubject('');
        setMessage('');
        setBookingReference('');
      }
    } catch (err: any) {
      setSubmitting(false);
      setError(err?.message || 'Unable to submit your enquiry right now.');
    }
  }

  return (
    <div className="bg-surface rounded-card border border-border p-6 sm:p-8 shadow-card space-y-5">
      <div className="space-y-1">
        <h2 className="text-lg font-bold text-foreground flex items-center gap-2">
          <MessageSquare className="w-5 h-5 text-primary" />
          <span>Send an Enquiry or Grievance</span>
        </h2>
        <p className="text-xs text-muted-foreground">
          Submissions are stored securely in our compliance desk with a unique tracking reference.
        </p>
      </div>

      {submittedRef && (
        <div className="p-4 rounded-control bg-emerald-50 border border-emerald-200 text-emerald-950 text-xs space-y-1">
          <div className="flex items-center gap-2 font-bold text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>Your submission has been recorded</span>
          </div>
          <p>
            Reference Number:{' '}
            <strong className="font-mono text-emerald-900">{submittedRef}</strong>. Please save this
            reference for follow-ups.
          </p>
        </div>
      )}

      {error && (
        <div className="p-3.5 rounded-control bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4 text-xs">
        {/* Honeypot anti-spam field */}
        <div className="hidden" aria-hidden="true">
          <label htmlFor="contact-website-trap">Website</label>
          <input
            id="contact-website-trap"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={websiteTrap}
            onChange={(e) => setWebsiteTrap(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="contact-name" className="block font-semibold text-foreground mb-1">
              Full Name <span className="text-danger">*</span>
            </label>
            <input
              id="contact-name"
              type="text"
              required
              minLength={2}
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your full name"
              className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>

          <div>
            <label htmlFor="contact-email" className="block font-semibold text-foreground mb-1">
              Email Address <span className="text-danger">*</span>
            </label>
            <input
              id="contact-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="contact-category" className="block font-semibold text-foreground mb-1">
              Enquiry Category <span className="text-danger">*</span>
            </label>
            <select
              id="contact-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as ContactCategory)}
              className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground mt-1">
              {CATEGORY_OPTIONS.find((o) => o.value === category)?.hint}
            </p>
          </div>

          <div>
            <label htmlFor="contact-phone" className="block font-semibold text-foreground mb-1">
              Mobile Number (Optional)
            </label>
            <input
              id="contact-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="10-digit Indian mobile"
              className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="contact-booking-ref" className="block font-semibold text-foreground mb-1">
              Booking / Payment Reference (Optional)
            </label>
            <input
              id="contact-booking-ref"
              type="text"
              value={bookingReference}
              onChange={(e) => setBookingReference(e.target.value)}
              placeholder="e.g. PKB-20261210-XXXX"
              className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground font-mono focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>

          <div>
            <label htmlFor="contact-subject" className="block font-semibold text-foreground mb-1">
              Subject <span className="text-danger">*</span>
            </label>
            <input
              id="contact-subject"
              type="text"
              required
              minLength={4}
              maxLength={160}
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Brief summary of your request"
              className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>
        </div>

        <div>
          <label htmlFor="contact-message" className="block font-semibold text-foreground mb-1">
            Details <span className="text-danger">*</span>
          </label>
          <textarea
            id="contact-message"
            required
            minLength={15}
            maxLength={3000}
            rows={5}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="Describe your booking, owner, payment, privacy, or grievance enquiry clearly. Do not include card numbers or passwords."
            className="w-full px-3 py-2 rounded-control border border-border bg-surface-muted text-foreground focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
          />
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="px-5 py-2.5 bg-primary hover:bg-primary-hover text-white font-bold rounded-control shadow-xs transition-colors inline-flex items-center gap-2 disabled:opacity-60"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
          <span>{submitting ? 'Submitting...' : 'Submit Support / Grievance Request'}</span>
        </button>
      </form>
    </div>
  );
}
