'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CheckCircle2,
  Sparkles,
  PartyPopper,
  Car,
  MapPin,
  Clock,
  ShieldCheck,
  ArrowRight,
  ExternalLink,
  Copy,
  Check,
  Building,
  CreditCard,
  Zap,
  Calendar,
  Navigation,
  X,
  Phone,
  Mail,
  User,
  AlertCircle
} from 'lucide-react';
import { ParkingSpace, Booking } from '@/types/database';

/**
 * Triggers a vibrant, multi-stage celebratory confetti explosion
 */
export function triggerCelebrationConfetti() {
  if (typeof window === 'undefined') return;
  void import('canvas-confetti')
    .then(({ default: confetti }) => {
      // 1. Left cannon burst
      confetti({
        particleCount: 50,
        angle: 60,
        spread: 60,
        origin: { x: 0.1, y: 0.75 },
        colors: ['#10b981', '#059669', '#f59e0b', '#6366f1', '#ec4899', '#3b82f6'],
        zIndex: 99999,
      });

      // 2. Right cannon burst
      confetti({
        particleCount: 50,
        angle: 120,
        spread: 60,
        origin: { x: 0.9, y: 0.75 },
        colors: ['#10b981', '#059669', '#f59e0b', '#6366f1', '#ec4899', '#3b82f6'],
        zIndex: 99999,
      });

      // 3. Central glittering star shower after 250ms
      setTimeout(() => {
        confetti({
          particleCount: 70,
          spread: 100,
          origin: { x: 0.5, y: 0.6 },
          colors: ['#10b981', '#f59e0b', '#3b82f6', '#8b5cf6'],
          zIndex: 99999,
        });
      }, 250);
    })
    .catch((err) => {
      // Confetti is purely decorative; fail silently if not supported
      console.debug('Confetti display notice:', err);
    });
}

// ============================================================================
// 1. ACCOUNT CREATED CELEBRATION MODAL
// ============================================================================
export interface AccountCreatedModalProps {
  isOpen: boolean;
  onClose: () => void;
  user: {
    fullName: string;
    email: string;
    phone?: string | null;
    role: 'customer' | 'provider' | string;
    publicId?: string;
  };
  onProceed?: () => void;
}

