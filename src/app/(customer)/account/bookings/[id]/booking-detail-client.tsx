'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import {
  MapPin,
  Calendar,
  Clock,
  Car,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  LifeBuoy,
  Star,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  QrCode,
  IndianRupee,
  Receipt,
  LogIn,
  LogOut,
  Navigation,
  Check,
  Sparkles,
  Zap,
  MessageSquare,
  Mail,
  Printer,
  X,
} from 'lucide-react';
const BookingChatPanel = dynamic(
  () => import('@/components/messages/booking-chat-panel').then((m) => m.BookingChatPanel),
  { ssr: false }
);
import {
  evaluateCheckInWindow,
  formatCheckInTimeLabel,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';
import { isBookingPassVisible } from '@/lib/booking/payment-visibility';
import { loadRazorpayCheckoutScript } from '@/lib/ui/razorpay-checkout';
import {
  customerCheckInAction,
  resendBookingReceiptEmailAction,
} from '@/server/actions/booking-actions';
import {
  submitCustomerCancellationRequestAction,
  withdrawCustomerCancellationRequestAction,
} from '@/server/actions/cancellation-actions';
import {
  customerRespondCheckoutAction,
  customerQuoteExtensionAction,
  customerInitiateExtensionPaymentAction,
  customerConfirmExtensionPaymentAction,
  customerFailExtensionPaymentAction,
  escalateOverstayDisputeAction,
} from '@/server/actions/overstay-actions';
import { generateGoogleMapsDirectionUrl } from '@/lib/location/pincode-directory';
import { submitReviewAction } from '@/server/actions/review-actions';
import { subscribePortalRealtimeEvents } from '@/lib/realtime/use-portal-sync';
import {
  Booking,
  BookingExtension,
  BookingPolicyAcceptance,
  BookingStatusHistoryEntry,
  CancellationPolicy,
  CancellationRequest,
  NotificationEvent,
  RefundEntity,
  Review,
} from '@/types/database';

export function BookingDetailClient({
  booking,
  customerProfile,
  initialReview,
  initialExtensions = [],
  initialHistory = [],
  initialNotifications = [],
  initialPolicyAcceptance = null,
  initialCancellationRequests = [],
  initialRefunds = [],
  activePolicy = null,
}: {
  booking: Booking;
  customerProfile?: { fullName?: string; email?: string; phone?: string };
  initialReview?: Review | null;
  initialExtensions?: BookingExtension[];
  initialHistory?: BookingStatusHistoryEntry[];
  initialNotifications?: NotificationEvent[];
  initialPolicyAcceptance?: BookingPolicyAcceptance | null;
  initialCancellationRequests?: CancellationRequest[];
  initialRefunds?: RefundEntity[];
  activePolicy?: CancellationPolicy | null;
}) {
  const router = useRouter();

  const [currentBooking, setCurrentBooking] = useState<Booking>(booking);
  const [extensions, setExtensions] = useState<BookingExtension[]>(initialExtensions);
  const [history, setHistory] = useState<BookingStatusHistoryEntry[]>(initialHistory);
  const [notifications, setNotifications] = useState<NotificationEvent[]>(initialNotifications);
  const [cancellationRequests, setCancellationRequests] = useState<CancellationRequest[]>(initialCancellationRequests);
  const [refunds, setRefunds] = useState<RefundEntity[]>(initialRefunds);

  // Keep client state synchronized whenever Next.js server props refresh
  useEffect(() => {
    setCurrentBooking(booking);
  }, [booking]);
  useEffect(() => {
    setExtensions(initialExtensions);
  }, [initialExtensions]);
  useEffect(() => {
    setHistory(initialHistory);
  }, [initialHistory]);
  useEffect(() => {
    setNotifications(initialNotifications);
  }, [initialNotifications]);
  useEffect(() => {
    setCancellationRequests(initialCancellationRequests);
  }, [initialCancellationRequests]);
  useEffect(() => {
    setRefunds(initialRefunds);
  }, [initialRefunds]);

  // Real-time cross-panel sync for THIS booking (updates instantly if Host/Admin acts!)
  useEffect(() => {
    return subscribePortalRealtimeEvents(
      (evt) => {
        if (evt.bookingId && evt.bookingId !== currentBooking.id) return;
        if (evt.patch && evt.bookingId === currentBooking.id) {
          setCurrentBooking((prev) => ({ ...prev, ...evt.patch } as Booking));
        }
        fetch(`/api/realtime/booking/${currentBooking.id}`, { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data?.success && data.booking) {
              setCurrentBooking(data.booking);
            }
            if (Array.isArray(data?.extensions)) {
              setExtensions(data.extensions);
            }
            if (Array.isArray(data?.history)) {
              setHistory(data.history);
            }
          })
          .catch(() => {});
      },
      ['booking', 'cancellation']
    );
  }, [currentBooking.id]);
  const [showCancelRequestModal, setShowCancelRequestModal] = useState(false);
  const [showHostChatModal, setShowHostChatModal] = useState(false);
  const [cancelReasonOption, setCancelReasonOption] = useState('Medical or travel emergency');
  const [cancelDescription, setCancelDescription] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelSuccess, setCancelSuccess] = useState<string | null>(null);

  // In / Out & Checkout Response state
  const [checkInLoading, setCheckInLoading] = useState(false);
  const [checkOutLoading, setCheckOutLoading] = useState(false);
  const [responseLoading, setResponseLoading] = useState<'leaving' | 'left' | null>(null);
  const [gateFeedback, setGateFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Live timer for active & confirmed sessions (ticks every 15s for accurate countdown)
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (
      currentBooking.status === 'active' ||
      currentBooking.status === 'confirmed' ||
      currentBooking.status === 'disputed'
    ) {
      const timer = setInterval(() => setNow(Date.now()), 15000);
      return () => clearInterval(timer);
    }
  }, [currentBooking.status]);

  // Extension UI & Payment State
  const [showExtensionPanel, setShowExtensionPanel] = useState(false);
  const [extensionMinutes, setExtensionMinutes] = useState<number>(30);
  const [customMinutesInput, setCustomMinutesInput] = useState<string>('45');
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [extensionQuote, setExtensionQuote] = useState<{
    eligible: boolean;
    error?: string;
    requestedEndTime?: string;
    pricing?: {
      additionalMinutes: number;
      hourlyRate: number;
      multiplierApplied: number;
      baseAmount: number;
      platformFee: number;
      taxAmount: number;
      totalAmount: number;
    };
  } | null>(null);
  const [pendingExtension, setPendingExtension] = useState<BookingExtension | null>(null);
  const [extending, setExtending] = useState(false);
  const [extendFeedback, setExtendFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [escalating, setEscalating] = useState(false);
  const [emailingPass, setEmailingPass] = useState(false);
  const [emailPassFeedback, setEmailPassFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Review state
  const [rating, setRating] = useState(initialReview?.rating || 5);
  const [reviewComment, setReviewComment] = useState(initialReview?.comment || '');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewSuccess, setReviewSuccess] = useState(Boolean(initialReview));
  const [publishedReview, setPublishedReview] = useState<Review | null>(initialReview || null);

  async function handleEmailReceiptAndPass() {
    setEmailingPass(true);
    setEmailPassFeedback(null);
    const res = await resendBookingReceiptEmailAction(currentBooking.id);
    setEmailingPass(false);
    if ((res as any)?.error) {
      setEmailPassFeedback({ type: 'error', message: (res as any).error });
    } else if ((res as any)?.success) {
      setEmailPassFeedback({
        type: 'success',
        message: `Gate Pass & Tax Receipt emailed to ${(res as any).recipient}.`,
      });
    }
  }

  // Handle Customer Check-In (When In)
  async function handleCheckIn() {
    if (!confirm('Confirm arrival at the gate and check in to your assigned parking slot?')) return;
    setCheckInLoading(true);
    setGateFeedback(null);

    const result = await customerCheckInAction(currentBooking.id);
    setCheckInLoading(false);

    if (result.error) {
      setGateFeedback({ type: 'error', message: result.error });
    } else if (result.booking) {
      setCurrentBooking(result.booking);
      setGateFeedback({
        type: 'success',
        message: `Check-in confirmed! Your vehicle is cleared for entry into Slot ${result.booking.space?.identifier || 'B-14'}.`,
      });
      router.refresh();
    }
  }

  // Handle Customer Checkout Response ("I'm Leaving" or "I've Left")
  async function handleCheckoutResponse(response: 'leaving' | 'left') {
    setResponseLoading(response);
    setCheckOutLoading(response === 'left');
    setGateFeedback(null);

    const result = await customerRespondCheckoutAction({
      bookingId: currentBooking.id,
      response,
    });

    setResponseLoading(null);
    setCheckOutLoading(false);

    if (result.error) {
      setGateFeedback({ type: 'error', message: result.error });
    } else if (result.booking) {
      setCurrentBooking(result.booking);
      setGateFeedback({
        type: 'success',
        message:
          response === 'leaving'
            ? 'Recorded: You indicated you are leaving on time. Your space stays protected until departure is confirmed.'
            : 'Departure declared! The host has been notified to confirm physical vacancy of the parking space.',
      });
      router.refresh();
    }
  }

  // Handle Customer Check-Out ("I've Left" departure declaration)
  async function handleCheckOut() {
    if (!confirm('Declare that your vehicle has left the parking space? The host will be notified to confirm vacancy.')) return;
    await handleCheckoutResponse('left');
  }

  async function handleCheckExtensionQuote(mins: number) {
    setExtensionMinutes(mins);
    setShowExtensionPanel(true);
    setQuoteLoading(true);
    setExtensionQuote(null);
    setExtendFeedback(null);

    const res = await customerQuoteExtensionAction({
      bookingId: currentBooking.id,
      additionalMinutes: mins,
    });
    setQuoteLoading(false);
    setExtensionQuote(res as any);
  }

  async function handleStartExtensionPayment() {
    setExtending(true);
    setExtendFeedback(null);

    const attemptKey =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `ext_${crypto.randomUUID()}`
        : `ext_${currentBooking.id}_${extensionMinutes}_${Date.now()}`;

    const initRes = await customerInitiateExtensionPaymentAction({
      bookingId: currentBooking.id,
      additionalMinutes: extensionMinutes,
      idempotencyKey: attemptKey,
    });

    if (
      initRes.error ||
      !initRes.extension ||
      !initRes.razorpayConfigured ||
      !initRes.razorpayOrderId ||
      !initRes.keyId
    ) {
      setExtending(false);
      setExtendFeedback({
        type: 'error',
        message:
          initRes.error ||
          'Razorpay payment gateway is not configured. Extension payment cannot proceed.',
      });
      return;
    }

    const sdkReady = await loadRazorpayCheckoutScript();
    const RazorpayConstructor =
      typeof window !== 'undefined'
        ? (window as unknown as { Razorpay?: new (opts: Record<string, unknown>) => { open: () => void; on: (evt: string, cb: (resp: any) => void) => void } }).Razorpay
        : undefined;

    if (!sdkReady || !RazorpayConstructor) {
      await customerFailExtensionPaymentAction({
        extensionId: initRes.extension.id,
        reason: 'Failed to load Razorpay Checkout SDK',
      });
      setExtending(false);
      setExtendFeedback({
        type: 'error',
        message: 'Could not load Razorpay Checkout SDK. Please check your internet connection and retry.',
      });
      return;
    }

    const extensionRecord = initRes.extension;
    setPendingExtension(extensionRecord);

    let paymentSettled = false;

    const rzp = new RazorpayConstructor({
      key: initRes.keyId,
      amount: initRes.amountPaise || Math.round(extensionRecord.total_amount * 100),
      currency: initRes.currency || 'INR',
      name: 'ParkBnB Parking Extension',
      description: `+${extensionMinutes} min extension (${currentBooking.booking_reference})`,
      order_id: initRes.razorpayOrderId,
      prefill: {
        name: customerProfile?.fullName || currentBooking.customer?.full_name || '',
        email: customerProfile?.email || currentBooking.customer?.email || '',
        contact: customerProfile?.phone || currentBooking.customer?.phone || '',
      },
      theme: { color: '#0F3D34' },
      handler: async (response: {
        razorpay_payment_id: string;
        razorpay_order_id: string;
        razorpay_signature: string;
      }) => {
        paymentSettled = true;
        setExtending(true);
        setExtendFeedback(null);

        try {
          const payRes = await customerConfirmExtensionPaymentAction({
            extensionId: extensionRecord.id,
            paymentId: response.razorpay_payment_id,
            orderId: response.razorpay_order_id,
            signature: response.razorpay_signature,
          });

          setExtending(false);
          setPendingExtension(null);

          if (payRes.error) {
            setExtendFeedback({ type: 'error', message: payRes.error });
          } else if (payRes.booking) {
            setCurrentBooking(payRes.booking);
            if (Array.isArray((payRes as any).extensions) && (payRes as any).extensions.length > 0) {
              setExtensions((payRes as any).extensions);
            } else if (payRes.extension) {
              setExtensions((prev) => [
                payRes.extension!,
                ...prev.filter((e) => e.id !== payRes.extension!.id),
              ]);
            }
            if (Array.isArray((payRes as any).statusHistory)) {
              setHistory((payRes as any).statusHistory);
            }
            setExtensionQuote(null);
            setShowExtensionPanel(false);
            setExtendFeedback({
              type: 'success',
              message: `Payment confirmed via Razorpay! Checkout extended to ${new Date(
                payRes.booking.end_time
              ).toLocaleString('en-IN', {
                timeZone: 'Asia/Kolkata',
                dateStyle: 'medium',
                timeStyle: 'short',
              })}.`,
            });
            router.refresh();
          }
        } catch {
          setExtending(false);
          setPendingExtension(null);
          setExtendFeedback({
            type: 'error',
            message: 'Unable to verify Razorpay payment response. Please refresh or contact support if debited.',
          });
        }
      },
      modal: {
        ondismiss: async () => {
          if (paymentSettled) return;
          paymentSettled = true;
          try {
            const failRes = await customerFailExtensionPaymentAction({
              extensionId: extensionRecord.id,
              reason: 'Customer closed Razorpay checkout before completing payment',
            });
            if (Array.isArray((failRes as any)?.extensions) && (failRes as any).extensions.length > 0) {
              setExtensions((failRes as any).extensions);
            }
            if (Array.isArray((failRes as any)?.statusHistory) && (failRes as any).statusHistory.length > 0) {
              setHistory((failRes as any).statusHistory);
            }
          } catch {
            // Ignore cleanup errors on dismiss
          }
          setExtending(false);
          setPendingExtension(null);
          setExtendFeedback({
            type: 'error',
            message: 'Extension payment was cancelled. Your scheduled checkout time was not modified.',
          });
          router.refresh();
        },
      },
    });

    rzp.on('payment.failed', async (failureResp: { error?: { description?: string; reason?: string } }) => {
      if (paymentSettled) return;
      paymentSettled = true;
      const reason =
        failureResp?.error?.description ||
        failureResp?.error?.reason ||
        'Payment declined on Razorpay gateway';
      try {
        const failRes = await customerFailExtensionPaymentAction({
          extensionId: extensionRecord.id,
          reason,
        });
        if (Array.isArray((failRes as any)?.extensions) && (failRes as any).extensions.length > 0) {
          setExtensions((failRes as any).extensions);
        }
        if (Array.isArray((failRes as any)?.statusHistory) && (failRes as any).statusHistory.length > 0) {
          setHistory((failRes as any).statusHistory);
        }
      } catch {
        // Ignore cleanup errors
      }
      setExtending(false);
      setPendingExtension(null);
      setExtendFeedback({
        type: 'error',
        message: `Extension payment failed: ${reason}. Your scheduled checkout time was not modified.`,
      });
      router.refresh();
    });

    rzp.open();
  }

  async function handleCancelExtensionPayment() {
    if (!pendingExtension) return;
    setExtending(true);
    await customerFailExtensionPaymentAction({
      extensionId: pendingExtension.id,
      reason: 'Customer cancelled extension payment',
    });
    setExtending(false);
    setPendingExtension(null);
    setExtendFeedback({
      type: 'error',
      message: 'Extension payment was cancelled. Your scheduled checkout time was not modified.',
    });
    router.refresh();
  }

  async function handleEscalateIssue() {
    const issue = prompt('Briefly describe the checkout/overstay issue for ParkBnB Support:');
    if (!issue || issue.trim().length < 5) return;
    setEscalating(true);
    const res = await escalateOverstayDisputeAction({
      bookingId: currentBooking.id,
      reason: issue.trim(),
    });
    setEscalating(false);
    if (res.error) {
      setGateFeedback({ type: 'error', message: res.error });
    } else {
      setGateFeedback({
        type: 'success',
        message: `Support escalation ticket ${res.ticketNumber} created. ParkBnB Operations will coordinate with the host.`,
      });
      router.refresh();
    }
  }

  async function handleSubmitCancellationRequest(e: React.FormEvent) {
    e.preventDefault();
    setCancelling(true);
    setCancelError(null);
    setCancelSuccess(null);

    const result = await submitCustomerCancellationRequestAction({
      bookingId: currentBooking.id,
      reason: cancelReasonOption,
      description: cancelDescription.trim() || undefined,
    });

    setCancelling(false);
    if (result.error) {
      setCancelError(result.error);
    } else if (result.request) {
      setCancellationRequests((prev) => [result.request!, ...prev]);
      setCurrentBooking((prev) => ({
        ...prev,
        booking_state: 'cancellation_requested',
        cancellation_status: 'submitted',
      }));
      setShowCancelRequestModal(false);
      setCancelDescription('');
      setCancelSuccess(
        'Cancellation request submitted for admin review. Your booking remains confirmed until reviewed by ParkBnB Operations.'
      );
      router.refresh();
    }
  }

  async function handleWithdrawCancellationRequest(requestId: string) {
    if (!confirm('Withdraw your cancellation request and keep your booking confirmed?')) return;
    setCancelling(true);
    setCancelError(null);
    const res = await withdrawCustomerCancellationRequestAction(requestId);
    setCancelling(false);
    if (res.error) {
      setCancelError(res.error);
    } else if (res.request) {
      setCancellationRequests((prev) => prev.map((r) => (r.id === requestId ? res.request! : r)));
      setCurrentBooking((prev) => ({
        ...prev,
        booking_state: 'confirmed',
        cancellation_status: 'cancelled_by_customer',
      }));
      setCancelSuccess('Cancellation request withdrawn. Your confirmed reservation remains active.');
      router.refresh();
    }
  }

  async function handleReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    setReviewSubmitting(true);

    const result = await submitReviewAction({
      bookingId: currentBooking.id,
      rating,
      comment: reviewComment,
    });

    setReviewSubmitting(false);

    if (result.success) {
      setReviewSuccess(true);
      if (result.review) {
        setPublishedReview(result.review);
      }
    } else {
      alert(result.error || 'Failed to submit review');
    }
  }

  // Calculate remaining / overdue minutes cleanly in booking timeline
  let elapsedMinutes = 0;
  if (currentBooking.status === 'active' && currentBooking.check_in_at) {
    const startMs = new Date(currentBooking.check_in_at).getTime();
    elapsedMinutes = Math.max(1, Math.floor((now - startMs) / (1000 * 60)));
  }

  const endMs = new Date(currentBooking.end_time).getTime();
  const checkInEval = evaluateCheckInWindow(currentBooking, now);
  const isNoShowExpired =
    currentBooking.status === 'expired' ||
    isUncheckedInExpiredBooking(currentBooking, now);
  const isFinalized =
    currentBooking.status === 'completed' ||
    currentBooking.status.includes('cancelled') ||
    isNoShowExpired ||
    currentBooking.status === 'payment_failed' ||
    currentBooking.occupancy_status === 'vacant_confirmed' ||
    currentBooking.checkout_status === 'CHECKOUT_COMPLETED';

  const remainingMinutes = Math.max(0, Math.ceil((endMs - now) / (1000 * 60)));
  const isPastScheduledEnd = !isFinalized && !isNaN(endMs) && now > endMs;
  const isOverstay =
    !isFinalized &&
    (isPastScheduledEnd ||
      currentBooking.checkout_status === 'OVERDUE_UNCONFIRMED' ||
      currentBooking.checkout_status === 'OVERSTAY_CONFIRMED' ||
      currentBooking.occupancy_status === 'overstay_confirmed');
  const overstayMinutes = isPastScheduledEnd ? Math.max(1, Math.floor((now - endMs) / (1000 * 60))) : 0;
  const isPaymentConfirmed = isBookingPassVisible(currentBooking);

  if (!isPaymentConfirmed) {
    const isActiveHold = currentBooking.status === 'hold_pending';
    return (
      <div className="max-w-2xl mx-auto space-y-6 pb-24 md:pb-6">
        <Link
          href="/account/bookings"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="w-4 h-4" /> Back to My Bookings
        </Link>

        <div className="bg-surface rounded-card border-2 border-amber-300 p-6 sm:p-8 shadow-sm space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2.5 rounded-xl bg-amber-50 text-amber-700 border border-amber-200 shrink-0">
              <Lock className="w-6 h-6" />
            </div>
            <div className="space-y-1.5">
              <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 inline-block">
                {isActiveHold ? 'Payment Pending • Temporary Hold' : 'Payment Not Confirmed'}
              </span>
              <h1 className="text-lg sm:text-xl font-black text-foreground">
                {isActiveHold
                  ? 'Complete Payment to Unlock Your Gate Pass & Details'
                  : 'Reservation Not Confirmed — No Gate Pass Issued'}
              </h1>
              <p className="text-xs text-muted-foreground leading-relaxed">
                {isActiveHold
                  ? 'Your 10-minute checkout hold is protecting this time slot while payment is pending. Gate access instructions, QR pass, slot details, and tax receipts unlock only after payment confirmation.'
                  : 'Payment for this reservation attempt was not completed or confirmed. No space booking was finalized and no gate pass or QR code was generated.'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-border">
            {isActiveHold && currentBooking.space_id && (
              <Link
                href={`/parking/${currentBooking.space_id}`}
                className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs"
              >
                Return to Parking Space Checkout
              </Link>
            )}
            <Link
              href="/search"
              className="px-4 py-2 bg-surface-muted hover:bg-surface border border-border text-foreground text-xs font-semibold rounded-control"
            >
              Find Parking Spaces
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-24 md:pb-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          href="/account/bookings"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline"
        >
          <ArrowLeft className="w-4 h-4" /> Back to My Bookings
        </Link>
        <div className="flex items-center gap-2">
          {currentBooking.source === 'quick_book' || currentBooking.booking_type === 'instant' ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-extrabold uppercase px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300">
              <Zap className="w-3.5 h-3.5" /> Quick Book Pass
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
              <Calendar className="w-3.5 h-3.5" /> Scheduled Booking
            </span>
          )}
          {!isFinalized && (
            <span className="text-[11px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-primary-soft text-primary">
              {remainingMinutes} min remaining
            </span>
          )}
        </div>
      </div>

      {cancelError && (
        <div className="p-3.5 bg-red-50 border border-red-200 text-red-700 rounded-control text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{cancelError}</span>
        </div>
      )}

      {cancelSuccess && (
        <div className="p-3.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-control text-xs flex items-center gap-2 font-semibold">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{cancelSuccess}</span>
        </div>
      )}

      {extendFeedback && (
        <div
          className={`p-3.5 rounded-control text-xs flex items-center gap-2 border ${
            extendFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-semibold'
              : 'bg-red-50 border-red-200 text-red-800 font-semibold'
          }`}
        >
          {extendFeedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{extendFeedback.message}</span>
        </div>
      )}

      {/* Expired Reservation Notice (Booked Window Completed Without Check-In) */}
      {isNoShowExpired && (
        <div className="p-4 rounded-card bg-amber-50 border-2 border-amber-300 text-amber-950 space-y-2 shadow-sm">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <div className="font-black uppercase tracking-wider text-amber-800">
                Reservation Expired — Check-In Window Ended
              </div>
              <p className="font-semibold text-sm text-amber-950">
                This booking was not checked in during your reserved parking window ({formatCheckInTimeLabel(currentBooking.start_time, currentBooking.space?.availability_timezone)} – {formatCheckInTimeLabel(currentBooking.end_time, currentBooking.space?.availability_timezone)}) and has expired automatically. Check-in is closed.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Overdue / Checkout Unresolved Alert (Phase 7) */}
      {isOverstay && (
        <div className="p-4 rounded-card bg-rose-50 border-2 border-rose-300 text-rose-950 space-y-3 shadow-sm">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-1 text-xs">
              <div className="font-black uppercase tracking-wider text-rose-700">
                {currentBooking.checkout_status === 'OVERSTAY_CONFIRMED'
                  ? 'Overstay Confirmed — Additional Charges Apply'
                  : currentBooking.checkout_status === 'DEPARTURE_DECLARED'
                    ? 'Departure Declared — Awaiting Owner Verification'
                    : 'Scheduled Parking Time Ended'}
              </div>
              <p className="font-semibold text-sm text-rose-950">
                Your scheduled parking time has ended. Please confirm that your vehicle has left or contact the owner.
              </p>
              <p className="text-rose-800">
                Scheduled checkout was{' '}
                <strong className="font-mono">
                  {new Date(currentBooking.end_time).toLocaleString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </strong>{' '}
                ({overstayMinutes} min past checkout).
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {currentBooking.customer_response_status !== 'left' && (
              <button
                type="button"
                disabled={responseLoading !== null}
                onClick={() => handleCheckoutResponse('left')}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-control"
              >
                {responseLoading === 'left' ? 'Submitting...' : "I've Left"}
              </button>
            )}
            <button
              type="button"
              onClick={() => handleCheckExtensionQuote(extensionMinutes)}
              className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control"
            >
              Request Extension
            </button>
            <button
              type="button"
              disabled={escalating}
              onClick={handleEscalateIssue}
              className="px-4 py-2 bg-white border border-rose-300 text-rose-800 hover:bg-rose-100 text-xs font-bold rounded-control"
            >
              {escalating ? 'Escalating...' : 'Contact Support / Host'}
            </button>
          </div>
        </div>
      )}

      {gateFeedback && (
        <div
          className={`p-3.5 rounded-control text-xs flex items-center gap-2 border animate-in fade-in duration-200 ${
            gateFeedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900 font-semibold'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {gateFeedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0" />
          )}
          <span>{gateFeedback.message}</span>
        </div>
      )}

      {/* ============================================================= */}
      {/* SECTION: REAL-TIME "WHEN IN" & "WHEN OUT" GATE MANAGEMENT PASS */}
      {/* ============================================================= */}

      {/* State 1: Confirmed Arrival Window -> Prompt to Check-In ("When In") only inside booked window */}
      {currentBooking.status === 'confirmed' && !isNoShowExpired && (
        <div className="bg-gradient-to-r from-blue-900 to-indigo-900 text-white rounded-card p-6 shadow-xl space-y-4 border border-blue-700/50">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-xl bg-blue-500/20 text-cyan-300 border border-blue-400/30">
                <LogIn className="w-6 h-6" />
              </div>
              <div>
                <span className="text-[10px] font-mono uppercase tracking-wider text-cyan-300 font-bold block">
                  Step 1 • Gate Arrival Check-In
                </span>
                <h2 className="text-lg font-black text-white mt-0.5">
                  {checkInEval.reason === 'not_yet_open'
                    ? 'Upcoming Reservation — Check-In Not Open Yet'
                    : 'Arrived at the Parking Gate?'}
                </h2>
                <p className="text-xs text-blue-200 mt-1 max-w-lg leading-relaxed">
                  {checkInEval.reason === 'not_yet_open'
                    ? `Check-in is permitted strictly within your booked window (${formatCheckInTimeLabel(currentBooking.start_time, currentBooking.space?.availability_timezone)} – ${formatCheckInTimeLabel(currentBooking.end_time, currentBooking.space?.availability_timezone)}). A reminder email will be sent 15 minutes before start.`
                    : <>When you reach <strong className="text-white">{currentBooking.space?.property?.area || 'the premises'}</strong>, click Confirm Gate Entry before <strong className="text-white">{formatCheckInTimeLabel(currentBooking.end_time, currentBooking.space?.availability_timezone)}</strong> to notify the security guard and start your authorized parking session in Slot <span className="font-mono font-bold text-cyan-300">{currentBooking.space?.identifier || 'B-14'}</span>.</>}
                </p>
              </div>
            </div>

            {checkInEval.allowed ? (
              <button
                onClick={handleCheckIn}
                disabled={checkInLoading}
                className="px-6 py-3 bg-cyan-500 hover:bg-cyan-400 active:bg-cyan-600 text-slate-950 font-black text-xs rounded-xl shadow-lg shadow-cyan-500/25 transition-all flex items-center justify-center gap-2 shrink-0 disabled:opacity-50"
              >
                {checkInLoading ? (
                  <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                ) : (
                  <LogIn className="w-4 h-4" />
                )}
                <span>Confirm Gate Entry (Check In)</span>
              </button>
            ) : (
              <button
                type="button"
                disabled
                className="px-5 py-3 bg-blue-800/70 text-blue-200 border border-blue-600/60 font-bold text-xs rounded-xl flex items-center justify-center gap-2 shrink-0 cursor-not-allowed"
              >
                <Clock className="w-4 h-4" />
                <span>Opens at {formatCheckInTimeLabel(currentBooking.start_time, currentBooking.space?.availability_timezone)}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* State 2: Actively Parked -> Live Timer & Check-Out ("When Out") */}
      {currentBooking.status === 'active' && (
        <div className="bg-gradient-to-r from-emerald-950 via-slate-900 to-slate-900 border-2 border-emerald-500 rounded-card p-6 shadow-xl space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <span className="relative flex h-3.5 w-3.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                <span className="relative inline-flex rounded-full h-3.5 w-3.5 bg-emerald-500"></span>
              </span>
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-mono font-black text-emerald-400 uppercase tracking-wider">
                    Live Session Active
                  </span>
                  <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full font-mono font-bold">
                    Slot {currentBooking.space?.identifier}
                  </span>
                </div>
                <h2 className="text-lg font-black text-white mt-0.5">Vehicle Currently Parked</h2>
              </div>
            </div>

            {/* Check-Out Action Button */}
            <button
              onClick={handleCheckOut}
              disabled={checkOutLoading}
              className="px-6 py-3 bg-emerald-500 hover:bg-emerald-400 active:bg-emerald-600 text-slate-950 font-black text-xs rounded-xl shadow-lg shadow-emerald-500/25 transition-all flex items-center justify-center gap-2 shrink-0 disabled:opacity-50"
            >
              {checkOutLoading ? (
                <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
              ) : (
                <LogOut className="w-4 h-4" />
              )}
              <span>Confirm Gate Exit (Check Out)</span>
            </button>
          </div>

          {/* Active Session Timers */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-xl space-y-1">
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">Entry Logged</span>
              <span className="font-bold text-white font-mono">
                {currentBooking.check_in_at
                  ? new Date(currentBooking.check_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                  : 'Just now'}
              </span>
            </div>

            <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-xl space-y-1">
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">Time Elapsed</span>
              <span className="font-bold text-emerald-400 font-mono text-sm">
                {Math.floor(elapsedMinutes / 60)}h {elapsedMinutes % 60}m
              </span>
            </div>

            <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-xl space-y-1">
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">Booked Until</span>
              <span className="font-bold text-white font-mono">
                {new Date(currentBooking.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            </div>

            <div className="p-3 bg-slate-950/80 border border-slate-800 rounded-xl space-y-1">
              <span className="text-slate-400 block text-[10px] uppercase font-semibold">Vehicle Plate</span>
              <span className="font-mono font-black text-cyan-300">
                {currentBooking.vehicle?.registration_number || 'Cleared Plate'}
              </span>
            </div>
          </div>

          {/* Overstay Warning Banner if driver is still parked past end_time */}
          {isOverstay && (
            <div className="p-3.5 bg-rose-500/10 border border-rose-500/30 rounded-xl text-rose-300 text-xs flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
                <span>
                  <strong>Checkout Deadline Passed:</strong> {overstayMinutes} min overdue past booked departure. Confirm departure or purchase an extension.
                </span>
              </div>
              <button
                type="button"
                onClick={() => handleCheckExtensionQuote(extensionMinutes)}
                className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white font-bold text-[11px] rounded-lg shrink-0 ml-2"
              >
                Extend Parking
              </button>
            </div>
          )}
        </div>
      )}

      {/* Checkout Response & Automated Reminders Card (No QR Required) */}
      {!isFinalized && (
        <div className="bg-surface rounded-card p-5 border border-border shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-border pb-3">
            <div>
              <h3 className="text-sm font-bold text-foreground flex items-center gap-2">
                <Clock className="w-4 h-4 text-primary" />
                <span>Checkout Status & Departure Controls</span>
              </h3>
              <p className="text-xs text-muted-foreground mt-0.5">
                Scheduled checkout:{' '}
                <strong className="text-foreground font-mono">
                  {new Date(currentBooking.end_time).toLocaleString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </strong>{' '}
                {isPastScheduledEnd
                  ? `• ${overstayMinutes} min past scheduled end`
                  : `• ${Math.floor(remainingMinutes / 60)}h ${remainingMinutes % 60}m remaining (15m reminder & auto-checkout on finish)`}
              </p>
            </div>
            <span className="text-[10px] font-mono font-bold uppercase px-2.5 py-1 rounded-full bg-surface-muted border border-border text-foreground w-fit">
              {(currentBooking.checkout_status || currentBooking.status).replace(/_/g, ' ')}
            </span>
          </div>

          <div className="flex flex-wrap gap-2.5">
            {currentBooking.customer_response_status !== 'left' && !isPastScheduledEnd && (
              <button
                type="button"
                disabled={responseLoading !== null}
                onClick={() => handleCheckoutResponse('leaving')}
                className={`px-4 py-2 text-xs font-bold rounded-control border transition-colors ${
                  currentBooking.customer_response_status === 'leaving'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                    : 'bg-surface-muted border-border text-foreground hover:bg-surface'
                }`}
              >
                {responseLoading === 'leaving'
                  ? 'Saving...'
                  : currentBooking.customer_response_status === 'leaving'
                    ? "Confirmed: I'm Leaving on Time"
                    : "I'm Leaving on Time"}
              </button>
            )}

            <button
              type="button"
              disabled={responseLoading !== null}
              onClick={() => handleCheckoutResponse('left')}
              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-control shadow-xs"
            >
              {responseLoading === 'left' ? 'Declaring Departure...' : "I've Left (Declare Departure)"}
            </button>

            <button
              type="button"
              onClick={() => handleCheckExtensionQuote(extensionMinutes)}
              className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs"
            >
              Extend Parking Time
            </button>
          </div>

          {notifications.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-border/70">
              <div className="text-[10px] font-bold uppercase text-muted-foreground">Recent Checkout Alerts</div>
              {notifications.slice(0, 3).map((n) => (
                <div key={n.id} className="p-2.5 rounded-control bg-surface-muted/60 border border-border/60 text-xs">
                  <div className="font-bold text-foreground">{n.title}</div>
                  <div className="text-[11px] text-muted-foreground">{n.message}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* State 3: Completed Session -> Log Summary */}
      {currentBooking.status === 'completed' && (
        <div className="bg-surface rounded-card p-5 border border-border space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span className="text-xs font-bold text-foreground uppercase tracking-wider">
                Gate Entry & Exit Log Record
              </span>
            </div>
            <span className="text-[10px] bg-emerald-50 text-emerald-800 px-2 py-0.5 rounded-full font-bold border border-emerald-200">
              Slot Released & Returned to Inventory
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-surface-muted p-3.5 rounded-control font-mono">
            <div>
              <span className="text-[10px] text-muted-foreground block font-sans">Check-In Timestamp</span>
              <span className="font-bold text-foreground">
                {currentBooking.check_in_at
                  ? new Date(currentBooking.check_in_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                  : 'Recorded'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground block font-sans">Check-Out Timestamp</span>
              <span className="font-bold text-foreground">
                {currentBooking.check_out_at
                  ? new Date(currentBooking.check_out_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                  : 'Recorded'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground block font-sans">Assigned Bay</span>
              <span className="font-bold text-primary">{currentBooking.space?.identifier}</span>
            </div>
            <div>
              <span className="text-[10px] text-muted-foreground block font-sans">Overstay Notes</span>
              <span className="font-bold text-foreground">
                {currentBooking.overstay_minutes ? `${currentBooking.overstay_minutes}m (₹${currentBooking.overstay_amount})` : 'Zero Overstay (On Time)'}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Confirmed Gate Clearance Pass Card */}
      <div className="bg-surface rounded-card border-2 border-emerald-500/40 p-5 sm:p-8 shadow-card space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-border pb-6">
          <div>
            <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 bg-emerald-50 px-2.5 py-1 rounded-full inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {currentBooking.status === 'confirmed'
                ? 'Confirmed Parking Pass'
                : currentBooking.status.replace(/_/g, ' ').toUpperCase()}
            </span>
            <h1 className="text-xl sm:text-2xl font-black text-foreground mt-2">
              {currentBooking.space?.title || 'Parking Space'}
            </h1>
            <div className="text-xs text-muted-foreground flex items-center gap-1.5 mt-1 flex-wrap">
              <MapPin className="w-3.5 h-3.5 text-primary shrink-0" />
              <span>
                {currentBooking.space?.property?.address_line1 || 'Designated Premises'},{' '}
                {currentBooking.space?.property?.area || currentBooking.space?.property?.city || 'Verified Location'}
              </span>
              <span>•</span>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-surface-muted border border-border text-foreground font-semibold">
                Space ID: {currentBooking.space_public_id || currentBooking.space?.space_public_id || 'PBN-S-VERIFIED'}
              </span>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-purple-50 text-purple-800 border border-purple-200 font-semibold">
                Owner ID: {currentBooking.owner_public_id || currentBooking.space?.owner_public_id || 'PBN-O-VERIFIED'}
              </span>
              {currentBooking.customer_public_id && (
                <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-cyan-50 text-cyan-900 border border-cyan-200 font-semibold">
                  Your Driver ID: {currentBooking.customer_public_id}
                </span>
              )}
            </div>

            {/* Landmark Visual Cue Badge */}
            {(currentBooking.space?.landmark || currentBooking.space?.property?.landmark) && (
              <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded bg-amber-500/10 border border-amber-500/20 text-amber-900 text-xs font-semibold">
                <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                <span>
                  <strong>Nearby Landmark:</strong> {currentBooking.space?.landmark || currentBooking.space?.property?.landmark}
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center gap-3">
            {/* Space Photo Thumbnail (if uploaded) */}
            {currentBooking.space?.photos && currentBooking.space.photos[0] && (
              <div className="hidden sm:block w-16 h-16 rounded-control overflow-hidden border border-border shrink-0 shadow-xs">
                <img
                  src={currentBooking.space.photos[0].storage_path}
                  alt="Spot"
                  className="w-full h-full object-cover"
                />
              </div>
            )}

            <div className="bg-surface-muted p-4 rounded-control text-center shrink-0 border border-border flex-1 sm:flex-initial">
              <div className="text-[10px] uppercase font-bold text-muted-foreground">Assigned Slot</div>
              <div className="text-xl font-black text-primary font-mono">
                {currentBooking.space?.identifier || 'Bay Assigned'}
              </div>
              <div className="text-[10px] text-muted-foreground font-mono mt-0.5">
                {currentBooking.booking_reference}
              </div>
            </div>

            {/* Direct Google Maps Navigation Button */}
            <a
              href={generateGoogleMapsDirectionUrl({
                address: currentBooking.space?.property?.address_line1,
                landmark: currentBooking.space?.landmark || currentBooking.space?.property?.landmark,
                area: currentBooking.space?.property?.area,
                city: currentBooking.space?.property?.city,
                postal_code: currentBooking.space?.property?.postal_code,
                latitude: currentBooking.space?.property?.latitude,
                longitude: currentBooking.space?.property?.longitude,
                customUrl: currentBooking.space?.google_maps_link || currentBooking.space?.property?.google_maps_link,
              })}
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-3 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-control shadow transition-all flex flex-col sm:flex-row items-center justify-center gap-1.5 shrink-0 min-h-[44px]"
              title="Open directions in Google Maps"
            >
              <Navigation className="w-4 h-4 fill-white shrink-0" />
              <span className="font-bold">Directions</span>
            </a>
          </div>
        </div>

        {/* Access Instructions & Directions Box */}
        <div className="bg-primary-soft/50 rounded-card p-5 border border-primary/20 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-primary flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" /> Security Clearance & Entry Instructions
            </h2>
            <div className="text-[11px] font-mono text-muted-foreground">
              Verified Owner ID: <strong className="text-purple-700">{currentBooking.owner_public_id || currentBooking.space?.owner_public_id || 'PBN-O-VERIFIED'}</strong>
            </div>
          </div>
          <p className="text-xs text-foreground leading-relaxed">
            {currentBooking.space?.access_instructions ||
              'Show your booking pass to security at the gate. Display your vehicle registration plate for verification.'}
          </p>
          <div className="text-[10px] text-muted-foreground pt-1 flex items-center gap-1.5">
            <Lock className="w-3 h-3 text-muted-foreground shrink-0" />
            <span>If the gate attendant or host denies entry, quote Owner ID <strong className="font-mono text-purple-700">{currentBooking.owner_public_id || currentBooking.space?.owner_public_id || 'PBN-O-VERIFIED'}</strong> to ParkBnB 24/7 Operations for immediate resolution and 100% refund guarantee.</span>
          </div>
          {['confirmed', 'active', 'completed', 'disputed'].includes(currentBooking.status) && (
            <div className="pt-2 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowHostChatModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                <span>Message Host Directly</span>
              </button>
              <Link
                href={`/account/messages?bookingId=${currentBooking.id}`}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-surface border border-border hover:bg-surface-muted text-foreground text-xs font-semibold rounded-control"
              >
                <span>Open Messages Inbox</span>
              </Link>
            </div>
          )}
        </div>

        {/* Timings, Privacy Ref & Vehicle Clearance Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
          <div className="p-3.5 bg-surface-muted rounded-control space-y-1">
            <span className="text-muted-foreground block">Arrival Window</span>
            <span className="font-bold text-foreground">
              {new Date(currentBooking.start_time).toLocaleDateString()}
            </span>
            <span className="text-[11px] text-muted-foreground block font-mono">
              {new Date(currentBooking.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} -{' '}
              {new Date(currentBooking.end_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>

          <div className="p-3.5 bg-surface-muted rounded-control space-y-1">
            <span className="text-muted-foreground block">Authorized Vehicle</span>
            <span className="font-mono font-bold text-foreground text-sm">
              {currentBooking.vehicle?.registration_number || 'Registered Plate'}
            </span>
            <span className="text-[11px] text-muted-foreground block capitalize">
              {currentBooking.vehicle?.vehicle_type?.replace(/_/g, ' ') || 'Motor Vehicle'}
            </span>
          </div>

          <div className="p-3.5 bg-surface-muted rounded-control space-y-1">
            <span className="text-muted-foreground block flex items-center gap-1">
              <Lock className="w-3 h-3 text-primary" /> Privacy Reference
            </span>
            <span className="font-mono font-bold text-primary text-sm">
              {currentBooking.booking_customer_reference || 'PBN-REF-CONFIRMED'}
            </span>
            <span className="text-[10px] text-muted-foreground block">Protected from owner view</span>
          </div>
        </div>

        {/* QR Visual Pass Simulation */}
        <div className="bg-surface-muted p-6 rounded-card border border-border space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-6">
            <div className="space-y-1 text-center sm:text-left">
              <div className="text-xs font-bold text-foreground flex items-center gap-1.5 justify-center sm:justify-start">
                <QrCode className="w-4 h-4 text-primary" />
                <span>Gate Access Pass</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Attendant will scan or verify your vehicle plate and booking reference upon entry.
              </p>
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void handleEmailReceiptAndPass()}
                  disabled={emailingPass}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary hover:bg-primary-hover text-white text-xs font-semibold rounded-control shadow-sm transition-colors disabled:opacity-60"
                >
                  {emailingPass ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
                  <span>Email Pass &amp; Receipt</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-surface border border-border hover:bg-surface-muted text-foreground text-xs font-semibold rounded-control transition-colors"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print / Save PDF</span>
                </button>
              </div>
            </div>

            <div className="p-3 bg-white rounded-xl shadow-sm border border-slate-200 shrink-0">
              <div className="w-24 h-24 bg-slate-950 p-2 rounded flex flex-col justify-between">
                <div className="flex justify-between">
                  <div className="w-5 h-5 bg-white rounded-sm"></div>
                  <div className="w-5 h-5 bg-white rounded-sm"></div>
                </div>
                <div className="text-center font-mono text-[8px] text-white font-bold">PARKBNB</div>
                <div className="flex justify-between">
                  <div className="w-5 h-5 bg-white rounded-sm"></div>
                  <div className="w-2 h-2 bg-white rounded-sm"></div>
                </div>
              </div>
            </div>
          </div>

          {emailPassFeedback && (
            <div
              className={`p-2.5 rounded-control text-xs border ${
                emailPassFeedback.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              {emailPassFeedback.message}
            </div>
          )}
        </div>

        {/* Itemized Payment Receipt Breakdown */}
        <div className="bg-surface-muted p-5 rounded-card border border-border space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-foreground flex items-center gap-1.5">
              <Receipt className="w-4 h-4 text-primary" />
              <span>Tax Invoice & Payment Receipt</span>
            </h3>
            <span className="text-[10px] font-mono text-muted-foreground">INR (₹)</span>
          </div>

          <div className="space-y-1.5 text-xs text-muted-foreground border-t border-border pt-2">
            <div className="flex justify-between">
              <span>Parking Base Rate ({currentBooking.total_hours} hrs):</span>
              <span className="font-mono text-foreground">₹{Number(currentBooking.base_amount || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span>Platform Convenience Fee (15%):</span>
              <span className="font-mono text-foreground">₹{Number(currentBooking.platform_fee || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between">
              <span>GST on Service Fee (18%):</span>
              <span className="font-mono text-foreground">₹{Number(currentBooking.tax_amount || 0).toFixed(2)}</span>
            </div>
            <div className="flex justify-between border-t border-border pt-2 text-sm font-bold text-foreground">
              <span>Total Paid (Captured):</span>
              <span className="font-mono text-emerald-700">₹{Number(currentBooking.total_amount || 0).toFixed(2)}</span>
            </div>
          </div>
        </div>

        {/* Controls: Verified Extension System & Cancellation */}
        {!isFinalized && (
          <div className="border-t border-border pt-6 space-y-4">
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted-foreground font-semibold">Quick Extend:</span>
                {[
                  { mins: 15, label: '+15 min' },
                  { mins: 30, label: '+30 min' },
                  { mins: 60, label: '+1 hour' },
                  { mins: 120, label: '+2 hours' },
                ].map((opt) => (
                  <button
                    key={opt.mins}
                    type="button"
                    onClick={() => handleCheckExtensionQuote(opt.mins)}
                    className={`px-3 py-1.5 rounded-control text-xs font-bold border transition-colors ${
                      showExtensionPanel && extensionMinutes === opt.mins
                        ? 'bg-primary text-white border-primary'
                        : 'bg-surface border-border text-foreground hover:bg-surface-muted'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={15}
                    max={720}
                    step={15}
                    value={customMinutesInput}
                    onChange={(e) => setCustomMinutesInput(e.target.value)}
                    className="w-16 px-2 py-1.5 text-xs rounded-control border border-border bg-surface font-mono"
                    aria-label="Custom extension minutes"
                  />
                  <button
                    type="button"
                    onClick={() => handleCheckExtensionQuote(Math.max(15, Number(customMinutesInput) || 30))}
                    className="px-2.5 py-1.5 rounded-control bg-surface-muted border border-border text-xs font-bold hover:bg-surface"
                  >
                    Custom (min)
                  </button>
                </div>
              </div>

              {(currentBooking.status === 'confirmed' || currentBooking.status === 'active') &&
                !cancellationRequests.some((r) => r.status === 'submitted' || r.status === 'under_review') && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowCancelRequestModal(true)}
                      disabled={cancelling}
                      className="px-4 py-2 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 rounded-control text-xs font-bold transition-colors disabled:opacity-50 flex items-center justify-center gap-1.5"
                    >
                      <LifeBuoy className="w-3.5 h-3.5" />
                      <span>Request Cancellation / Contact Support</span>
                    </button>
                  </div>
                )}
            </div>

            {showExtensionPanel && (
              <div className="p-4 rounded-card bg-surface-muted/70 border border-border space-y-3 text-xs">
                {quoteLoading ? (
                  <div className="flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Checking host schedule, existing reservations, and extension fee...</span>
                  </div>
                ) : extensionQuote && !extensionQuote.eligible ? (
                  <div className="p-3 rounded-control bg-red-50 border border-red-200 text-red-800 font-semibold flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{extensionQuote.error || 'Extension unavailable for this period.'}</span>
                  </div>
                ) : extensionQuote?.eligible && extensionQuote.pricing ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-foreground">
                        Extend by +{extensionQuote.pricing.additionalMinutes} min (New checkout:{' '}
                        <span className="font-mono text-primary">
                          {new Date(extensionQuote.requestedEndTime!).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata',
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </span>
                        )
                      </span>
                      <span className="font-mono font-black text-emerald-700 text-sm">
                        ₹{extensionQuote.pricing.totalAmount.toFixed(2)}
                      </span>
                    </div>
                    <div className="text-[11px] text-muted-foreground flex flex-wrap gap-3">
                      <span>Base: ₹{extensionQuote.pricing.baseAmount.toFixed(2)}</span>
                      <span>Service Fee: ₹{extensionQuote.pricing.platformFee.toFixed(2)}</span>
                      <span>GST: ₹{extensionQuote.pricing.taxAmount.toFixed(2)}</span>
                    </div>

                    {!pendingExtension ? (
                      <button
                        type="button"
                        disabled={extending}
                        onClick={handleStartExtensionPayment}
                        className="px-4 py-2 bg-primary hover:bg-primary-hover text-white font-bold rounded-control inline-flex items-center gap-2 disabled:opacity-60"
                      >
                        {extending ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Opening Razorpay Checkout...</span>
                          </>
                        ) : (
                          <span>Pay ₹{extensionQuote.pricing.totalAmount.toFixed(2)} via Razorpay</span>
                        )}
                      </button>
                    ) : (
                      <div className="p-3 rounded-control bg-surface border border-primary/30 space-y-2">
                        <div className="font-bold text-foreground flex items-center gap-2">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                          <span>Order {pendingExtension.razorpay_order_id} • Complete payment in Razorpay window</span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={handleCancelExtensionPayment}
                            className="px-3 py-1.5 border border-border rounded-control text-muted-foreground hover:text-foreground font-semibold"
                          >
                            Cancel & Retry
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>
        )}

        {/* Extension & Lifecycle History */}
        {(extensions.length > 0 || history.length > 0) && (
          <div className="border-t border-border pt-5 space-y-3 text-xs">
            <h3 className="font-bold text-foreground uppercase tracking-wider">Booking & Extension History</h3>
            {extensions.map((ext) => {
              const badgeClass =
                ext.status === 'approved'
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                  : ext.status === 'payment_failed' || ext.status === 'rejected'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : 'bg-amber-50 text-amber-800 border-amber-200';
              return (
                <div
                  key={ext.id}
                  className="p-2.5 rounded-control bg-surface-muted border border-border/70 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-foreground">
                        +{ext.additional_minutes} min extension
                      </span>
                      <span className={`text-[10px] font-mono font-bold px-2 py-0.5 rounded-full border uppercase ${badgeClass}`}>
                        {ext.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-0.5">
                      Until{' '}
                      {new Date(ext.requested_end_time).toLocaleString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        dateStyle: 'short',
                        timeStyle: 'short',
                      })}
                      {ext.razorpay_payment_id ? ` • Ref ${ext.razorpay_payment_id}` : ''}
                      {ext.rejection_reason ? ` — ${ext.rejection_reason}` : ''}
                    </div>
                  </div>
                  <span className="font-mono font-bold text-foreground shrink-0">₹{Number(ext.total_amount || 0).toFixed(2)}</span>
                </div>
              );
            })}
            {history.slice(0, 6).map((h) => (
              <div key={h.id} className="text-[11px] text-muted-foreground flex justify-between gap-2">
                <span>
                  <strong className="text-foreground">{h.new_checkout_status || h.new_status}</strong> — {h.reason}
                </span>
                <span className="shrink-0 font-mono">
                  {new Date(h.created_at).toLocaleTimeString('en-IN', {
                    timeZone: 'Asia/Kolkata',
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Booking Protection Policy, Cancellation Requests & Refund History */}
        <div className="border-t border-border pt-6 space-y-4">
          <div className="bg-surface-muted/70 rounded-card p-4 border border-border space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-foreground flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-primary" />
                <span>BOOKING PROTECTION &amp; ACCEPTED CANCELLATION POLICY</span>
              </div>
              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-surface border border-border font-bold">
                Policy {initialPolicyAcceptance?.policy_version || currentBooking.accepted_policy_version || activePolicy?.policy_version || 'v1.0.0'}
              </span>
            </div>
            <p className="text-muted-foreground leading-relaxed">
              Your booking is confirmed. Voluntary cancellation is restricted under the accepted cancellation policy. Contact Parkbnb support if you experience an exceptional situation.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
              <span>
                Payment Status:{' '}
                <strong className="uppercase text-foreground">
                  {(currentBooking.payment_status || 'captured').replace(/_/g, ' ')}
                </strong>{' '}
                • Refund Status:{' '}
                <strong className="uppercase text-foreground">
                  {(currentBooking.refund_status || 'not_applicable').replace(/_/g, ' ')}
                </strong>
              </span>
              <div className="flex items-center gap-3">
                <Link href="/cancellation-policy" className="text-primary font-bold hover:underline">
                  View Policy
                </Link>
                <Link href="/account/support" className="text-primary font-bold hover:underline">
                  Contact Support
                </Link>
              </div>
            </div>
          </div>

          {cancellationRequests.length > 0 && (
            <div className="space-y-2 text-xs">
              <h4 className="font-bold text-foreground uppercase tracking-wider text-[11px]">
                Cancellation Request Status
              </h4>
              {cancellationRequests.map((req) => (
                <div
                  key={req.id}
                  className="p-3.5 rounded-control bg-surface border border-border space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-foreground">
                      {req.request_type.replace(/_/g, ' ').toUpperCase()} — {req.reason}
                    </span>
                    <span
                      className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                        req.status === 'approved' || req.status === 'completed'
                          ? 'bg-emerald-100 text-emerald-800'
                          : req.status === 'rejected'
                            ? 'bg-red-100 text-red-800'
                            : req.status === 'cancelled_by_customer'
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {req.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  {req.description && (
                    <p className="text-[11px] text-muted-foreground">{req.description}</p>
                  )}
                  {req.admin_decision_reason && (
                    <p className="text-[11px] text-foreground bg-surface-muted p-2 rounded border border-border">
                      <strong>Admin Decision:</strong> {req.admin_decision_reason}
                    </p>
                  )}
                  <div className="flex items-center justify-between text-[10px] text-muted-foreground pt-1">
                    <span>Submitted {new Date(req.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</span>
                    {(req.status === 'submitted' || req.status === 'under_review') &&
                      req.requester_role === 'customer' && (
                        <button
                          type="button"
                          onClick={() => handleWithdrawCancellationRequest(req.id)}
                          disabled={cancelling}
                          className="text-primary font-bold hover:underline"
                        >
                          Withdraw Request
                        </button>
                      )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {refunds.length > 0 && (
            <div className="space-y-2 text-xs">
              <h4 className="font-bold text-foreground uppercase tracking-wider text-[11px]">
                Refund Status &amp; History
              </h4>
              {refunds.map((ref) => (
                <div
                  key={ref.id}
                  className="p-3.5 rounded-control bg-surface border border-border flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-bold text-foreground">
                      ₹{Number(ref.approved_amount ?? ref.requested_amount).toFixed(2)} ({ref.refund_type.replace(/_/g, ' ')})
                    </div>
                    <div className="text-[11px] text-muted-foreground">
                      {ref.reason}
                      {ref.provider_refund_id ? ` • Razorpay Ref: ${ref.provider_refund_id}` : ''}
                    </div>
                    {ref.failure_reason && (
                      <div className="text-[11px] text-red-700 mt-0.5">
                        Gateway Note: {ref.failure_reason}
                      </div>
                    )}
                  </div>
                  <span
                    className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded-full w-fit ${
                      ref.status === 'completed'
                        ? 'bg-emerald-100 text-emerald-800'
                        : ref.status === 'failed' || ref.status === 'manual_review'
                          ? 'bg-red-100 text-red-800'
                          : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {ref.status.replace(/_/g, ' ')}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Review Form for Bookings */}
        {(currentBooking.status === 'completed' || currentBooking.status === 'confirmed' || reviewSuccess || Boolean(initialReview)) && (
          <div className="border-t border-border pt-6 space-y-4">
            <h3 className="text-sm font-bold text-foreground flex items-center gap-1.5">
              <Star className="w-4 h-4 text-accent fill-accent" />
              <span>Rate Your Parking Experience</span>
            </h3>

            {reviewSuccess || publishedReview ? (
              <div className="p-4 bg-emerald-50 dark:bg-emerald-950/20 text-emerald-800 dark:text-emerald-200 rounded-control text-xs space-y-2 border border-emerald-200 dark:border-emerald-800">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-bold">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Your Verified Parking Review is Published</span>
                  </div>
                  <div className="flex items-center gap-0.5">
                    {[1, 2, 3, 4, 5].map((s) => (
                      <Star
                        key={s}
                        className={`w-3.5 h-3.5 ${
                          s <= (publishedReview?.rating || rating) ? 'text-accent fill-accent' : 'text-slate-300'
                        }`}
                      />
                    ))}
                  </div>
                </div>
                {(publishedReview?.comment || reviewComment) && (
                  <p className="text-muted-foreground italic pl-6 text-[11px]">
                    &quot;{publishedReview?.comment || reviewComment}&quot;
                  </p>
                )}
              </div>
            ) : (
              <form onSubmit={handleReviewSubmit} className="space-y-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">Rating:</span>
                  <div className="flex gap-1">
                    {[1, 2, 3, 4, 5].map((star) => (
                      <button
                        key={star}
                        type="button"
                        onClick={() => setRating(star)}
                        className={`p-1 rounded hover:scale-110 transition-transform ${
                          star <= rating ? 'text-accent' : 'text-slate-300'
                        }`}
                      >
                        <Star className={`w-5 h-5 ${star <= rating ? 'fill-accent' : ''}`} />
                      </button>
                    ))}
                  </div>
                </div>

                <textarea
                  rows={2}
                  value={reviewComment}
                  onChange={(e) => setReviewComment(e.target.value)}
                  placeholder="Share details about gate clearance, lighting, spot accessibility, or security..."
                  className="w-full p-2.5 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                />

                <button
                  type="submit"
                  disabled={reviewSubmitting}
                  className="px-4 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow transition-colors flex items-center gap-1.5 disabled:opacity-50"
                >
                  {reviewSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Submit Verified Review</span>
                </button>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Request Cancellation / Exceptional Review Modal */}
      {showCancelRequestModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-surface rounded-card border border-border shadow-2xl max-w-md w-full p-6 space-y-4">
            <div className="space-y-1 border-b border-border pb-3">
              <h3 className="text-base font-bold text-foreground">
                Request Cancellation / Contact Support
              </h3>
              <p className="text-xs text-muted-foreground">
                Voluntary cancellation of confirmed bookings is restricted under ParkBnB policy. Submitting this request notifies Operations for review—your booking is not automatically cancelled or refunded.
              </p>
            </div>

            <form onSubmit={handleSubmitCancellationRequest} className="space-y-3 text-xs">
              <div>
                <label className="block font-semibold text-foreground mb-1">
                  Reason for Exceptional Cancellation Request
                </label>
                <select
                  value={cancelReasonOption}
                  onChange={(e) => setCancelReasonOption(e.target.value)}
                  className="w-full px-3 py-2 bg-surface-muted border border-border rounded-control text-foreground"
                >
                  <option value="Medical or travel emergency">Medical or travel emergency</option>
                  <option value="Vehicle breakdown before arrival">Vehicle breakdown before arrival</option>
                  <option value="Parking space inaccessible or occupied">Parking space inaccessible or occupied</option>
                  <option value="Duplicate booking made in error">Duplicate booking made in error</option>
                  <option value="Other exceptional situation">Other exceptional situation</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-foreground mb-1">
                  Optional Explanation &amp; Supporting Details
                </label>
                <textarea
                  rows={3}
                  value={cancelDescription}
                  onChange={(e) => setCancelDescription(e.target.value)}
                  placeholder="Provide details to help ParkBnB Operations evaluate your request..."
                  className="w-full px-3 py-2 bg-surface-muted border border-border rounded-control text-foreground"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button
                  type="button"
                  onClick={() => setShowCancelRequestModal(false)}
                  className="px-3 py-2 border border-border rounded-control font-semibold text-muted-foreground hover:text-foreground"
                >
                  Keep Booking
                </button>
                <button
                  type="submit"
                  disabled={cancelling}
                  className="px-4 py-2 bg-primary hover:bg-primary-hover text-white font-bold rounded-control flex items-center gap-1.5 disabled:opacity-50"
                >
                  {cancelling && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Submit Request for Review</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Direct Host Chat Modal */}
      {showHostChatModal && ['confirmed', 'active', 'completed', 'disputed'].includes(currentBooking.status) && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="bg-surface rounded-t-2xl sm:rounded-card border border-border shadow-2xl w-full max-w-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-primary" /> Direct Host Messaging
              </span>
              <button
                type="button"
                onClick={() => setShowHostChatModal(false)}
                className="p-1 text-muted-foreground hover:text-foreground rounded-full"
                aria-label="Close chat dialog"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <BookingChatPanel
              bookingId={currentBooking.id}
              currentUserId={currentBooking.customer_id}
              currentUserRole="customer"
              counterpartName="Verified Parking Host"
              counterpartPublicId={currentBooking.owner_public_id || currentBooking.space?.owner_public_id || 'PBN-O-VERIFIED'}
              spaceTitle={currentBooking.space?.title}
              spaceIdentifier={currentBooking.space?.identifier}
              bookingReference={currentBooking.booking_customer_reference || currentBooking.booking_reference}
              canSend={currentBooking.status === 'confirmed' || currentBooking.status === 'active' || currentBooking.status === 'disputed'}
              compact
            />
          </div>
        </div>
      )}
    </div>
  );
}
