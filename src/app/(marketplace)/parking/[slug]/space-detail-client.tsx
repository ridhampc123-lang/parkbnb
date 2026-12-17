'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import dynamic from 'next/dynamic';
import {
  MapPin,
  ShieldCheck,
  Zap,
  Calendar,
  Clock,
  Car,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Lock,
  ArrowLeft,
  Info,
  Smartphone,
  Check,
  Plus,
  Receipt,
  FileCheck2,
  ChevronRight,
  Shield,
  Navigation,
  ExternalLink,
  Sparkles,
  Camera,
  MessageSquare,
  Mail,
  X
} from 'lucide-react';
const BookingChatPanel = dynamic(
  () => import('@/components/messages/booking-chat-panel').then((m) => m.BookingChatPanel),
  { ssr: false }
);
import { generateGoogleMapsDirectionUrl } from '@/lib/location/pincode-directory';
import {
  initiateBookingHoldAction,
  confirmBookingPaymentAction,
  checkSpaceAvailabilityAction,
  releaseBookingHoldOnFailureAction
} from '@/server/actions/booking-actions';
import {
  getActiveCancellationPolicyAction,
  acceptCancellationPolicyAction,
  initiateBookingPaymentOrderAction,
} from '@/server/actions/cancellation-actions';
import {
  DEFAULT_PARKING_TIMEZONE,
  getLocalPartsInTimezone,
  localDateTimeToUtcIso,
} from '@/lib/availability/timezone';
import {
  evaluateSpaceAvailability,
  AvailabilityRejectionReason,
} from '@/lib/availability/availability-engine';
import { subscribePortalRealtimeEvents, usePortalRealtimeSync } from '@/lib/realtime/use-portal-sync';
import {
  clearPendingBookingIntents,
  consumePendingSpaceBookingIntent,
  savePendingSpaceBookingIntent,
} from '@/lib/ui/pending-booking-intent';
import { getPortalHomePath } from '@/lib/auth/rbac';
import { recoverFromStaleServerAction } from '@/lib/ui/stale-action-recovery';
import { completeCustomerOnboardingAction, loginAction } from '@/server/actions/auth-actions';
import {
  checkMobileIdentityAction,
  sendOtpAction,
  verifyOtpAction,
  getCustomerMemoryAction,
  saveCustomerVehicleAction
} from '@/server/actions/otp-actions';
import { BookingConfirmedCelebrationModal } from '@/components/ui/celebration-modals';
import {
  ParkingSpace,
  CustomerVehicle,
  VehicleType,
  Profile,
  Booking,
  WeeklyScheduleRule,
  CancellationPolicy,
  UserRole,
} from '@/types/database';