export function AccountCreatedCelebrationModal({
  isOpen,
  onClose,
  user,
  onProceed,
}: AccountCreatedModalProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isOpen) {
      triggerCelebrationConfetti();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const isHost = user.role === 'provider';

  function handleCopyId() {
    if (user.publicId) {
      navigator.clipboard.writeText(user.publicId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg bg-surface border border-emerald-500/30 rounded-3xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300">
        {/* Top Gradient Banner */}
        <div className="h-2.5 bg-gradient-to-r from-emerald-500 via-teal-500 to-indigo-500 w-full" />

        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-5 right-5 p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-colors"
          aria-label="Close celebration dialog"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="p-6 sm:p-8 space-y-6">
          {/* Header & Icon */}
          <div className="text-center space-y-3">
            <div className="relative inline-flex items-center justify-center">
              <div className="absolute inset-0 bg-emerald-500/20 rounded-full blur-xl animate-pulse" />
              <div className="relative w-16 h-16 bg-gradient-to-tr from-emerald-500 to-teal-400 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-emerald-500/30">
                <PartyPopper className="w-8 h-8 animate-bounce" />
              </div>
            </div>

            <div>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-700 text-xs font-bold rounded-full mb-2 border border-emerald-200">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Account Verified & Ready</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-black text-foreground tracking-tight">
                Welcome to ParkBnB, <span className="text-primary">{user.fullName.split(' ')[0]}</span>! 🎉
              </h2>
              <p className="text-xs sm:text-sm text-muted-foreground mt-1 max-w-sm mx-auto">
                {isHost
                  ? 'Your host account is activated. You are ready to monetize your parking spaces.'
                  : 'Your driver account is active. Enjoy seamless, reserved parking with guaranteed spots.'}
              </p>
            </div>
          </div>

          {/* Account Profile Summary Card */}
          <div className="bg-surface-muted/80 border border-border rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border/60">
              <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
                Account Credentials
              </span>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-emerald-100 text-emerald-800 text-[11px] font-bold rounded-full">
                <ShieldCheck className="w-3 h-3" />
                Active
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              <div className="flex items-center gap-2 text-foreground font-medium">
                <User className="w-4 h-4 text-primary shrink-0" />
                <span className="truncate">{user.fullName}</span>
              </div>
              <div className="flex items-center gap-2 text-foreground font-medium">
                <Mail className="w-4 h-4 text-primary shrink-0" />
                <span className="truncate">{user.email}</span>
              </div>
              {user.phone && (
                <div className="flex items-center gap-2 text-foreground font-medium">
                  <Phone className="w-4 h-4 text-primary shrink-0" />
                  <span>{user.phone}</span>
                </div>
              )}
              {user.publicId && (
                <div className="flex items-center justify-between gap-1 bg-surface p-1.5 rounded-control border border-border">
                  <span className="font-mono font-bold text-primary truncate text-[11px]">
                    {user.publicId}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyId}
                    className="p-1 hover:bg-surface-muted rounded text-muted-foreground hover:text-foreground transition-colors"
                    title="Copy Public ID"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* What to Do Next / Action Steps */}
          <div className="space-y-2.5">
            <h4 className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
              <span>What You Can Do Next</span>
            </h4>

            {isHost ? (
              <div className="grid grid-cols-1 gap-2 text-xs">
                <div className="flex items-start gap-3 p-3 bg-surface border border-border rounded-xl">
                  <div className="w-7 h-7 bg-primary-soft text-primary rounded-lg flex items-center justify-center shrink-0 font-bold text-xs mt-0.5">
                    1
                  </div>
                  <div>
                    <p className="font-bold text-foreground">List Your Empty Parking Space</p>
                    <p className="text-muted-foreground text-[11px]">
                      Add your driveway, residential slot, or commercial bay in 2 minutes.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 bg-surface border border-border rounded-xl">
                  <div className="w-7 h-7 bg-primary-soft text-primary rounded-lg flex items-center justify-center shrink-0 font-bold text-xs mt-0.5">
                    2
                  </div>
                  <div>
                    <p className="font-bold text-foreground">Fast-Track Verification</p>
                    <p className="text-muted-foreground text-[11px]">
                      Our team verifies your spot location and photos within 2-4 hours to go live.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 bg-surface border border-border rounded-xl">
                  <div className="w-7 h-7 bg-primary-soft text-primary rounded-lg flex items-center justify-center shrink-0 font-bold text-xs mt-0.5">
                    3
                  </div>
                  <div>
                    <p className="font-bold text-foreground">Receive Guaranteed Rent</p>
                    <p className="text-muted-foreground text-[11px]">
                      Earnings are credited directly to your bank account or UPI automatically.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2 text-xs">
                <div className="flex items-start gap-3 p-3 bg-surface border border-border rounded-xl">
                  <div className="w-7 h-7 bg-primary-soft text-primary rounded-lg flex items-center justify-center shrink-0 font-bold text-xs mt-0.5">
                    1
                  </div>
                  <div>
                    <p className="font-bold text-foreground">Search Nearby Parking</p>
                    <p className="text-muted-foreground text-[11px]">
                      Find available parking spots near your destination with real-time slot clearance.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 bg-surface border border-border rounded-xl">
                  <div className="w-7 h-7 bg-primary-soft text-primary rounded-lg flex items-center justify-center shrink-0 font-bold text-xs mt-0.5">
                    2
                  </div>
                  <div>
                    <p className="font-bold text-foreground">Save Your Vehicle Details</p>
                    <p className="text-muted-foreground text-[11px]">
                      Add your car or two-wheeler number plate for instant zero-wait gate clearance.
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3 p-3 bg-surface border border-border rounded-xl">
                  <div className="w-7 h-7 bg-primary-soft text-primary rounded-lg flex items-center justify-center shrink-0 font-bold text-xs mt-0.5">
                    3
                  </div>
                  <div>
                    <p className="font-bold text-foreground">Navigate with Turn-by-Turn Maps</p>
                    <p className="text-muted-foreground text-[11px]">
                      Get guided straight to your exact bay with Google Maps directions.
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Action CTAs */}
          <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={() => {
                onClose();
                if (onProceed) onProceed();
              }}
              className="flex-1 py-3 px-4 bg-primary hover:bg-primary-hover text-white font-extrabold rounded-xl shadow-lg shadow-primary/20 text-xs flex items-center justify-center gap-2 transition-all transform active:scale-95"
            >
              <span>{isHost ? 'Go to Host Dashboard' : 'Explore Parking Spots'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            {isHost ? (
              <Link
                href="/host/spaces/new"
                onClick={onClose}
                className="py-3 px-4 bg-surface-muted hover:bg-surface border border-border text-foreground font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-colors"
              >
                <span>List Space Now</span>
              </Link>
            ) : (
              <Link
                href="/account/vehicles"
                onClick={onClose}
                className="py-3 px-4 bg-surface-muted hover:bg-surface border border-border text-foreground font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-colors"
              >
                <span>Add Vehicle</span>
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 2. SPACE CREATED CELEBRATION MODAL (FOR HOSTS)
// ============================================================================
export interface SpaceCreatedModalProps {
  isOpen: boolean;
  onClose: () => void;
  space: ParkingSpace;
  onAddAnother?: () => void;
  onViewSpaces?: () => void;
}

export function SpaceCreatedCelebrationModal({
  isOpen,
  onClose,
  space,
  onAddAnother,
  onViewSpaces,
}: SpaceCreatedModalProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isOpen) {
      triggerCelebrationConfetti();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  function handleCopySpaceId() {
    if (space.space_public_id) {
      navigator.clipboard.writeText(space.space_public_id);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg bg-surface border border-emerald-500/30 rounded-3xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300 max-h-[92vh] flex flex-col">
        {/* Top Decorative Gradient */}
        <div className="h-2.5 bg-gradient-to-r from-emerald-500 via-teal-500 to-indigo-500 w-full shrink-0" />

        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-5 right-5 p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-colors z-10"
          aria-label="Close celebration dialog"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="p-6 sm:p-8 space-y-5 overflow-y-auto">
          {/* Header */}
          <div className="text-center space-y-2">
            <div className="relative inline-flex items-center justify-center">
              <div className="absolute inset-0 bg-emerald-500/20 rounded-full blur-xl animate-pulse" />
              <div className="relative w-16 h-16 bg-gradient-to-tr from-emerald-500 to-teal-400 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-emerald-500/30">
                <CheckCircle2 className="w-9 h-9 animate-bounce" />
              </div>
            </div>

            <div>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-amber-50 text-amber-700 text-xs font-bold rounded-full mb-2 border border-amber-200">
                <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping inline-block" />
                <span>Submitted for Fast-Track Review</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-black text-foreground tracking-tight">
                Your Space is Saved! 🚀🎉
              </h2>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                Congratulations! Your parking bay has been registered and queued for fast admin verification.
              </p>
            </div>
          </div>

          {/* Space Details Card */}
          <div className="bg-surface-muted/90 border border-border rounded-2xl p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="font-extrabold text-foreground text-sm leading-tight">
                  {space.title}
                </h3>
                <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                  <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span>
                    {space.property?.area || 'Designated Area'}, {space.property?.city || 'India'}
                  </span>
                </p>
              </div>

              {space.space_public_id && (
                <div className="flex items-center gap-1 bg-surface px-2 py-1 rounded-control border border-border shrink-0">
                  <span className="font-mono text-[11px] font-bold text-primary">
                    {space.space_public_id}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopySpaceId}
                    className="p-0.5 hover:bg-surface-muted rounded text-muted-foreground"
                    title="Copy Space Public ID"
                  >
                    {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  </button>
                </div>
              )}
            </div>

            {/* Quick Metrics Bar */}
            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-border/70 text-center">
              <div className="p-2 bg-surface rounded-xl border border-border/60">
                <span className="text-[10px] text-muted-foreground block font-medium">Bay Identifier</span>
                <span className="font-bold text-foreground text-xs">{space.identifier || 'Bay Reserved'}</span>
              </div>
              <div className="p-2 bg-surface rounded-xl border border-border/60">
                <span className="text-[10px] text-muted-foreground block font-medium">Hourly Rate</span>
                <span className="font-extrabold text-emerald-600 text-xs">₹{space.hourly_rate}/hr</span>
              </div>
              <div className="p-2 bg-surface rounded-xl border border-border/60">
                <span className="text-[10px] text-muted-foreground block font-medium">Daily Rate</span>
                <span className="font-bold text-foreground text-xs">
                  {space.daily_rate ? `₹${space.daily_rate}/day` : 'Flexible'}
                </span>
              </div>
            </div>

            {/* Key Amenities */}
            <div className="flex flex-wrap gap-1.5 pt-1">
              <span className="px-2 py-0.5 bg-surface text-muted-foreground text-[10px] font-semibold rounded-md border border-border capitalize">
                {space.parking_type} parking
              </span>
              {space.has_ev_charging && (
                <span className="px-2 py-0.5 bg-emerald-50 text-emerald-700 text-[10px] font-semibold rounded-md border border-emerald-200 flex items-center gap-1">
                  <Zap className="w-3 h-3" /> EV Charging
                </span>
              )}
              {space.security_features?.map((sec, idx) => (
                <span key={idx} className="px-2 py-0.5 bg-surface text-muted-foreground text-[10px] font-semibold rounded-md border border-border capitalize">
                  {sec.replace('_', ' ')}
                </span>
              ))}
            </div>
          </div>

          {/* What Happens Next Checklist */}
          <div className="space-y-2">
            <h4 className="text-xs font-bold text-foreground uppercase tracking-wider">
              What Happens Next
            </h4>

            <div className="space-y-2 text-xs">
              <div className="flex items-start gap-3 p-2.5 bg-surface border border-border rounded-xl">
                <div className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                  1
                </div>
                <div>
                  <p className="font-bold text-foreground">Admin Verification (2-4 Hours)</p>
                  <p className="text-muted-foreground text-[11px]">
                    Our operations team verifies your location landmark and gate photos to ensure high booking conversion.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 p-2.5 bg-surface border border-border rounded-xl">
                <div className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                  2
                </div>
                <div>
                  <p className="font-bold text-foreground">Instant Real-Time Notification</p>
                  <p className="text-muted-foreground text-[11px]">
                    You will receive an automated alert the moment your listing is approved and made live to customers.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3 p-2.5 bg-surface border border-border rounded-xl">
                <div className="w-6 h-6 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                  3
                </div>
                <div>
                  <p className="font-bold text-foreground">Automated Direct Payouts</p>
                  <p className="text-muted-foreground text-[11px]">
                    Every completed reservation is settled directly into your linked bank account or UPI ID.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Action CTAs */}
          <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              onClick={() => {
                onClose();
                if (onViewSpaces) onViewSpaces();
              }}
              className="flex-1 py-3 px-4 bg-primary hover:bg-primary-hover text-white font-extrabold rounded-xl shadow-lg shadow-primary/20 text-xs flex items-center justify-center gap-2 transition-all transform active:scale-95"
            >
              <span>View in My Spaces</span>
              <ArrowRight className="w-4 h-4" />
            </button>

            {onAddAnother && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onAddAnother();
                }}
                className="py-3 px-4 bg-surface-muted hover:bg-surface border border-border text-foreground font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-colors"
              >
                <span>Add Another Bay</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// 3. BOOKING CONFIRMED CELEBRATION MODAL (FOR CUSTOMERS)
// ============================================================================
export interface BookingConfirmedModalProps {
  isOpen: boolean;
  onClose: () => void;
  booking: Booking;
  space: ParkingSpace;
  onViewPass?: () => void;
}

export function BookingConfirmedCelebrationModal({
  isOpen,
  onClose,
  booking,
  space,
  onViewPass,
}: BookingConfirmedModalProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isOpen) {
      triggerCelebrationConfetti();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  function handleCopyBookingRef() {
    navigator.clipboard.writeText(booking.booking_reference);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  // Format dates & times
  const startDate = new Date(booking.start_time);
  const endDate = new Date(booking.end_time);
  const timeFormat: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: true };
  const dateFormat: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

  const startFormatted = `${startDate.toLocaleDateString('en-IN', dateFormat)} at ${startDate.toLocaleTimeString('en-IN', timeFormat)}`;
  const endFormatted = `${endDate.toLocaleDateString('en-IN', dateFormat)} at ${endDate.toLocaleTimeString('en-IN', timeFormat)}`;

  // Google Maps navigation url
  const mapsNavUrl =
    space.google_maps_link ||
    (space.property?.latitude && space.property?.longitude
      ? `https://www.google.com/maps/dir/?api=1&destination=${space.property.latitude},${space.property.longitude}`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
          `${space.title}, ${space.property?.area || ''}, ${space.property?.city || 'India'}`
        )}`);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-md animate-in fade-in duration-200">
      <div className="relative w-full max-w-lg bg-surface border border-emerald-500/30 rounded-3xl shadow-2xl overflow-hidden animate-in zoom-in-95 duration-300 max-h-[94vh] flex flex-col">
        {/* Top Decorative Gradient */}
        <div className="h-2.5 bg-gradient-to-r from-emerald-500 via-teal-500 to-indigo-500 w-full shrink-0" />

        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-5 right-5 p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-colors z-10"
          aria-label="Close celebration dialog"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="p-6 sm:p-8 space-y-5 overflow-y-auto">
          {/* Header */}
          <div className="text-center space-y-2">
            <div className="relative inline-flex items-center justify-center">
              <div className="absolute inset-0 bg-emerald-500/20 rounded-full blur-xl animate-pulse" />
              <div className="relative w-16 h-16 bg-gradient-to-tr from-emerald-500 to-teal-400 text-white rounded-2xl flex items-center justify-center shadow-lg shadow-emerald-500/30">
                <CheckCircle2 className="w-9 h-9 animate-bounce" />
              </div>
            </div>

            <div>
              <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-emerald-50 text-emerald-700 text-xs font-bold rounded-full mb-1 border border-emerald-200">
                <Sparkles className="w-3.5 h-3.5" />
                <span>Reserved & Confirmed</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-black text-foreground tracking-tight">
                Your Spot is Booked! 🎯🏁
              </h2>
              <p className="text-xs text-muted-foreground max-w-sm mx-auto">
                Your parking bay is reserved and guaranteed. Present your booking pass at the gate barrier.
              </p>
            </div>
          </div>

          {/* Digital Booking Pass Ticket Card */}
          <div className="bg-surface-muted/90 border border-border rounded-2xl p-4 space-y-3.5">
            {/* Reference Header */}
            <div className="flex items-center justify-between pb-2.5 border-b border-border/70">
              <div>
                <span className="text-[10px] text-muted-foreground uppercase font-bold tracking-wider block">
                  Booking Reference
                </span>
                <span className="font-mono text-base font-extrabold text-primary">
                  {booking.booking_reference}
                </span>
              </div>
              <button
                type="button"
                onClick={handleCopyBookingRef}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-surface hover:bg-surface-muted text-foreground text-xs font-semibold rounded-lg border border-border shadow-xs transition-colors"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>

            {/* Location & Bay */}
            <div className="space-y-1 text-xs">
              <h3 className="font-extrabold text-foreground text-sm flex items-center gap-1.5">
                <Building className="w-4 h-4 text-primary shrink-0" />
                <span>{space.title}</span>
              </h3>
              <p className="text-muted-foreground flex items-center gap-1 pl-5">
                <MapPin className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                <span>
                  {space.landmark || space.property?.landmark || space.property?.address_line1},{' '}
                  {space.property?.area || 'Designated Zone'}, {space.property?.city || 'India'}
                </span>
              </p>
              <div className="pl-5 pt-1.5 flex flex-wrap gap-1.5">
                {space.identifier && (
                  <span className="inline-block px-2 py-0.5 bg-primary-soft text-primary font-bold text-[11px] rounded-md border border-primary/20">
                    Allocated: {space.identifier}
                  </span>
                )}
                {(booking.owner_public_id || space.owner_public_id) && (
                  <span className="inline-block px-2 py-0.5 bg-purple-50 text-purple-800 font-mono font-bold text-[11px] rounded-md border border-purple-200">
                    Owner ID: {booking.owner_public_id || space.owner_public_id}
                  </span>
                )}
                {(booking.space_public_id || space.space_public_id) && (
                  <span className="inline-block px-2 py-0.5 bg-surface text-foreground font-mono font-bold text-[11px] rounded-md border border-border">
                    Space ID: {booking.space_public_id || space.space_public_id}
                  </span>
                )}
                {booking.customer_public_id && (
                  <span className="inline-block px-2 py-0.5 bg-cyan-50 text-cyan-900 font-mono font-bold text-[11px] rounded-md border border-cyan-200">
                    Your Driver ID: {booking.customer_public_id}
                  </span>
                )}
              </div>
            </div>

            {/* Schedule & Price Row */}
            <div className="grid grid-cols-2 gap-2 pt-2 border-t border-border/70 text-xs">
              <div className="p-2.5 bg-surface rounded-xl border border-border/60 space-y-0.5">
                <span className="text-[10px] text-muted-foreground font-semibold flex items-center gap-1">
                  <Calendar className="w-3 h-3 text-primary" /> Arrival
                </span>
                <span className="font-bold text-foreground block text-[11px] leading-tight">
                  {startFormatted}
                </span>
              </div>

              <div className="p-2.5 bg-surface rounded-xl border border-border/60 space-y-0.5">
                <span className="text-[10px] text-muted-foreground font-semibold flex items-center gap-1">
                  <Clock className="w-3 h-3 text-primary" /> Departure
                </span>
                <span className="font-bold text-foreground block text-[11px] leading-tight">
                  {endFormatted}
                </span>
              </div>
            </div>

            {/* Total Paid & Vehicle */}
            <div className="flex items-center justify-between pt-1 text-xs px-1">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Car className="w-4 h-4 text-foreground" />
                <span className="font-semibold text-foreground">
                  {booking.vehicle?.registration_number || booking.vehicle_number || 'Standard Vehicle'}
                </span>
              </div>
              <div className="text-right">
                <span className="text-[10px] text-muted-foreground block font-medium">Total Paid</span>
                <span className="font-extrabold text-sm text-emerald-600">
                  ₹{booking.total_amount}
                </span>
              </div>
            </div>

            {/* Gate Instructions Box */}
            <div className="p-3 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl text-[11px] space-y-1 text-amber-900 dark:text-amber-200">
              <span className="font-bold flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-amber-700" />
                Gate Clearance Instructions:
              </span>
              <p>
                {space.access_instructions ||
                  'Show your booking reference code or registered vehicle number at the security barrier.'}
              </p>
            </div>

            {/* Accepted Cancellation Policy Notice */}
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] space-y-1 text-slate-700">
              <div className="flex items-center justify-between font-bold text-slate-900">
                <span>Cancellation Policy ({booking.accepted_policy_version || 'v1.0.0'})</span>
                <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800">
                  Payment Captured
                </span>
              </div>
              <p>
                Your booking is confirmed. Voluntary cancellation is restricted under the accepted cancellation policy. Contact Parkbnb support if you experience an exceptional situation.
              </p>
            </div>
          </div>

          {/* Arrival Checklist */}
          <div className="space-y-2 text-xs">
            <h4 className="font-bold text-foreground uppercase tracking-wider text-[11px]">
              What to Do When You Arrive
            </h4>

            <div className="grid grid-cols-1 gap-2">
              <div className="flex items-start gap-2.5 p-2 bg-surface border border-border rounded-xl">
                <div className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-[10px] shrink-0 mt-0.5">
                  1
                </div>
                <p className="text-muted-foreground text-[11px]">
                  <strong className="text-foreground">Tap Navigate:</strong> Open the Google Maps link below to drive directly to the gate entrance.
                </p>
              </div>

              <div className="flex items-start gap-2.5 p-2 bg-surface border border-border rounded-xl">
                <div className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-[10px] shrink-0 mt-0.5">
                  2
                </div>
                <p className="text-muted-foreground text-[11px]">
                  <strong className="text-foreground">Gate Entry:</strong> Show your reference code <span className="font-mono font-bold text-primary">{booking.booking_reference}</span> to the security guard.
                </p>
              </div>

              <div className="flex items-start gap-2.5 p-2 bg-surface border border-border rounded-xl">
                <div className="w-5 h-5 rounded-full bg-primary/10 text-primary flex items-center justify-center font-bold text-[10px] shrink-0 mt-0.5">
                  3
                </div>
                <p className="text-muted-foreground text-[11px]">
                  <strong className="text-foreground">Running Late?</strong> You can extend your duration anytime from your bookings panel before expiry.
                </p>
              </div>
            </div>
          </div>

          {/* Action CTAs */}
          <div className="pt-2 flex flex-col sm:flex-row gap-2.5">
            <a
              href={mapsNavUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex-1 py-3 px-4 bg-primary hover:bg-primary-hover text-white font-extrabold rounded-xl shadow-lg shadow-primary/20 text-xs flex items-center justify-center gap-2 transition-all transform active:scale-95"
            >
              <Navigation className="w-4 h-4" />
              <span>Navigate in Google Maps</span>
              <ExternalLink className="w-3.5 h-3.5 opacity-80" />
            </a>

            <button
              type="button"
              onClick={() => {
                onClose();
                if (onViewPass) onViewPass();
              }}
              className="py-3 px-4 bg-surface-muted hover:bg-surface border border-border text-foreground font-bold rounded-xl text-xs flex items-center justify-center gap-1.5 transition-colors"
            >
              <span>View Access Pass</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