export function SpaceDetailClient({
  space,
  weeklyRules = [],
  initialSessionRole = null,
}: {
  space: ParkingSpace;
  weeklyRules?: WeeklyScheduleRule[];
  initialSessionRole?: UserRole | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  usePortalRealtimeSync({ role: 'public', autoRefreshRouter: false });
  const [realtimeAvailabilityTick, setRealtimeAvailabilityTick] = useState(0);
  const listingTimezone = space.availability_timezone || DEFAULT_PARKING_TIMEZONE;

  // -------------------------------------------------------------
  // 1. Public Discovery & Time Selection State (No auth required)
  // -------------------------------------------------------------
  const todayStr = useMemo(
    () => getLocalPartsInTimezone(Date.now(), listingTimezone).dateStr,
    [listingTimezone]
  );

  const paramStartDate = searchParams?.get('start_date');
  const paramStartTime = searchParams?.get('start_time');
  const paramEndDate = searchParams?.get('end_date');
  const paramEndTime = searchParams?.get('end_time');

  const initialStartDate = paramStartDate || todayStr;
  const initialEndDate =
    paramEndDate && paramEndDate >= initialStartDate ? paramEndDate : initialStartDate;

  const [startDate, setStartDate] = useState(initialStartDate);
  const [startTime, setStartTime] = useState(paramStartTime || '10:00');
  const [endDate, setEndDate] = useState(initialEndDate);
  const [endTime, setEndTime] = useState(paramEndTime || '14:00');
  const [vehicleType, setVehicleType] = useState<VehicleType>('car_sedan');

  // Real-time Slot Availability Check State
  const [isCheckingAvailability, setIsCheckingAvailability] = useState(false);
  const [isSlotAvailable, setIsSlotAvailable] = useState<boolean | null>(null);
  const [availabilityReasonCode, setAvailabilityReasonCode] =
    useState<AvailabilityRejectionReason | null>(null);
  const [availabilityMessage, setAvailabilityMessage] = useState<string | null>(null);
  const [bookedIntervals, setBookedIntervals] = useState<Array<{ startTime: string; endTime: string; status: string }>>([]);

  // -------------------------------------------------------------
  // 2. Checkout Modal & Customer Memory State
  // -------------------------------------------------------------
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [checkoutStep, setCheckoutStep] = useState<'auth_email' | 'auth_phone' | 'auth_otp' | 'customer_details' | 'select_vehicle' | 'payment' | 'confirmed'>('auth_email');

  // Customer Authentication Memory
  const [sessionRole, setSessionRole] = useState<UserRole | null>(initialSessionRole);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [customerProfile, setCustomerProfile] = useState<Profile | null>(null);
  const [savedVehicles, setSavedVehicles] = useState<CustomerVehicle[]>([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');
  const [isAddingNewVehicle, setIsAddingNewVehicle] = useState(false);

  const isNonCustomerSignedIn = Boolean(sessionRole && sessionRole !== 'customer');
  const [roleMismatchWarning, setRoleMismatchWarning] = useState<{
    title: string;
    message: string;
    expectedPortalPath: string;
    expectedPortalLabel: string;
  } | null>(null);

  // Form Inputs for Customer
  const [mobileNumber, setMobileNumber] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [fullNameInput, setFullNameInput] = useState('');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [newVehiclePlate, setNewVehiclePlate] = useState('');

  // OTP Controls
  const [otpCooldown, setOtpCooldown] = useState(0);
  const [devOtpHint, setDevOtpHint] = useState<string | null>(null);

  // Hold & Pricing State
  const [isHoldActive, setIsHoldActive] = useState(false);
  const [bookingId, setBookingId] = useState<string | null>(null);
  const [bookingRef, setBookingRef] = useState<string | null>(null);
  const [pricingSnapshot, setPricingSnapshot] = useState<{
    totalHours: number;
    baseAmount: number;
    platformFee: number;
    taxAmount: number;
    totalAmount: number;
    customerConvenienceFee?: number;
    providerPayoutAmount?: number;
  } | null>(null);
  const [holdSecondsRemaining, setHoldSecondsRemaining] = useState(600); // 10 minutes

  // UI Loaders & Errors
  const [loading, setLoading] = useState(false);
  const [paymentProcessing, setPaymentProcessing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Celebration Modal State
  const [confirmedBookingRecord, setConfirmedBookingRecord] = useState<Booking | null>(null);
  const [showBookingCelebration, setShowBookingCelebration] = useState(false);

  // Active Cancellation Policy & Pre-Payment Acceptance State
  const [activePolicy, setActivePolicy] = useState<CancellationPolicy | null>(null);
  const [policyAccepted, setPolicyAccepted] = useState(false);

  useEffect(() => {
    getActiveCancellationPolicyAction()
      .then((res) => {
        if (res?.policy) setActivePolicy(res.policy);
      })
      .catch(() => {});
  }, []);

  // Photo Gallery & Directions
  const [selectedPhotoIdx, setSelectedPhotoIdx] = useState(0);

  const googleMapsDirectionUrl = useMemo(() => {
    return generateGoogleMapsDirectionUrl({
      address: space.property?.address_line1,
      landmark: space.landmark || space.property?.landmark,
      area: space.property?.area,
      city: space.property?.city,
      postal_code: space.property?.postal_code,
      latitude: space.property?.latitude,
      longitude: space.property?.longitude,
      customUrl: space.google_maps_link || space.property?.google_maps_link,
    });
  }, [space]);

  // -------------------------------------------------------------
  // 3. Live Price Calculation (Public Preview)
  // -------------------------------------------------------------
  const livePricing = useMemo(() => {
    try {
      const startMs = new Date(localDateTimeToUtcIso(startDate, startTime, listingTimezone)).getTime();
      const endMs = new Date(localDateTimeToUtcIso(endDate, endTime, listingTimezone)).getTime();
      if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
        return null;
      }
      const totalHours = Math.max(1, Math.ceil((endMs - startMs) / (1000 * 60 * 60)));

      let baseAmount = 0;
      if (totalHours >= 24 && space.daily_rate) {
        const days = Math.floor(totalHours / 24);
        const rem = totalHours % 24;
        baseAmount = days * space.daily_rate + rem * space.hourly_rate;
      } else {
        baseAmount = totalHours * space.hourly_rate;
      }

      const platformFee = 0;
      const taxAmount = 0;
      const totalAmount = Math.round(baseAmount * 100) / 100;

      return { totalHours, baseAmount, platformFee, taxAmount, totalAmount };
    } catch {
      return null;
    }
  }, [startDate, startTime, endDate, endTime, space.hourly_rate, space.daily_rate]);

  // -------------------------------------------------------------
  // 4. Initial Check: Detect Authenticated Returning Customer
  // -------------------------------------------------------------
  const refreshCustomerMemory = useCallback(async () => {
    try {
      const mem = await getCustomerMemoryAction();
      if (mem.isAuthenticated && mem.profile) {
        setSessionRole(mem.profile.role);
        if (mem.profile.role !== 'customer') {
          clearPendingBookingIntents();
          setIsAuthenticated(false);
          setCustomerProfile(null);
          setSavedVehicles([]);
          setIsCheckoutOpen(false);
          return;
        }
        setIsAuthenticated(true);
        setCustomerProfile(mem.profile);
        setSavedVehicles(mem.vehicles);
        if (mem.vehicles.length > 0) {
          const def = mem.vehicles.find((v) => v.is_default) || mem.vehicles[0];
          setSelectedVehicleId(def.id);
          setIsAddingNewVehicle(false);
        } else {
          setIsAddingNewVehicle(true);
        }
      } else {
        setSessionRole(null);
        setIsAuthenticated(false);
        setCustomerProfile(null);
      }
    } catch {
      // Ignored
    }
  }, []);

  useEffect(() => {
    refreshCustomerMemory();
  }, [refreshCustomerMemory]);

  // Auto-restore pending Space booking intent when returning authenticated from /login or /register
  useEffect(() => {
    if (!isAuthenticated || !customerProfile || customerProfile.role !== 'customer') return;
    const pending = consumePendingSpaceBookingIntent(space.id);
    if (!pending) return;

    if (pending.startDate) setStartDate(pending.startDate);
    if (pending.startTime) setStartTime(pending.startTime);
    if (pending.endDate) setEndDate(pending.endDate);
    if (pending.endTime) setEndTime(pending.endTime);
    if (pending.vehicleType) setVehicleType(pending.vehicleType);

    if (pending.autoOpenCheckout) {
      setCheckoutStep(
        !customerProfile.full_name || customerProfile.full_name === 'Valued Guest'
          ? 'customer_details'
          : 'select_vehicle'
      );
      setIsCheckoutOpen(true);
    }
  }, [isAuthenticated, customerProfile, space.id]);

  // Direct Host Messaging Eligibility (Login + Booked Space required)
  const [messageEligibility, setMessageEligibility] = useState<{
    checked: boolean;
    isAuthenticated: boolean;
    canMessage: boolean;
    reason: 'LOGIN_REQUIRED' | 'BOOKING_REQUIRED' | 'ELIGIBLE';
    latestBookingId: string | null;
  }>({
    checked: false,
    isAuthenticated: false,
    canMessage: false,
    reason: 'LOGIN_REQUIRED',
    latestBookingId: null,
  });
  const [isMessageModalOpen, setIsMessageModalOpen] = useState(false);

  const refreshMessagingEligibility = useCallback(async () => {
    try {
      const res = await fetch(`/api/messages/eligibility?spaceId=${encodeURIComponent(space.id)}`, {
        cache: 'no-store',
      });
      if (!res.ok) return;
      const data = await res.json();
      if (data.success) {
        setMessageEligibility({
          checked: true,
          isAuthenticated: Boolean(data.isAuthenticated),
          canMessage: Boolean(data.canMessage),
          reason: data.reason || 'LOGIN_REQUIRED',
          latestBookingId: data.latestBookingId || null,
        });
      }
    } catch {
      // Non-blocking
    }
  }, [space.id]);

  useEffect(() => {
    void refreshMessagingEligibility();
  }, [refreshMessagingEligibility, isAuthenticated, showBookingCelebration, realtimeAvailabilityTick]);

  // -------------------------------------------------------------
  // 5. Timers (Hold Countdown & OTP Resend Cooldown)
  // -------------------------------------------------------------
  useEffect(() => {
    if (!isHoldActive) return;
    const interval = setInterval(() => {
      setHoldSecondsRemaining((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          setIsHoldActive(false);
          setErrorMessage('Your 10-minute temporary reservation hold has expired. Please select a time slot again.');
          if (bookingId) {
            void releaseBookingHoldOnFailureAction({
              bookingId,
              reason: '10-minute hold expired before payment completion',
            });
          }
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [isHoldActive, bookingId]);

  useEffect(() => {
    if (otpCooldown <= 0) return;
    const interval = setInterval(() => {
      setOtpCooldown((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(interval);
  }, [otpCooldown]);

  // -------------------------------------------------------------
  // Real-Time Dynamic Slot Availability & Overlap Check
  // -------------------------------------------------------------
  useEffect(() => {
    return subscribePortalRealtimeEvents(
      (evt) => {
        if (!evt.spaceId || evt.spaceId === space.id) {
          setRealtimeAvailabilityTick((t) => t + 1);
        }
      },
      ['space', 'booking', 'cancellation']
    );
  }, [space.id]);

  const clientScheduleCheck = useMemo<{
    available: boolean;
    reasonCode?: AvailabilityRejectionReason;
    message?: string;
  }>(() => {
    const weekdayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    if (space.status !== 'approved' || !space.is_active) {
      return {
        available: false,
        reasonCode: 'LISTING_UNPUBLISHED',
        message: 'This parking space is currently unavailable.',
      };
    }
    if (space.admin_availability_override === 'force_closed') {
      return {
        available: false,
        reasonCode: 'ADMIN_FORCE_CLOSED',
        message: 'This listing is temporarily closed by platform operations.',
      };
    }
    if (space.availability_status === 'closed') {
      return {
        available: false,
        reasonCode: 'CLOSED_BY_OWNER',
        message: 'The host has temporarily closed this parking space for new bookings.',
      };
    }

    const scheduleMode = space.availability_schedule_mode || 'every_day';
    if (scheduleMode === 'custom_weekly') {
      const checkDateClosed = (dStr: string): { closed: boolean; dayName?: string } => {
        if (!dStr) return { closed: false };
        const probeMs = new Date(localDateTimeToUtcIso(dStr, '12:00', listingTimezone)).getTime();
        if (isNaN(probeMs)) return { closed: false };
        const parts = getLocalPartsInTimezone(probeMs, listingTimezone);
        const dayRules = weeklyRules.filter(
          (r) => r.day_of_week === parts.dayOfWeek && r.is_enabled !== false
        );
        return {
          closed: dayRules.length === 0,
          dayName: weekdayNames[parts.dayOfWeek] || 'this day',
        };
      };

      const startDayStatus = checkDateClosed(startDate);
      if (startDayStatus.closed) {
        return {
          available: false,
          reasonCode: 'OUTSIDE_WEEKLY_SCHEDULE',
          message: `This parking space is closed on ${startDayStatus.dayName} (${startDate}) per the host's operating schedule.`,
        };
      }
      if (endDate && endDate !== startDate) {
        const endDayStatus = checkDateClosed(endDate);
        if (endDayStatus.closed) {
          return {
            available: false,
            reasonCode: 'OUTSIDE_WEEKLY_SCHEDULE',
            message: `This parking space is closed on ${endDayStatus.dayName} (${endDate}) per the host's operating schedule.`,
          };
        }
      }
    }

    const startIso = localDateTimeToUtcIso(startDate, startTime, listingTimezone);
    const endIso = localDateTimeToUtcIso(endDate, endTime, listingTimezone);
    const startMs = new Date(startIso).getTime();
    const endMs = new Date(endIso).getTime();

    if (isNaN(startMs) || isNaN(endMs) || endMs <= startMs) {
      return {
        available: false,
        reasonCode: 'INVALID_TIME_RANGE',
        message: 'Departure date and time must be strictly after arrival date and time.',
      };
    }

    const evalRes = evaluateSpaceAvailability({
      space,
      startTime: startIso,
      endTime: endIso,
      vehicleType,
      rules: weeklyRules,
    });

    if (!evalRes.available) {
      return {
        available: false,
        reasonCode: evalRes.reasonCode,
        message: evalRes.customerMessage,
      };
    }

    return { available: true };
  }, [space, weeklyRules, startDate, startTime, endDate, endTime, vehicleType, listingTimezone]);

  useEffect(() => {
    let cancelled = false;

    async function checkSlot() {
      if (!clientScheduleCheck.available) {
        setIsSlotAvailable(false);
        setAvailabilityReasonCode(clientScheduleCheck.reasonCode || null);
        setAvailabilityMessage(clientScheduleCheck.message || null);
        setBookedIntervals([]);
        setIsCheckingAvailability(false);
        return;
      }

      const startIso = localDateTimeToUtcIso(startDate, startTime, listingTimezone);
      const endIso = localDateTimeToUtcIso(endDate, endTime, listingTimezone);

      setBookedIntervals([]);
      setIsCheckingAvailability(true);
      try {
        let result: {
          available: boolean;
          reasonCode?: AvailabilityRejectionReason;
          intervals?: Array<{ startTime: string; endTime: string; status: string }>;
          error?: string;
        } | null = null;

        try {
          const actionRes = await checkSpaceAvailabilityAction({
            spaceId: space.id,
            startTime: startIso,
            endTime: endIso,
            vehicleType,
          });
          if (actionRes && typeof actionRes.available === 'boolean') {
            result = {
              available: actionRes.available,
              reasonCode: actionRes.reasonCode as AvailabilityRejectionReason | undefined,
              intervals: actionRes.intervals,
              error: actionRes.error,
            };
          }
        } catch {
          // Fall back cleanly to HTTP route if server action transport fails
        }

        if (!result) {
          const qs = new URLSearchParams({
            spaceId: space.id,
            startTime: startIso,
            endTime: endIso,
            vehicleType,
          });
          const res = await fetch(`/api/availability/check?${qs.toString()}`, { cache: 'no-store' });
          if (res.ok) {
            const json = await res.json();
            if (typeof json?.available === 'boolean') {
              result = {
                available: json.available,
                reasonCode: json.reasonCode,
                intervals: json.busyIntervals,
                error: json.message || json.error,
              };
            }
          }
        }

        if (!cancelled) {
          if (result) {
            setIsSlotAvailable(result.available);
            setAvailabilityReasonCode(result.reasonCode || null);
            setAvailabilityMessage(result.error || null);
            if (result.intervals) {
              setBookedIntervals(result.intervals);
            }
          } else {
            setIsSlotAvailable(null);
            setAvailabilityReasonCode(null);
            setAvailabilityMessage('Unable to verify real-time slot availability. Please refresh and try again.');
          }
        }
      } catch {
        if (!cancelled) {
          setIsSlotAvailable(null);
          setAvailabilityReasonCode(null);
          setAvailabilityMessage('Unable to verify real-time slot availability. Please try again.');
        }
      } finally {
        if (!cancelled) {
          setIsCheckingAvailability(false);
        }
      }
    }

    checkSlot();

    return () => {
      cancelled = true;
    };
  }, [
    space.id,
    startDate,
    startTime,
    endDate,
    endTime,
    vehicleType,
    listingTimezone,
    realtimeAvailabilityTick,
    clientScheduleCheck,
  ]);

  const isEffectivelyAvailable =
    clientScheduleCheck.available && isSlotAvailable === true && !isCheckingAvailability;
  const isExplicitlyUnavailable =
    !clientScheduleCheck.available || isSlotAvailable === false;
  const effectiveReasonCode =
    (!clientScheduleCheck.available ? clientScheduleCheck.reasonCode : null) ||
    availabilityReasonCode;
  const effectiveUnavailableMessage =
    (!clientScheduleCheck.available ? clientScheduleCheck.message : null) ||
    availabilityMessage ||
    'This parking spot is unavailable for your selected date or time. Please choose another window.';

  // -------------------------------------------------------------
  // 6. Step 2 -> Step 3 Action: Customer Clicks "Book Now"
  // -------------------------------------------------------------
  async function handleBookNowClick() {
    setErrorMessage(null);
    setRoleMismatchWarning(null);

    if (isNonCustomerSignedIn) {
      clearPendingBookingIntents();
      setErrorMessage(
        sessionRole === 'provider'
          ? 'You are signed in as a Parking Owner (Host). Parking Owners cannot book parking or open the Driver booking panel. Please open your Host Portal or sign in with a Driver account.'
          : 'Staff / Admin accounts cannot book parking from the Driver booking panel. Please sign in with a Driver / Customer account.'
      );
      return;
    }

    if (!clientScheduleCheck.available) {
      setErrorMessage(
        clientScheduleCheck.message || 'This parking space is unavailable for the selected date and time.'
      );
      return;
    }

    const startIso = localDateTimeToUtcIso(startDate, startTime, listingTimezone);
    const endIso = localDateTimeToUtcIso(endDate, endTime, listingTimezone);

    if (new Date(endIso).getTime() <= new Date(startIso).getTime()) {
      setErrorMessage('Departure time must be strictly after arrival time.');
      return;
    }

    if (isSlotAvailable === false) {
      setErrorMessage(effectiveUnavailableMessage);
      return;
    }

    // Authoritative server check + customer session lookup with abort timeout so slow networks never hang
    setIsCheckingAvailability(true);
    try {
      const qs = new URLSearchParams({
        spaceId: space.id,
        startTime: startIso,
        endTime: endIso,
        vehicleType,
      });
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(`/api/availability/check?${qs.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        if (res.ok) {
          const latest = await res.json();
          if (!latest?.available) {
            setIsSlotAvailable(false);
            setAvailabilityReasonCode(latest?.reasonCode || null);
            setAvailabilityMessage(latest?.message || effectiveUnavailableMessage);
            setErrorMessage(latest?.message || effectiveUnavailableMessage);
            return;
          }
          setIsSlotAvailable(true);
        } else if (isSlotAvailable !== true) {
          setErrorMessage('Unable to confirm slot availability right now. Please try again.');
          return;
        }
      } catch {
        if (isSlotAvailable !== true) {
          setErrorMessage('Unable to confirm slot availability right now. Please try again.');
          return;
        }
      } finally {
        clearTimeout(timeoutId);
      }

      // Check if customer already has a valid persistent session
      const mem = await getCustomerMemoryAction();
      if (mem.isAuthenticated && mem.profile) {
        setSessionRole(mem.profile.role);
        if (mem.profile.role !== 'customer') {
          clearPendingBookingIntents();
          setIsAuthenticated(false);
          setCustomerProfile(null);
          setIsCheckoutOpen(false);
          setErrorMessage(
            mem.profile.role === 'provider'
              ? 'You are signed in as a Parking Owner (Host). Parking Owners cannot book parking or open the Driver booking panel.'
              : 'Staff / Admin accounts cannot book parking from the Driver booking panel.'
          );
          return;
        }
        setIsAuthenticated(true);
        setCustomerProfile(mem.profile);
        setSavedVehicles(mem.vehicles);

        if (mem.vehicles.length > 0) {
          const def = mem.vehicles.find((v) => v.is_default) || mem.vehicles[0];
          setSelectedVehicleId(def.id);
          setIsAddingNewVehicle(false);
        } else {
          setIsAddingNewVehicle(true);
        }

        setCheckoutStep('select_vehicle');
      } else {
        // Unauthenticated customer: default to free Email sign-in/signup (Mobile OTP remains optional)
        setCheckoutStep('auth_email');
      }

      setIsCheckoutOpen(true);
    } catch (err: any) {
      if (recoverFromStaleServerAction(err)) return;
      setCheckoutStep(isAuthenticated ? 'select_vehicle' : 'auth_email');
      setIsCheckoutOpen(true);
    } finally {
      setIsCheckingAvailability(false);
    }
  }

  async function handleEmailLoginInCheckout(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setRoleMismatchWarning(null);
    if (!emailInput.trim() || !passwordInput) {
      setErrorMessage('Please enter your email address and password.');
      return;
    }

    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('email', emailInput.trim());
      fd.append('password', passwordInput);
      fd.append('portalContext', 'customer_booking');
      const res = await loginAction(fd);

      if (res?.error || !res?.success || res?.role !== 'customer') {
        setLoading(false);
        const resAny = res as any;
        if (resAny?.code?.startsWith('ROLE_MISMATCH') || (res?.role && res.role !== 'customer')) {
          clearPendingBookingIntents();
          setPasswordInput('');
          setRoleMismatchWarning({
            title: resAny?.title || 'Parking Owner / Staff Account Cannot Book',
            message:
              res?.error ||
              'Only Driver / Customer accounts can open the Driver booking panel. Please sign in with a Driver account.',
            expectedPortalPath: resAny?.expectedPortalPath || getPortalHomePath(res?.role),
            expectedPortalLabel:
              resAny?.expectedPortalLabel || (res?.role === 'provider' ? 'Host Portal' : 'Admin Console'),
          });
          return;
        }
        setErrorMessage(res?.error || 'Invalid email or password.');
        return;
      }

      await refreshCustomerMemory();
      setLoading(false);
      setCheckoutStep('select_vehicle');
    } catch (err: any) {
      if (recoverFromStaleServerAction(err)) return;
      setLoading(false);
      setErrorMessage(err?.message || 'Unable to sign in right now. Please try again.');
    }
  }

  // -------------------------------------------------------------
  // 7. OTP Flow: Send Verification Code
  // -------------------------------------------------------------
  async function handleSendOtp(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setLoading(true);

    const clean = mobileNumber.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(clean)) {
      setErrorMessage('Please enter a valid 10-digit Indian mobile number.');
      setLoading(false);
      return;
    }

    try {
      const res = await sendOtpAction(clean);
      setLoading(false);

      if (res.error) {
        setErrorMessage(res.error);
        if (res.cooldownSeconds) setOtpCooldown(res.cooldownSeconds);
      } else {
        setOtpCooldown(res.cooldownSeconds || 60);
        if (res.devCode) {
          setDevOtpHint(res.devCode);
        }
        setCheckoutStep('auth_otp');
      }
    } catch (err: any) {
      if (recoverFromStaleServerAction(err)) return;
      setLoading(false);
      setErrorMessage(err?.message || 'Unable to send verification code. Please try again.');
    }
  }

  // -------------------------------------------------------------
  // 8. OTP Flow: Verify Code & Authenticate Session
  // -------------------------------------------------------------
  async function handleVerifyOtp(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);
    setRoleMismatchWarning(null);
    setLoading(true);

    const clean = mobileNumber.replace(/\D/g, '').slice(-10);
    try {
      const res = await verifyOtpAction({
        phone: clean,
        otp: otpCode.trim(),
        customerDetails: fullNameInput.trim()
          ? { fullName: fullNameInput.trim(), email: emailInput.trim() || undefined }
          : undefined,
        portalContext: 'customer_booking',
      });

      if (res.error) {
        setLoading(false);
        const resAny = res as any;
        if (resAny?.code?.startsWith('ROLE_MISMATCH')) {
          clearPendingBookingIntents();
          setOtpCode('');
          setRoleMismatchWarning({
            title: resAny.title || 'Parking Owner / Staff Account Cannot Book',
            message: res.error,
            expectedPortalPath: resAny.expectedPortalPath || '/host',
            expectedPortalLabel: resAny.expectedPortalLabel || 'Host Portal',
          });
        } else {
          setErrorMessage(res.error);
        }
      } else if (res.success && res.profile) {
        if (res.profile.role !== 'customer') {
          clearPendingBookingIntents();
          setLoading(false);
          setRoleMismatchWarning({
            title: 'Parking Owner / Staff Account Cannot Book',
            message:
              'Only Driver / Customer accounts can open the Driver booking panel. Please sign in with a Driver account.',
            expectedPortalPath: getPortalHomePath(res.profile.role),
            expectedPortalLabel: res.profile.role === 'provider' ? 'Host Portal' : 'Admin Console',
          });
          return;
        }
        setSessionRole('customer');
        setIsAuthenticated(true);
        setCustomerProfile(res.profile);

        // Refresh smart memory vehicles cleanly before advancing
        await refreshCustomerMemory();
        setLoading(false);

        if (res.isNewCustomer || !res.profile.full_name || res.profile.full_name === 'Valued Guest') {
          // Collect basic customer details (Name, optional Email, Vehicle Plate)
          setCheckoutStep('customer_details');
        } else {
          // Returning customer: proceed directly to vehicle confirmation
          setCheckoutStep('select_vehicle');
        }
      } else {
        setLoading(false);
        setErrorMessage('Verification could not be completed. Please try again.');
      }
    } catch (err: any) {
      if (recoverFromStaleServerAction(err)) return;
      setLoading(false);
      setErrorMessage(err?.message || 'Verification failed unexpectedly. Please try again.');
    }
  }

  // -------------------------------------------------------------
  // 9. Smart Memory: Confirm Customer Details & Vehicle
  // -------------------------------------------------------------
  async function handleConfirmCustomerDetails(e: React.FormEvent) {
    e.preventDefault();
    setErrorMessage(null);

    if (!fullNameInput.trim()) {
      setErrorMessage('Please enter your full name.');
      return;
    }

    if (!newVehiclePlate.trim()) {
      setErrorMessage('Please enter your vehicle license plate (e.g. GJ 01 AB 1234).');
      return;
    }

    if (passwordInput && passwordInput.length < 6) {
      setErrorMessage('Password must be at least 6 characters long.');
      return;
    }

    setLoading(true);

    // Save profile, credentials, and vehicle atomically
    const onboardingRes = await completeCustomerOnboardingAction({
      fullName: fullNameInput.trim(),
      email: emailInput.trim() || undefined,
      password: passwordInput ? passwordInput : undefined,
      vehiclePlate: newVehiclePlate.trim().toUpperCase(),
      vehicleType,
    });

    setLoading(false);

    if (onboardingRes.error) {
      setErrorMessage(onboardingRes.error);
      return;
    }

    if (onboardingRes.vehicle) {
      setSelectedVehicleId(onboardingRes.vehicle.id);
      await refreshCustomerMemory();
      // Lock temporary reservation hold
      await executeBookingHold(onboardingRes.vehicle.id);
    }
  }

  // -------------------------------------------------------------
  // 10. Concurrency Hold: Lock 10-Minute Hold
  // -------------------------------------------------------------
  async function executeBookingHold(vehicleIdToUse?: string) {
    if (isNonCustomerSignedIn || (customerProfile && customerProfile.role !== 'customer')) {
      setErrorMessage('Only Driver / Customer accounts can book parking spaces.');
      return;
    }
    setErrorMessage(null);
    setLoading(true);

    const startIso = localDateTimeToUtcIso(startDate, startTime, listingTimezone);
    const endIso = localDateTimeToUtcIso(endDate, endTime, listingTimezone);

    const vId = vehicleIdToUse || selectedVehicleId;
    let params: {
      spaceId: string;
      vehicleId?: string;
      vehiclePlate?: string;
      vehicleType?: VehicleType;
      startTime: string;
      endTime: string;
    };

    if (isAddingNewVehicle && newVehiclePlate.trim()) {
      params = {
        spaceId: space.id,
        vehiclePlate: newVehiclePlate.trim().toUpperCase(),
        vehicleType,
        startTime: startIso,
        endTime: endIso,
      };
    } else {
      params = {
        spaceId: space.id,
        vehicleId: vId,
        startTime: startIso,
        endTime: endIso,
      };
    }

    const result = await initiateBookingHoldAction(params);
    setLoading(false);

    if (result.error) {
      setErrorMessage(result.error);
    } else if (result.success && result.bookingId && result.pricing) {
      setBookingId(result.bookingId);
      setBookingRef(result.bookingRef || 'PKB-NEW');
      setPricingSnapshot(result.pricing);
      setIsHoldActive(true);
      setHoldSecondsRemaining(600); // 10 minutes
      setPolicyAccepted(false);
      setCheckoutStep('payment');
    }
  }

  function loadRazorpayCheckoutScript(): Promise<boolean> {
    if (typeof window === 'undefined') return Promise.resolve(false);
    if ((window as any).Razorpay) return Promise.resolve(true);
    return new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = 'https://checkout.razorpay.com/v1/checkout.js';
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.body.appendChild(script);
    });
  }

  // -------------------------------------------------------------
  // 11. Payment: Policy Acceptance + Authoritative Razorpay Payment
  // -------------------------------------------------------------
  async function handleConfirmPayment() {
    if (!bookingId) return;
    if (!policyAccepted) {
      setErrorMessage('Please confirm all booking details and accept the cancellation policy before payment.');
      return;
    }

    setPaymentProcessing(true);
    setErrorMessage(null);

    const activeVehicle = savedVehicles.find(v => v.id === selectedVehicleId);
    const vehicleNumber =
      activeVehicle?.registration_number ||
      (activeVehicle as any)?.license_plate ||
      newVehiclePlate ||
      'Registered Vehicle';

    // 1. Record server-side policy acceptance evidence before initiating payment
    const accRes = await acceptCancellationPolicyAction({
      bookingId,
      policyId: activePolicy?.id || '00000000-0000-4000-a000-000000000100',
      policyVersion: activePolicy?.policy_version || 'v1.0.0',
      accepted: true,
      checkoutSessionRef: bookingRef || bookingId,
      bookingSnapshot: {
        location: `${space.title}, ${space.property?.area || ''}, ${space.property?.city || ''}`,
        startDate,
        startTime,
        endDate,
        endTime,
        totalHours: pricingSnapshot?.totalHours,
        vehicleNumber,
        totalAmount: pricingSnapshot?.totalAmount,
      },
    });

    if (accRes.error) {
      setPaymentProcessing(false);
      setErrorMessage(accRes.error);
      return;
    }

    // 2. Initiate authoritative Razorpay order on server (checks policy acceptance server-side)
    const orderRes = await initiateBookingPaymentOrderAction({ bookingId });
    if (!orderRes.success || !orderRes.razorpayConfigured || !orderRes.orderId || !orderRes.keyId) {
      setPaymentProcessing(false);
      setErrorMessage(
        orderRes.error ||
          'Razorpay payment gateway is not configured. Payment cannot be completed without verified gateway credentials.'
      );
      return;
    }

    // 3. Open Razorpay Checkout Modal and verify signature on server
    const loaded = await loadRazorpayCheckoutScript();
    if (!loaded || !(window as any).Razorpay) {
      setPaymentProcessing(false);
      setErrorMessage('Failed to load Razorpay Checkout SDK. Please check your network connection.');
      return;
    }

    const rzp = new (window as any).Razorpay({
      key: orderRes.keyId,
      amount: orderRes.amountPaise,
      currency: orderRes.currency || 'INR',
      name: 'ParkBnB Parking',
      description: `${space.title} (${bookingRef || bookingId})`,
      order_id: orderRes.orderId,
      prefill: {
        name: customerProfile?.full_name || '',
        email: customerProfile?.email || '',
        contact: customerProfile?.phone || '',
      },
      handler: async (response: {
        razorpay_payment_id: string;
        razorpay_order_id: string;
        razorpay_signature: string;
      }) => {
        const result = await confirmBookingPaymentAction({
          bookingId,
          paymentId: response.razorpay_payment_id,
          orderId: response.razorpay_order_id,
          signature: response.razorpay_signature,
        });
        setPaymentProcessing(false);
        if (result.error) {
          setErrorMessage(result.error);
        } else {
          setIsHoldActive(false);
          setCheckoutStep('confirmed');
          const bRecord = (result as any).booking;
          if (bRecord) {
            setConfirmedBookingRecord({
              ...bRecord,
              vehicle_number: bRecord.vehicle_number || vehicleNumber,
            });
            setShowBookingCelebration(true);
          }
        }
      },
      modal: {
        ondismiss: () => {
          setPaymentProcessing(false);
          setErrorMessage('Payment was cancelled before completion. Your booking has NOT been confirmed.');
        },
      },
    });
    rzp.on('payment.failed', async (failureResp: { error?: { description?: string; reason?: string } }) => {
      const reason =
        failureResp?.error?.description ||
        failureResp?.error?.reason ||
        'Payment failed on Razorpay gateway';
      try {
        await releaseBookingHoldOnFailureAction({
          bookingId,
          reason,
        });
      } catch {
        // Non-blocking cleanup
      }
      setPaymentProcessing(false);
      setIsHoldActive(false);
      setErrorMessage(`Payment failed: ${reason}. Your booking was NOT confirmed and the slot hold has been released.`);
      setRealtimeAvailabilityTick((t) => t + 1);
    });
    rzp.open();
  }

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 pb-32 md:pb-8">
      {/* Back button */}
      <div>
        <Link href="/search" className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary hover:underline transition-colors">
          <ArrowLeft className="w-4 h-4" /> Back to Search Results
        </Link>
      </div>

      {/* Main Content Flow: Photos, Title, Location Box, Immediate Time & Booking Box, then Details */}
      <div className="space-y-6">
        {/* Main Photo Gallery */}
          <div className="space-y-2">
            <div className="rounded-card overflow-hidden h-72 sm:h-96 bg-surface-muted relative border border-border shadow-card">
              {space.photos && space.photos.length > 0 && space.photos[selectedPhotoIdx] ? (
                <Image
                  src={space.photos[selectedPhotoIdx].storage_path}
                  alt={space.title}
                  fill
                  priority
                  sizes="(max-width: 1024px) 100vw, 66vw"
                  unoptimized={
                    space.photos[selectedPhotoIdx].storage_path.startsWith('data:') ||
                    space.photos[selectedPhotoIdx].storage_path.startsWith('blob:')
                  }
                  className="object-cover transition-all duration-300"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-muted-foreground">
                  <Car className="w-16 h-16 stroke-1" />
                </div>
              )}
              <div className="absolute top-4 left-4 bg-white/95 backdrop-blur px-3 py-1.5 rounded-control text-sm font-extrabold text-foreground shadow-sm">
                ₹{space.hourly_rate} / hour
              </div>
              {space.has_ev_charging && (
                <div className="absolute top-4 right-4 bg-emerald-600 text-white px-3 py-1 rounded-control text-xs font-semibold flex items-center gap-1 shadow-sm">
                  <Zap className="w-3.5 h-3.5" /> EV Charging Ready
                </div>
              )}
              {space.photos && space.photos.length > 1 && (
                <div className="absolute bottom-3 right-3 bg-black/75 text-white text-[10px] font-bold px-2.5 py-1 rounded-full backdrop-blur-sm">
                  Photo {selectedPhotoIdx + 1} of {space.photos.length}
                </div>
              )}
            </div>

            {/* Thumbnail Strip (if multiple photos) */}
            {space.photos && space.photos.length > 1 && (
              <div className="flex items-center gap-2 overflow-x-auto py-1">
                {space.photos.map((p, idx) => (
                  <button
                    key={p.id || idx}
                    type="button"
                    onClick={() => setSelectedPhotoIdx(idx)}
                    className={`relative w-20 h-14 rounded-control overflow-hidden border-2 transition-all shrink-0 ${
                      selectedPhotoIdx === idx
                        ? 'border-primary ring-2 ring-primary/30 scale-105 shadow-sm'
                        : 'border-border opacity-70 hover:opacity-100'
                    }`}
                  >
                    <Image
                      src={p.storage_path}
                      alt={`${space.title} photo ${idx + 1}`}
                      fill
                      sizes="80px"
                      loading="lazy"
                      unoptimized={p.storage_path.startsWith('data:') || p.storage_path.startsWith('blob:')}
                      className="object-cover"
                    />
                    {p.is_primary && (
                      <span className="absolute bottom-0 inset-x-0 bg-primary/90 text-white text-[8px] font-bold text-center">
                        Cover
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Title & Location Header */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-primary">
              <div className="flex items-center gap-1">
                <MapPin className="w-4 h-4" />
                <span>{space.property?.area}, {space.property?.city || 'India'}</span>
                <span className="text-muted-foreground">• {space.property?.postal_code}</span>
              </div>
              <span className="text-muted-foreground">•</span>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-surface-muted border border-border text-foreground font-bold">
                ID: {space.space_public_id || space.id}
              </span>
              <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-purple-50 text-purple-800 border border-purple-200 font-bold">
                Host ID: {space.owner_public_id || 'PBN-O-VERIFIED'}
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-foreground tracking-tight">{space.title}</h1>
            <p className="text-sm text-muted-foreground leading-relaxed">{space.description}</p>
          </div>

          {/* Verified Location, Landmark & 1-Tap Google Maps Navigation Card */}
          <div className="bg-surface rounded-card p-5 border border-border shadow-xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="text-[10px] uppercase font-bold tracking-wider text-muted-foreground flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-primary" /> Verified Physical Address
                </div>
                <div className="text-sm font-bold text-foreground mt-0.5">
                  {space.property?.address_line1 || 'Designated Premises'}, {space.property?.area},{' '}
                  {space.property?.city || 'India'} - {space.property?.postal_code}
                </div>
              </div>

              <a
                href={googleMapsDirectionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded-control shadow transition-colors shrink-0"
              >
                <Navigation className="w-4 h-4 fill-white" />
                <span>Open in Google Maps</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {(space.landmark || space.property?.landmark) && (
              <div className="p-3 bg-amber-500/10 border border-amber-500/20 rounded-control flex items-center gap-2 text-xs">
                <Sparkles className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  <strong>Nearby Landmark:</strong> {space.landmark || space.property?.landmark}
                </span>
              </div>
            )}
          </div>

          {/* Arrival & Departure Time Selection & Booking Card (Placed directly after Location Box) */}
          <div
            id="booking-time-section"
            className="bg-surface rounded-card border-2 border-primary/25 p-5 sm:p-6 shadow-card space-y-5 scroll-mt-24"
          >
            <div className="border-b border-border pb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[10px] uppercase font-bold tracking-wider text-primary flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5" />
                  <span>Select Arrival &amp; Departure Time</span>
                </div>
                <div className="flex items-baseline gap-1.5 mt-0.5">
                  <span className="text-2xl font-black text-foreground">₹{space.hourly_rate}</span>
                  <span className="text-xs text-muted-foreground">/ hour</span>
                </div>
              </div>
              <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                Instant Confirmation
              </span>
            </div>

            {errorMessage && (
              <div className="p-3 bg-red-50 border border-red-200 text-danger rounded-control text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-start">
              {/* Left: Arrival, Departure, Vehicle & Availability */}
              <div className="md:col-span-7 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {/* Arrival */}
                  <div className="p-3 rounded-control bg-surface-muted/60 border border-border space-y-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-primary flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Arrival
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold text-foreground mb-1">Arrival Date</label>
                        <input
                          type="date"
                          value={startDate}
                          onChange={(e) => {
                            const nextStart = e.target.value;
                            setStartDate(nextStart);
                            if (nextStart && (!endDate || nextStart > endDate)) {
                              setEndDate(nextStart);
                            }
                          }}
                          required
                          min={todayStr}
                          className="w-full px-2.5 py-2 text-xs bg-surface border border-border rounded-control focus:outline-none focus:border-primary text-foreground min-h-[40px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-foreground mb-1">Arrival Time</label>
                        <input
                          type="time"
                          value={startTime}
                          onChange={(e) => setStartTime(e.target.value)}
                          required
                          className="w-full px-2.5 py-2 text-xs bg-surface border border-border rounded-control focus:outline-none focus:border-primary text-foreground min-h-[40px]"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Departure */}
                  <div className="p-3 rounded-control bg-surface-muted/60 border border-border space-y-2">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-primary flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Departure
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold text-foreground mb-1">Departure Date</label>
                        <input
                          type="date"
                          value={endDate}
                          onChange={(e) => setEndDate(e.target.value)}
                          required
                          min={startDate}
                          className="w-full px-2.5 py-2 text-xs bg-surface border border-border rounded-control focus:outline-none focus:border-primary text-foreground min-h-[40px]"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-foreground mb-1">Departure Time</label>
                        <input
                          type="time"
                          value={endTime}
                          onChange={(e) => setEndTime(e.target.value)}
                          required
                          className="w-full px-2.5 py-2 text-xs bg-surface border border-border rounded-control focus:outline-none focus:border-primary text-foreground min-h-[40px]"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Vehicle Type Selection */}
                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">Vehicle Type</label>
                  <select
                    value={vehicleType}
                    onChange={(e) => setVehicleType(e.target.value as VehicleType)}
                    className="w-full px-3 py-2 text-xs bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground min-h-[40px]"
                  >
                    <option value="car_sedan">Sedan (GJ / Other)</option>
                    <option value="car_suv">SUV / MUV</option>
                    <option value="car_hatchback">Hatchback</option>
                    <option value="two_wheeler">Two-Wheeler / Scooter</option>
                    <option value="ev_four_wheeler">Electric Car (EV)</option>
                  </select>
                </div>

                {/* Real-Time Availability Conflict Warning Banner */}
                {isCheckingAvailability && clientScheduleCheck.available ? (
                  <div className="p-3 bg-surface-muted border border-border rounded-control text-xs flex items-center gap-2 text-muted-foreground animate-pulse">
                    <Loader2 className="w-4 h-4 animate-spin text-primary shrink-0" />
                    <span>Checking slot availability for selected hours...</span>
                  </div>
                ) : isExplicitlyUnavailable ? (
                  <div className="p-3.5 bg-red-50 border border-red-300 text-red-900 rounded-control text-xs space-y-2 animate-in fade-in">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 mt-0.5 text-red-600 shrink-0" />
                      <div>
                        <strong className="block font-bold text-red-800 text-[12px]">
                          {effectiveReasonCode === 'OUTSIDE_WEEKLY_SCHEDULE'
                            ? '⚠️ Closed on Selected Day / Operating Hours'
                            : effectiveReasonCode === 'CLOSED_BY_OWNER' ||
                                effectiveReasonCode === 'ADMIN_FORCE_CLOSED' ||
                                effectiveReasonCode === 'LISTING_UNPUBLISHED'
                              ? '⚠️ Listing Not Accepting Bookings'
                              : effectiveReasonCode === 'INVALID_TIME_RANGE'
                                ? '⚠️ Invalid Arrival / Departure Range'
                                : effectiveReasonCode === 'DURATION_OUT_OF_RANGE'
                                  ? '⚠️ Booking Duration Out of Range'
                                  : effectiveReasonCode === 'VEHICLE_INCOMPATIBLE'
                                    ? '⚠️ Vehicle Type Not Supported'
                                    : effectiveReasonCode === 'LEAD_TIME_NOT_MET'
                                      ? '⚠️ Advance Notice Required'
                                      : effectiveReasonCode === 'ACTIVE_HOLD_CONFLICT'
                                        ? '⏳ Temporarily Held by Another Driver'
                                        : effectiveReasonCode === 'OVERSTAY_OCCUPIED' || effectiveReasonCode === 'UNCONFIRMED_DEPARTURE'
                                          ? '⚠️ Ongoing Occupancy Protection'
                                          : effectiveReasonCode === 'BLOCKED_BY_OWNER'
                                            ? '⚠️ Space Blocked by Host for Selected Time'
                                            : '⚠️ Slot Already Booked for this Time'}
                        </strong>
                        <span className="text-[11px] text-red-700 leading-tight block mt-0.5">
                          {effectiveUnavailableMessage}
                        </span>
                      </div>
                    </div>
                    {bookedIntervals.length > 0 && effectiveReasonCode === 'BOOKED_CONFLICT' && (
                      <div className="pt-2 border-t border-red-200/80 text-[10px] text-red-700">
                        <span className="font-semibold">Occupied windows on {startDate}:</span>
                        <div className="flex flex-wrap gap-1.5 mt-1">
                          {bookedIntervals.map((int, i) => (
                            <span
                              key={i}
                              className="px-2 py-0.5 rounded bg-red-100 text-red-800 font-mono font-medium border border-red-200"
                            >
                              {new Date(int.startTime).toLocaleTimeString('en-IN', {
                                timeZone: listingTimezone,
                                hour: '2-digit',
                                minute: '2-digit',
                                hour12: true,
                              })}{' '}
                              –{' '}
                              {new Date(int.endTime).toLocaleTimeString('en-IN', {
                                timeZone: listingTimezone,
                                hour: '2-digit',
                                minute: '2-digit',
                                hour12: true,
                              })}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ) : isEffectivelyAvailable ? (
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-control text-xs flex items-center gap-2 font-medium">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span>Slot is available for these hours!</span>
                  </div>
                ) : availabilityMessage ? (
                  <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-control text-xs flex items-center gap-2 font-medium">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>{availabilityMessage}</span>
                  </div>
                ) : null}
              </div>

              {/* Right: Live Price Estimation & Book Now Action */}
              <div className="md:col-span-5 space-y-4">
                {livePricing && (
                  <div className="border border-border rounded-control p-3.5 space-y-1.5 text-xs bg-surface-muted">
                    <div className="flex justify-between text-muted-foreground text-[11px]">
                      <span>Parking Rate ({livePricing.totalHours} hr{livePricing.totalHours > 1 ? 's' : ''} × ₹{space.hourly_rate})</span>
                      <span className="font-mono text-foreground">₹{livePricing.baseAmount.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-muted-foreground text-[11px]">
                      <span>Convenience Fee</span>
                      <span className="font-mono text-emerald-700 font-semibold">₹0.00</span>
                    </div>
                    <div className="border-t border-border pt-1.5 flex justify-between font-bold text-sm text-foreground">
                      <span>Estimated Total</span>
                      <span className="font-mono text-primary font-black">₹{livePricing.totalAmount.toFixed(2)}</span>
                    </div>
                  </div>
                )}

                {/* Clear Book Now Action */}
                {isNonCustomerSignedIn ? (
                  <div className="p-3.5 bg-amber-50 border-2 border-amber-300 text-amber-950 rounded-control text-xs space-y-2">
                    <div className="flex items-start gap-2 font-bold">
                      <AlertCircle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                      <span>
                        {sessionRole === 'provider'
                          ? 'Signed in as Parking Owner (Host)'
                          : 'Signed in as ParkBnB Staff / Admin'}
                      </span>
                    </div>
                    <p className="text-[11px] text-amber-900 leading-relaxed">
                      {sessionRole === 'provider'
                        ? 'Parking Owners cannot book parking or open the Driver booking panel. To book a slot, sign out and sign in with a Driver / Customer account.'
                        : 'Staff / Admin accounts cannot book parking from the Driver booking panel.'}
                    </p>
                    <Link
                      href={getPortalHomePath(sessionRole)}
                      className="inline-flex items-center justify-center w-full py-2 px-3 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control transition-colors"
                    >
                      Open {sessionRole === 'provider' ? 'Host Portal' : 'Admin Console'} &rarr;
                    </Link>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={handleBookNowClick}
                    disabled={!isEffectivelyAvailable}
                    className={`w-full py-3 px-4 text-white text-sm font-bold rounded-control shadow-md transition-all flex items-center justify-center gap-2 min-h-[46px] ${
                      isExplicitlyUnavailable
                        ? 'bg-red-600/85 cursor-not-allowed hover:bg-red-600'
                        : 'bg-primary hover:bg-primary-hover disabled:opacity-60 disabled:cursor-not-allowed'
                    }`}
                  >
                    {isCheckingAvailability && clientScheduleCheck.available ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Verifying Slot...</span>
                      </>
                    ) : space.availability_status === 'closed' || space.admin_availability_override === 'force_closed' ? (
                      <>
                        <AlertCircle className="w-4 h-4" />
                        <span>Currently Not Accepting Bookings</span>
                      </>
                    ) : effectiveReasonCode === 'OUTSIDE_WEEKLY_SCHEDULE' ? (
                      <>
                        <AlertCircle className="w-4 h-4" />
                        <span>Closed on Selected Day / Hours</span>
                      </>
                    ) : isExplicitlyUnavailable ? (
                      <>
                        <AlertCircle className="w-4 h-4" />
                        <span>Unavailable for Selected Time</span>
                      </>
                    ) : !isEffectivelyAvailable ? (
                      <>
                        <AlertCircle className="w-4 h-4" />
                        <span>Select Available Time</span>
                      </>
                    ) : (
                      <>
                        <span>Book Now</span>
                        <ChevronRight className="w-4 h-4" />
                      </>
                    )}
                  </button>
                )}

                <div className="text-center text-[11px] text-muted-foreground flex items-center justify-center gap-1 pt-0.5">
                  <Lock className="w-3 h-3 text-muted-foreground" /> No pre-registration needed to check slots
                </div>
              </div>
            </div>
          </div>

          {/* Specifications Card */}
          <div className="bg-surface rounded-card p-6 border border-border space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-foreground uppercase tracking-wider">Spot Specifications & Immutable IDs</h2>
              <div className="flex items-center gap-2 font-mono text-[11px]">
                <span className="text-muted-foreground">Listing ID: <strong className="text-primary">{space.space_public_id || space.id}</strong></span>
                <span className="text-muted-foreground">•</span>
                <span className="text-muted-foreground">Host ID: <strong className="text-purple-700">{space.owner_public_id || 'PBN-O-VERIFIED'}</strong></span>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div className="p-3 bg-surface-muted rounded-control space-y-1">
                <span className="text-muted-foreground block text-[11px]">Parking Type</span>
                <span className="font-bold text-foreground capitalize">{space.parking_type}</span>
              </div>
              <div className="p-3 bg-surface-muted rounded-control space-y-1">
                <span className="text-muted-foreground block text-[11px]">Bay Identifier</span>
                <span className="font-bold text-foreground">{space.identifier}</span>
              </div>
              <div className="p-3 bg-surface-muted rounded-control space-y-1">
                <span className="text-muted-foreground block text-[11px]">Max Height</span>
                <span className="font-bold text-foreground">{space.height_limit_meters || 'No limit'} m</span>
              </div>
              <div className="p-3 bg-surface-muted rounded-control space-y-1">
                <span className="text-muted-foreground block text-[11px]">Daily Rate</span>
                <span className="font-bold text-foreground">₹{space.daily_rate || space.hourly_rate * 8}</span>
              </div>
            </div>
            <div className="text-[11px] text-muted-foreground bg-surface-muted p-2.5 rounded-control flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>
                <strong>Verified Trust Guarantee:</strong> This parking bay is registered under Host ID <code className="font-mono text-purple-700 font-bold">{space.owner_public_id || 'PBN-O-VERIFIED'}</code>. If any discrepancy or fake access occurs, quote this Host ID for immediate investigation and 100% full refund protection.
              </span>
            </div>

            {/* Direct Host Messaging Card (Strict Login + Booked Space Gate) */}
            <div className="p-3.5 rounded-control border border-border bg-surface-muted/60 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-0.5">
                <div className="text-xs font-bold text-foreground flex items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 text-primary" />
                  <span>Direct Message Parking Host</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {isNonCustomerSignedIn
                    ? 'Direct host messaging is only available to Driver / Customer accounts with an active booking.'
                    : messageEligibility.canMessage
                      ? 'You have an eligible booking for this space. Direct chat with the owner is unlocked.'
                      : messageEligibility.isAuthenticated
                        ? 'Messaging unlocks automatically after you book this parking space.'
                        : 'Sign in and complete a booking for this space to enable direct host messaging.'}
                </p>
              </div>

              {isNonCustomerSignedIn ? (
                <button
                  type="button"
                  disabled
                  title="Driver account required for booking and host messaging"
                  className="px-3.5 py-2 bg-surface border border-border text-muted-foreground text-xs font-semibold rounded-control flex items-center justify-center gap-1.5 opacity-70 cursor-not-allowed shrink-0"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Driver Account Only</span>
                </button>
              ) : messageEligibility.canMessage && messageEligibility.latestBookingId ? (
                <button
                  type="button"
                  onClick={() => setIsMessageModalOpen(true)}
                  className="px-3.5 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shadow-xs flex items-center justify-center gap-1.5 shrink-0"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span>Message Host</span>
                </button>
              ) : !messageEligibility.isAuthenticated ? (
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled
                    title="Login and book this space to enable messaging"
                    className="px-3 py-2 bg-surface border border-border text-muted-foreground text-xs font-semibold rounded-control flex items-center gap-1.5 opacity-70 cursor-not-allowed"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Message Host</span>
                  </button>
                  <Link
                    href={`/login?next=${encodeURIComponent(`/parking/${space.id}`)}`}
                    onClick={() =>
                      savePendingSpaceBookingIntent({
                        spaceId: space.id,
                        startDate,
                        startTime,
                        endDate,
                        endTime,
                        vehicleType,
                        autoOpenCheckout: false,
                      })
                    }
                    className="px-3 py-2 bg-primary-soft text-primary hover:bg-primary hover:text-white text-xs font-bold rounded-control transition-colors"
                  >
                    Sign In
                  </Link>
                </div>
              ) : (
                <button
                  type="button"
                  disabled
                  title="Book this parking space to unlock direct host messaging"
                  className="px-3.5 py-2 bg-surface border border-border text-muted-foreground text-xs font-semibold rounded-control flex items-center justify-center gap-1.5 opacity-70 cursor-not-allowed shrink-0"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>Book Space to Unlock</span>
                </button>
              )}
            </div>
          </div>

          {/* Weekly Operating Hours & Availability Notice (Never exposes private owner block notes) */}
          <div className="bg-surface rounded-card p-6 border border-border space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-primary" />
                <span>Operating Schedule ({listingTimezone})</span>
              </h2>
              <span
                className={`text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full ${
                  space.availability_status === 'closed' || space.admin_availability_override === 'force_closed'
                    ? 'bg-red-100 text-red-800'
                    : 'bg-emerald-100 text-emerald-800'
                }`}
              >
                {space.availability_status === 'closed' || space.admin_availability_override === 'force_closed'
                  ? 'Currently Closed'
                  : 'Open for Reservations'}
              </span>
            </div>
            {(space.availability_schedule_mode || 'every_day') === 'every_day' ? (
              <p className="text-xs text-muted-foreground">
                Open every day (00:00 – 23:59 {listingTimezone}), subject to active reservations and owner maintenance schedules.
              </p>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((dayLabel, idx) => {
                  const dayRules = weeklyRules.filter((r) => r.day_of_week === idx && r.is_enabled);
                  const isClosed = dayRules.length === 0;
                  return (
                    <div
                      key={dayLabel}
                      className={`p-2 rounded-control border ${
                        isClosed
                          ? 'bg-red-50/70 border-red-200/80'
                          : 'bg-surface-muted/70 border-border/60'
                      }`}
                    >
                      <span className="font-bold text-foreground block">{dayLabel}</span>
                      <span className={isClosed ? 'text-red-700 font-semibold' : 'text-muted-foreground'}>
                        {dayRules.length > 0
                          ? dayRules.map((r) => `${r.start_time.slice(0, 5)}–${r.end_time.slice(0, 5)}`).join(', ')
                          : 'Closed'}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Security Features */}
          <div className="bg-surface rounded-card p-6 border border-border space-y-3">
            <h2 className="text-xs font-bold text-foreground uppercase tracking-wider">Verified Security Amenities</h2>
            <div className="flex flex-wrap gap-2 text-xs">
              {space.security_features.map((feat) => (
                <span
                  key={feat}
                  className="px-3 py-1.5 bg-emerald-50 text-emerald-800 font-medium rounded-full flex items-center gap-1.5 border border-emerald-200"
                >
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                  <span className="capitalize">{feat.replace(/_/g, ' ')}</span>
                </span>
              ))}
            </div>
          </div>

          {/* Policy & Rules */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-surface rounded-card p-4 border border-border space-y-2 text-xs">
              <div className="font-bold text-foreground flex items-center justify-between gap-1.5">
                <span className="flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-primary" />
                  <span>Cancellation &amp; Booking Protection</span>
                </span>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-surface-muted border border-border">
                  {activePolicy?.policy_version || 'v1.0.0'}
                </span>
              </div>
              <p className="text-muted-foreground">
                Voluntary cancellations on confirmed bookings are restricted and generally non-refundable. Full refunds apply for verified owner unavailability or platform/access failure.{' '}
                <Link href="/cancellation-refund" className="text-primary font-semibold hover:underline">
                  Read policy
                </Link>
              </p>
            </div>

            <div className="bg-surface rounded-card p-4 border border-border space-y-2 text-xs">
              <div className="font-bold text-foreground flex items-center gap-1.5">
                <FileCheck2 className="w-4 h-4 text-primary" />
                <span>Gate Pass & Access Directions</span>
              </div>
              <p className="text-muted-foreground">
                Exact security PIN and direct host contact are generated on your pass immediately upon confirmation.
              </p>
            </div>
          </div>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* MOBILE STICKY BOTTOM ACTION BAR (md:hidden)                  */}
      {/* ------------------------------------------------------------- */}
      <div className="md:hidden fixed bottom-16 left-0 right-0 z-30 bg-surface/95 backdrop-blur-md border-t border-border p-3 px-4 shadow-lg flex items-center justify-between gap-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="min-w-0">
          <div className="flex items-baseline gap-1">
            <span className="text-lg font-black text-foreground">₹{space.hourly_rate}</span>
            <span className="text-xs text-muted-foreground">/ hr</span>
            {livePricing && !isExplicitlyUnavailable && (
              <span className="text-[11px] font-semibold text-primary ml-1">
                • Est. ₹{livePricing.totalAmount.toFixed(0)} ({livePricing.totalHours}h)
              </span>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[10px]">
            {isExplicitlyUnavailable ? (
              <span className="font-bold text-red-600 truncate">
                {effectiveReasonCode === 'OUTSIDE_WEEKLY_SCHEDULE'
                  ? 'Closed on selected day'
                  : 'Unavailable for selected hours'}
              </span>
            ) : (
              <span className="text-muted-foreground font-mono truncate">
                {startDate} {startTime} → {endDate !== startDate ? `${endDate} ` : ''}{endTime}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                document.getElementById('booking-time-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              }}
              className="text-primary font-bold underline shrink-0"
            >
              Edit
            </button>
          </div>
        </div>

        <button
          type="button"
          onClick={handleBookNowClick}
          disabled={isNonCustomerSignedIn || !isEffectivelyAvailable}
          className={`py-2.5 px-6 text-white text-xs font-bold rounded-control shadow-md flex items-center gap-1.5 min-h-[44px] ${
            isNonCustomerSignedIn
              ? 'bg-amber-600/85 cursor-not-allowed'
              : isExplicitlyUnavailable
                ? 'bg-red-600/85 cursor-not-allowed'
                : 'bg-primary hover:bg-primary-hover disabled:opacity-50 disabled:cursor-not-allowed'
          }`}
        >
          {isCheckingAvailability && clientScheduleCheck.available ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : isNonCustomerSignedIn || isExplicitlyUnavailable ? (
            <AlertCircle className="w-3.5 h-3.5" />
          ) : (
            <ChevronRight className="w-4 h-4" />
          )}
          <span>
            {isNonCustomerSignedIn
              ? 'Driver Only'
              : effectiveReasonCode === 'OUTSIDE_WEEKLY_SCHEDULE'
                ? 'Closed'
                : isExplicitlyUnavailable
                  ? 'Unavailable'
                  : isEffectivelyAvailable
                    ? 'Book Slot'
                    : 'Select Time'}
          </span>
        </button>
      </div>

      {/* ------------------------------------------------------------- */}
      {/* CHECKOUT MODAL: MOBILE-FRIENDLY BOTTOM SHEET / POPUP          */}
      {/* Rendered in document.body portal with z-[110] so bottom navs  */}
      {/* or ancestor animations never overlap the action buttons.       */}
      {/* ------------------------------------------------------------- */}
      {isCheckoutOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[110] bg-slate-900/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-surface rounded-t-2xl sm:rounded-card border-t sm:border border-border shadow-2xl max-w-lg w-full max-h-[88dvh] sm:max-h-[90dvh] flex flex-col overflow-hidden animate-in slide-in-from-bottom sm:zoom-in-95 duration-200">
              {/* Mobile Drag Indicator + Modal Header (fixed at top of sheet) */}
              <div className="px-5 pt-3 pb-3 sm:px-6 sm:pt-5 border-b border-border shrink-0 bg-surface">
                <div className="w-12 h-1 bg-border rounded-full mx-auto mb-3 sm:hidden" />
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-primary">
                      {checkoutStep === 'payment'
                        ? '10-Minute Hold Locked'
                        : checkoutStep === 'confirmed'
                        ? 'Booking Confirmed'
                        : checkoutStep === 'select_vehicle' || isAuthenticated
                        ? 'Verified Driver'
                        : checkoutStep === 'auth_email'
                        ? 'Account Sign In'
                        : '1-Step Verification'}
                    </span>
                    <h3 className="text-base font-bold text-foreground truncate">
                      {checkoutStep === 'payment'
                        ? 'Review & Confirm Reservation'
                        : checkoutStep === 'confirmed'
                        ? 'Your Parking Pass Is Ready'
                        : checkoutStep === 'select_vehicle' || isAuthenticated
                        ? 'Confirm Vehicle & Hold Spot'
                        : checkoutStep === 'auth_email'
                        ? 'Sign In to Reserve Spot'
                        : checkoutStep === 'customer_details'
                        ? 'Complete Driver Details'
                        : 'Enter Mobile Number to Book'}
                    </h3>
                  </div>

                  {/* Hold timer pill + Close button */}
                  <div className="flex items-center gap-3 shrink-0">
                    {isHoldActive && (
                      <div className="text-right">
                        <div className="text-xs font-mono font-bold text-danger bg-red-50 px-2 py-0.5 rounded-control inline-block">
                          {Math.floor(holdSecondsRemaining / 60)}:
                          {(holdSecondsRemaining % 60).toString().padStart(2, '0')}
                        </div>
                        <div className="text-[10px] text-muted-foreground">Hold expires</div>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        if (checkoutStep === 'payment' && bookingId) {
                          await releaseBookingHoldOnFailureAction({
                            bookingId,
                            reason: 'Customer closed checkout modal before payment completion',
                          });
                          setIsHoldActive(false);
                          setRealtimeAvailabilityTick((t) => t + 1);
                        }
                        setIsCheckoutOpen(false);
                      }}
                      aria-label="Close checkout"
                      className="p-1.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-colors"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Scrollable Sheet Body */}
              <div className="flex-1 min-h-0 overflow-y-auto px-5 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-6 space-y-4">

            {/* Selected Schedule Summary (Visible before payment so user can always verify/edit time) */}
            {checkoutStep !== 'confirmed' && checkoutStep !== 'payment' && (
              <div className="p-2.5 bg-primary-soft/60 border border-primary/20 rounded-control flex items-center justify-between gap-2 text-[11px]">
                <div className="min-w-0">
                  <span className="font-bold text-primary block uppercase tracking-wider text-[9px]">
                    Selected Parking Schedule
                  </span>
                  <span className="font-mono font-semibold text-foreground truncate block">
                    {startDate} {startTime} → {endDate !== startDate ? `${endDate} ` : ''}{endTime}
                    {livePricing ? ` • ${livePricing.totalHours} hr(s) • ₹${livePricing.totalAmount.toFixed(0)}` : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIsCheckoutOpen(false);
                    setTimeout(() => {
                      document.getElementById('booking-time-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    }, 100);
                  }}
                  className="px-2.5 py-1 bg-white border border-primary/30 text-primary font-bold rounded-control hover:bg-primary-soft shrink-0"
                >
                  Change Time
                </button>
              </div>
            )}

            {/* Role Mismatch Warning Banner */}
            {roleMismatchWarning && (
              <div className="p-3.5 bg-amber-50 border-2 border-amber-400 text-amber-950 rounded-control text-xs space-y-2 shadow-sm">
                <div className="flex items-start gap-2 font-extrabold">
                  <AlertCircle className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
                  <span>{roleMismatchWarning.title}</span>
                </div>
                <p className="text-[11px] text-amber-900 leading-relaxed">
                  {roleMismatchWarning.message}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setRoleMismatchWarning(null);
                      setErrorMessage(null);
                    }}
                    className="py-1.5 px-3 bg-white border border-amber-400 text-amber-950 font-semibold rounded-control text-[11px] hover:bg-amber-100"
                  >
                    Use Driver Account
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      clearPendingBookingIntents();
                      setIsCheckoutOpen(false);
                      router.push(
                        roleMismatchWarning.expectedPortalPath === '/admin' ? '/admin/login' : '/login'
                      );
                    }}
                    className="py-1.5 px-3 bg-primary text-white font-semibold rounded-control text-[11px] hover:bg-primary-hover"
                  >
                    Sign In to {roleMismatchWarning.expectedPortalLabel} &rarr;
                  </button>
                </div>
              </div>
            )}

            {/* Error Banner */}
            {errorMessage && (
              <div className="p-3 bg-red-50 border border-red-200 text-danger rounded-control text-xs flex items-start gap-2">
                <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Dev OTP Helper Badge (for quick testing) */}
            {devOtpHint && (
              <div className="p-2.5 bg-blue-50 border border-blue-200 text-blue-900 rounded-control text-xs flex items-center justify-between">
                <span>Test Verification Code: <strong className="font-mono text-sm">{devOtpHint}</strong></span>
                <button
                  type="button"
                  onClick={() => setOtpCode(devOtpHint)}
                  className="px-2 py-0.5 bg-blue-600 text-white rounded text-[10px] font-semibold"
                >
                  Auto-fill
                </button>
              </div>
            )}

            {/* ------------------------------------------------------------- */}
            {/* SUB-STEP 0: FREE EMAIL SIGN IN / ACCOUNT (DEFAULT)            */}
            {/* ------------------------------------------------------------- */}
            {checkoutStep === 'auth_email' && (
              <form onSubmit={handleEmailLoginInCheckout} className="space-y-4 text-xs">
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-control text-emerald-900 flex items-start gap-2">
                  <Mail className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                  <div>
                    <strong className="block font-semibold">Sign in with Email</strong>
                    Your parking gate pass and tax receipt will be emailed to this address free of cost.
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Email Address
                  </label>
                  <input
                    type="email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="name@example.com"
                    required
                    autoFocus
                    className="w-full px-3 py-2 text-sm bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Password
                  </label>
                  <input
                    type="password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="••••••••"
                    required
                    className="w-full px-3 py-2 text-sm bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                  />
                </div>

                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setIsCheckoutOpen(false)}
                    className="w-1/3 py-2 px-3 border border-border text-foreground font-semibold rounded-control hover:bg-surface-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={loading || !emailInput.trim() || !passwordInput}
                    className="w-2/3 py-2 px-3 bg-primary hover:bg-primary-hover text-white font-bold rounded-control shadow transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Sign In &amp; Continue</span>}
                  </button>
                </div>

                <div className="pt-2 border-t border-border flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => {
                      savePendingSpaceBookingIntent({
                        spaceId: space.id,
                        startDate,
                        startTime,
                        endDate,
                        endTime,
                        vehicleType,
                        autoOpenCheckout: true,
                      });
                      const redirectTarget =
                        typeof window !== 'undefined'
                          ? window.location.pathname
                          : `/parking/${space.id}`;
                      router.push(`/register?redirect=${encodeURIComponent(redirectTarget)}`);
                    }}
                    className="font-bold text-primary hover:underline"
                  >
                    New user? Create Free Email Account &rarr;
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMessage(null);
                      setCheckoutStep('auth_phone');
                    }}
                    className="text-muted-foreground hover:text-foreground underline"
                  >
                    Use Mobile OTP (Optional)
                  </button>
                </div>
              </form>
            )}

            {/* ------------------------------------------------------------- */}
            {/* SUB-STEP A: MOBILE NUMBER INPUT (OPTIONAL OTP FLOW)           */}
            {/* ------------------------------------------------------------- */}
            {checkoutStep === 'auth_phone' && (
              <form onSubmit={handleSendOtp} className="space-y-4 text-xs">
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-control text-emerald-900 flex items-start gap-2">
                  <ShieldCheck className="w-4 h-4 text-emerald-600 mt-0.5 shrink-0" />
                  <div>
                    <strong className="block font-semibold">Optional Mobile Verification</strong>
                    Verify your mobile number if SMS OTP is enabled, or switch back to free Email sign-in.
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Mobile Number (10 digits)
                  </label>
                  <div className="flex">
                    <span className="inline-flex items-center px-3 text-xs font-semibold text-muted-foreground bg-surface-muted border border-r-0 border-border rounded-l-control">
                      +91
                    </span>
                    <input
                      type="tel"
                      value={mobileNumber}
                      onChange={(e) => setMobileNumber(e.target.value.replace(/\D/g, '').slice(0, 10))}
                      placeholder="9876543210"
                      maxLength={10}
                      required
                      autoFocus
                      className="w-full px-3 py-2 text-sm font-mono bg-surface-muted border border-border rounded-r-control focus:outline-none focus:border-primary text-foreground"
                    />
                  </div>
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCheckoutStep('auth_email')}
                    className="w-1/3 py-2 px-3 border border-border text-foreground font-semibold rounded-control hover:bg-surface-muted"
                  >
                    Back to Email
                  </button>
                  <button
                    type="submit"
                    disabled={loading || mobileNumber.length < 10}
                    className="w-2/3 py-2 px-3 bg-primary hover:bg-primary-hover text-white font-bold rounded-control shadow transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Send Verification Code</span>}
                  </button>
                </div>
              </form>
            )}

            {/* ------------------------------------------------------------- */}
            {/* SUB-STEP B: 6-DIGIT OTP VERIFICATION                         */}
            {/* ------------------------------------------------------------- */}
            {checkoutStep === 'auth_otp' && (
              <form onSubmit={handleVerifyOtp} className="space-y-4 text-xs">
                <div className="p-3 bg-surface-muted rounded-control space-y-1">
                  <div className="text-muted-foreground">Code sent to:</div>
                  <div className="font-mono font-bold text-foreground text-sm">
                    +91 {mobileNumber.slice(0, 2)}••••••{mobileNumber.slice(-2)}
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Enter 6-Digit Verification Code
                  </label>
                  <input
                    type="text"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="123456"
                    maxLength={6}
                    required
                    autoFocus
                    className="w-full px-3 py-2 text-center text-lg font-mono tracking-widest bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground font-bold"
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>Didn&apos;t receive code?</span>
                  {otpCooldown > 0 ? (
                    <span className="font-mono text-primary">Resend in {otpCooldown}s</span>
                  ) : (
                    <button
                      type="button"
                      onClick={handleSendOtp}
                      className="text-primary font-bold hover:underline"
                    >
                      Resend OTP
                    </button>
                  )}
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCheckoutStep('auth_phone')}
                    className="w-1/3 py-2 px-3 border border-border text-foreground font-semibold rounded-control hover:bg-surface-muted"
                  >
                    Change Number
                  </button>
                  <button
                    type="submit"
                    disabled={loading || otpCode.length < 6}
                    className="w-2/3 py-2 px-3 bg-primary hover:bg-primary-hover text-white font-bold rounded-control shadow transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Verify Code & Continue</span>}
                  </button>
                </div>
              </form>
            )}

            {/* ------------------------------------------------------------- */}
            {/* SUB-STEP C: SMART CUSTOMER INFORMATION COLLECTION             */}
            {/* ------------------------------------------------------------- */}
            {checkoutStep === 'customer_details' && (
              <form onSubmit={handleConfirmCustomerDetails} className="space-y-4 text-xs">
                <div className="p-3 bg-blue-50 border border-blue-200 text-blue-900 rounded-control flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 text-blue-600 mt-0.5 shrink-0" />
                  <div>
                    <strong className="block font-semibold">Mobile Verified!</strong>
                    Tell us your name and vehicle plate once to complete your booking.
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Full Name <span className="text-danger">*</span>
                  </label>
                  <input
                    type="text"
                    value={fullNameInput}
                    onChange={(e) => setFullNameInput(e.target.value)}
                    placeholder="e.g. Rajesh Kumar"
                    required
                    autoFocus
                    className="w-full px-3 py-1.5 bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Email Address <span className="text-muted-foreground font-normal">(Optional, for PDF receipts & sign-in)</span>
                  </label>
                  <input
                    type="email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="rajesh@example.com"
                    className="w-full px-3 py-1.5 bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="block text-[11px] font-semibold text-foreground">
                      Account Password <span className="text-muted-foreground font-normal">(Optional, min 6 chars)</span>
                    </label>
                    <span className="text-[10px] text-primary font-medium">Enables email login</span>
                  </div>
                  <input
                    type="password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="Create a password (min 6 characters)"
                    minLength={6}
                    className="w-full px-3 py-1.5 bg-surface-muted border border-border rounded-control focus:outline-none focus:border-primary text-foreground"
                  />
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    Set a password now to sign in with email later. You can always sign in anytime with mobile OTP.
                  </p>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-foreground mb-1">
                    Vehicle License Plate <span className="text-danger">*</span>
                  </label>
                  <input
                    type="text"
                    value={newVehiclePlate}
                    onChange={(e) => setNewVehiclePlate(e.target.value.toUpperCase())}
                    placeholder="e.g. GJ 01 AB 1234"
                    required
                    className="w-full px-3 py-1.5 bg-surface-muted border border-border rounded-control uppercase font-mono font-bold focus:outline-none focus:border-primary text-foreground"
                  />
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setIsCheckoutOpen(false)}
                    className="w-1/3 py-2 px-3 border border-border text-foreground font-semibold rounded-control hover:bg-surface-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="w-2/3 py-2 px-3 bg-primary hover:bg-primary-hover text-white font-bold rounded-control shadow transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Lock Hold & Continue</span>}
                  </button>
                </div>
              </form>
            )}

            {/* ------------------------------------------------------------- */}
            {/* SUB-STEP D: RETURNING CUSTOMER VEHICLE SELECTION (Phase 5)    */}
            {/* ------------------------------------------------------------- */}
            {checkoutStep === 'select_vehicle' && (
              <div className="space-y-4 text-xs">
                {/* Greeting & Auto-Recognized Customer */}
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-control text-emerald-900 flex items-center justify-between">
                  <div>
                    <span className="text-[10px] font-bold uppercase text-emerald-700 block">Verified Session</span>
                    <strong className="text-sm font-bold text-foreground">
                      {customerProfile?.full_name || 'Driver'}
                    </strong>
                    <span className="text-muted-foreground text-[11px] ml-1.5">
                      (+91 {customerProfile?.phone})
                    </span>
                  </div>
                  <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                </div>

                {/* Saved Vehicles Radio Selection */}
                <div className="space-y-2">
                  <label className="block text-[11px] font-semibold text-foreground uppercase tracking-wider">
                    Select Vehicle for Access Pass
                  </label>

                  {savedVehicles.length > 0 && !isAddingNewVehicle && (
                    <div className="space-y-2">
                      {savedVehicles.map((v) => (
                        <label
                          key={v.id}
                          className={`p-3 rounded-control border flex items-center justify-between cursor-pointer transition-all ${
                            selectedVehicleId === v.id
                              ? 'border-primary bg-primary-soft/50 ring-1 ring-primary'
                              : 'border-border bg-surface hover:bg-surface-muted'
                          }`}
                        >
                          <div className="flex items-center gap-2.5">
                            <input
                              type="radio"
                              name="customer_vehicle"
                              value={v.id}
                              checked={selectedVehicleId === v.id}
                              onChange={() => setSelectedVehicleId(v.id)}
                              className="text-primary focus:ring-primary"
                            />
                            <div>
                              <span className="font-mono font-bold text-foreground">{v.registration_number}</span>
                              <span className="text-muted-foreground ml-2 capitalize text-[11px]">
                                ({v.vehicle_type.replace(/_/g, ' ')})
                              </span>
                            </div>
                          </div>
                          {v.is_default && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800">
                              Default
                            </span>
                          )}
                        </label>
                      ))}

                      <button
                        type="button"
                        onClick={() => setIsAddingNewVehicle(true)}
                        className="inline-flex items-center gap-1.5 text-xs text-primary font-bold hover:underline pt-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Add New Vehicle
                      </button>
                    </div>
                  )}

                  {/* Add New Vehicle Form if selected or no vehicles */}
                  {(isAddingNewVehicle || savedVehicles.length === 0) && (
                    <div className="p-3 border border-border rounded-control bg-surface-muted space-y-3">
                      <div>
                        <label className="block text-[11px] font-semibold text-foreground mb-1">
                          License Plate Number
                        </label>
                        <input
                          type="text"
                          value={newVehiclePlate}
                          onChange={(e) => setNewVehiclePlate(e.target.value.toUpperCase())}
                          placeholder="e.g. GJ 01 AB 1234"
                          className="w-full px-3 py-1.5 bg-surface border border-border rounded-control uppercase font-mono font-bold focus:outline-none focus:border-primary text-foreground"
                        />
                      </div>

                      {savedVehicles.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setIsAddingNewVehicle(false)}
                          className="text-xs text-muted-foreground hover:underline"
                        >
                          Use a previously saved vehicle
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex gap-2 pt-2 pb-1">
                  <button
                    type="button"
                    onClick={() => setIsCheckoutOpen(false)}
                    className="w-1/3 min-h-[44px] py-2.5 px-3 border border-border text-foreground font-semibold rounded-control hover:bg-surface-muted"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => executeBookingHold()}
                    disabled={loading || (!selectedVehicleId && !newVehiclePlate.trim())}
                    className="w-2/3 min-h-[44px] py-2.5 px-3 bg-primary hover:bg-primary-hover text-white font-bold rounded-control shadow transition-colors flex items-center justify-center gap-1.5 disabled:opacity-60"
                  >
                    {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <span>Lock 10-Min Hold & Continue</span>}
                  </button>
                </div>
              </div>
            )}

            {/* ------------------------------------------------------------- */}
            {/* SUB-STEP E: 10-MINUTE HOLD & PRE-PAYMENT WARNING / POLICY     */}
            {/* ------------------------------------------------------------- */}
            {checkoutStep === 'payment' && pricingSnapshot && (
              <div className="space-y-4 text-xs">
                {/* Pre-Payment Warning Banner */}
                <div className="p-3.5 bg-amber-50 border-2 border-amber-300 rounded-control text-amber-950 space-y-2">
                  <div className="font-black text-xs uppercase tracking-wider text-amber-900 flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>IMPORTANT — PLEASE CONFIRM BEFORE BOOKING</span>
                  </div>
                  <p className="text-[11px] text-amber-900 leading-relaxed font-medium">
                    Once your booking is confirmed, voluntary cancellation may not be permitted and your payment may be
                    non-refundable under Parkbnb&apos;s cancellation policy.
                  </p>
                  <div className="text-[11px] text-amber-950 bg-white/70 rounded p-2.5 border border-amber-200 space-y-1">
                    <div className="font-bold text-[10px] uppercase tracking-wider text-amber-800">Please verify:</div>
                    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-0.5">
                      <li>• <strong>Parking location:</strong> {space.title}, {space.property?.area}</li>
                      <li>• <strong>Booking date:</strong> {startDate}{endDate !== startDate ? ` → ${endDate}` : ''}</li>
                      <li>• <strong>Check-in time:</strong> {startTime}</li>
                      <li>• <strong>Checkout time:</strong> {endTime}</li>
                      <li>• <strong>Total duration:</strong> {pricingSnapshot.totalHours} hr(s)</li>
                      <li>• <strong>Vehicle:</strong> {savedVehicles.find(v => v.id === selectedVehicleId)?.registration_number || newVehiclePlate || 'Selected Vehicle'}</li>
                      <li>• <strong>Total payment:</strong> ₹{pricingSnapshot.totalAmount.toFixed(2)}</li>
                      <li>• <strong>Policy version:</strong> {activePolicy?.policy_version || 'v1.0.0'}</li>
                    </ul>
                  </div>
                </div>

                {/* Itemized Financial Breakdown */}
                <div className="border border-border rounded-control p-3 space-y-2 bg-surface">
                  <div className="font-semibold text-foreground text-[11px] uppercase tracking-wider">
                    Price Breakdown
                  </div>
                  <div className="flex justify-between text-muted-foreground">
                    <span>Parking Slot ({pricingSnapshot.totalHours} hrs × ₹{space.hourly_rate})</span>
                    <span className="font-mono text-foreground">₹{pricingSnapshot.baseAmount.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between text-muted-foreground">
                    <span>Platform Convenience Fee</span>
                    <span className="font-mono text-emerald-700 font-semibold">₹0.00</span>
                  </div>
                  <div className="border-t border-border pt-2 flex justify-between font-bold text-sm text-foreground">
                    <span>Total Amount Payable</span>
                    <span className="font-mono text-primary font-black">
                      ₹{pricingSnapshot.totalAmount.toFixed(2)}
                    </span>
                  </div>
                </div>

                {/* Mandatory Policy Acceptance Checkbox */}
                <label className="flex items-start gap-2.5 p-3 rounded-control border border-border bg-surface-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={policyAccepted}
                    onChange={(e) => setPolicyAccepted(e.target.checked)}
                    className="mt-0.5 rounded border-border text-primary focus:ring-primary"
                  />
                  <span className="text-[11px] text-foreground leading-snug">
                    I have verified all booking details above (including arrival/checkout times, grace period &amp; overstay rules) and explicitly accept ParkBnB&apos;s{' '}
                    <Link
                      href="/terms-and-conditions"
                      target="_blank"
                      className="text-primary font-bold underline"
                    >
                      Terms &amp; Conditions
                    </Link>{' '}
                    and{' '}
                    <Link
                      href="/cancellation-refund"
                      target="_blank"
                      className="text-primary font-bold underline"
                    >
                      Cancellation &amp; Refund Policy ({activePolicy?.policy_version || 'v1.0.0'})
                    </Link>
                    , including restricted voluntary cancellations after confirmation.
                  </span>
                </label>

                {/* Razorpay / UPI Payment Action */}
                <div className="space-y-2 pt-1">
                  <button
                    type="button"
                    onClick={handleConfirmPayment}
                    disabled={paymentProcessing || !policyAccepted}
                    className="w-full py-3 px-4 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-control shadow-md transition-colors flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {paymentProcessing ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <span>Pay ₹{pricingSnapshot.totalAmount.toFixed(2)} via Razorpay / UPI</span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={async () => {
                      if (bookingId) {
                        await releaseBookingHoldOnFailureAction({
                          bookingId,
                          reason: 'Customer cancelled hold before payment completion',
                        });
                      }
                      setIsHoldActive(false);
                      setIsCheckoutOpen(false);
                    }}
                    className="w-full py-1.5 text-xs text-muted-foreground hover:text-foreground font-semibold"
                  >
                    Cancel Hold & Return
                  </button>
                </div>
              </div>
            )}

            {/* ------------------------------------------------------------- */}
            {/* SUB-STEP F: CONFIRMED BOOKING PASS                            */}
            {/* ------------------------------------------------------------- */}
            {checkoutStep === 'confirmed' && (
              <div className="space-y-4 text-xs py-2 animate-in zoom-in-95">
                <div className="text-center space-y-2">
                  <div className="w-12 h-12 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center mx-auto">
                    <Check className="w-6 h-6 stroke-[3]" />
                  </div>
                  <div className="text-[10px] font-black uppercase tracking-widest text-emerald-700">
                    BOOKING CONFIRMED
                  </div>
                  <h4 className="text-base font-bold text-foreground">Your Parking Pass Is Confirmed</h4>
                </div>

                <div className="p-3.5 bg-surface-muted rounded-control border border-border space-y-1.5 text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Booking ID:</span>
                    <span className="font-mono font-bold text-primary">{bookingRef || confirmedBookingRecord?.booking_reference || bookingId}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Parking Location:</span>
                    <span className="font-semibold text-foreground text-right">{space.title} ({space.property?.area})</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Schedule:</span>
                    <span className="font-mono text-foreground">{startDate} {startTime} → {endDate} {endTime}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Vehicle:</span>
                    <span className="font-mono font-bold text-foreground">{confirmedBookingRecord?.vehicle_number || newVehiclePlate || 'Registered Vehicle'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Payment Amount &amp; Status:</span>
                    <span className="font-mono font-bold text-emerald-700">
                      ₹{(confirmedBookingRecord?.total_amount ?? pricingSnapshot?.totalAmount ?? 0).toFixed(2)} • CAPTURED
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">Accepted Policy:</span>
                    <span className="font-mono text-foreground">{activePolicy?.policy_version || 'v1.0.0'}</span>
                  </div>
                </div>

                <div className="p-3 bg-slate-100 border border-slate-200 text-slate-800 rounded-control text-[11px] leading-relaxed">
                  Your booking is confirmed. Voluntary cancellation is restricted under the accepted cancellation policy. Contact Parkbnb support if you experience an exceptional situation.
                </div>

                <div className="p-3 bg-amber-50 border border-amber-200 text-amber-900 rounded-control text-left text-[11px] space-y-1">
                  <strong className="block font-semibold">Access PIN &amp; Clearance Directions:</strong>
                  <p>{space.access_instructions || 'Show your booking reference at the gate barrier.'}</p>
                </div>

                <div className="pt-2 flex flex-col gap-2">
                  <Link
                    href={`/account/bookings/${bookingId}`}
                    className="w-full py-2.5 px-4 bg-primary hover:bg-primary-hover text-white font-bold rounded-control shadow text-xs flex items-center justify-center gap-1.5"
                  >
                    <Receipt className="w-4 h-4" />
                    <span>View Access Pass &amp; Receipt</span>
                  </Link>

                  <button
                    type="button"
                    onClick={() => {
                      setIsCheckoutOpen(false);
                      router.push('/search');
                    }}
                    className="w-full py-1.5 text-xs text-muted-foreground hover:text-foreground font-semibold"
                  >
                    Find Another Parking Space
                  </button>
                </div>
              </div>
            )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {showBookingCelebration && confirmedBookingRecord && (
        <BookingConfirmedCelebrationModal
          isOpen={showBookingCelebration}
          onClose={() => setShowBookingCelebration(false)}
          booking={confirmedBookingRecord}
          space={space}
          onViewPass={() => {
            setShowBookingCelebration(false);
            router.push(`/account/bookings/${confirmedBookingRecord.id}`);
          }}
        />
      )}

      {isMessageModalOpen &&
        messageEligibility.canMessage &&
        messageEligibility.latestBookingId &&
        customerProfile && (
          <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-surface rounded-t-2xl sm:rounded-card border border-border shadow-2xl w-full max-w-lg overflow-hidden p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-foreground uppercase tracking-wider flex items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 text-primary" /> Direct Message with Parking Host
                </span>
                <div className="flex items-center gap-3">
                  <Link
                    href={`/account/messages?bookingId=${messageEligibility.latestBookingId}`}
                    className="text-[11px] font-semibold text-primary hover:underline"
                  >
                    Open Full Inbox
                  </Link>
                  <button
                    type="button"
                    onClick={() => setIsMessageModalOpen(false)}
                    className="p-1 text-muted-foreground hover:text-foreground rounded-full"
                    aria-label="Close messaging popup"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>
              <BookingChatPanel
                bookingId={messageEligibility.latestBookingId}
                currentUserId={customerProfile.id}
                currentUserRole="customer"
                counterpartName="Verified Parking Host"
                counterpartPublicId={space.owner_public_id || 'PBN-O-VERIFIED'}
                spaceTitle={space.title}
                spaceIdentifier={space.identifier}
                compact
              />
            </div>
          </div>
        )}
    </div>
  );
}
