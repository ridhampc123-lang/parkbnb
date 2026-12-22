'use client';

import { useState, useEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import {
  Zap,
  Navigation,
  MapPin,
  Clock,
  Car,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Loader2,
  List,
  Map as MapIcon,
  Search,
  SlidersHorizontal,
  ArrowRight,
  ExternalLink,
  X,
  Lock,
  Timer,
  Calendar,
  Building2,
  CreditCard,
  Smartphone,
  Mail,
} from 'lucide-react';
import {
  BookingHold,
  CancellationPolicy,
  City,
  CustomerVehicle,
  UserRole,
  VehicleType,
} from '@/types/database';
import { getPortalHomePath } from '@/lib/auth/rbac';
import { loadRazorpayCheckoutScript } from '@/lib/ui/razorpay-checkout';
import {
  GlobalQuickBookConfig,
  QuickBookCandidateResult,
} from '@/lib/quick-book/quick-book-service';
import {
  confirmQuickBookPaymentAction,
  createQuickBookPaymentOrderAction,
  initiateQuickBookHoldAction,
} from '@/server/actions/quick-book-actions';
import {
  getCustomerMemoryAction,
  sendOtpAction,
  verifyOtpAction,
} from '@/server/actions/otp-actions';
import { loginAction } from '@/server/actions/auth-actions';
import {
  clearPendingBookingIntents,
  consumePendingQuickBookIntent,
  savePendingQuickBookIntent,
} from '@/lib/ui/pending-booking-intent';
import { recoverFromStaleServerAction } from '@/lib/ui/stale-action-recovery';
import { acceptCancellationPolicyAction } from '@/server/actions/cancellation-actions';
import { subscribePortalRealtimeEvents, usePortalRealtimeSync } from '@/lib/realtime/use-portal-sync';
import { generateGoogleMapsDirectionUrl } from '@/lib/location/pincode-directory';
import { INDIAN_CITIES } from '@/lib/constants/cities';

const ParkingLeafletMap = dynamic(
  () => import('@/components/map/parking-leaflet-map').then((m) => m.ParkingLeafletMap),
  {
    ssr: false,
    loading: () => (
      <div className="h-[380px] w-full rounded-card bg-slate-100 border border-border flex flex-col items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
        <span>Loading interactive OpenStreetMap...</span>
      </div>
    ),
  }
);

interface QuickBookClientProps {
  initialGlobalConfig: GlobalQuickBookConfig;
  initialDiscovery: {
    globalConfig: GlobalQuickBookConfig;
    matchedRadiusKm: number | null;
    radiusStepsTried: number[];
    cityName: string | null;
    results: QuickBookCandidateResult[];
  };
  activeCities: City[];
  initialCityName: string;
  initialCityId: string;
  initialDurationMinutes: number;
  activePolicy: CancellationPolicy | null;
  initialVehicles: CustomerVehicle[];
  viewerRole?: UserRole | null;
  user: {
    id: string;
    fullName: string;
    phone: string;
    email: string;
  } | null;
}

const VEHICLE_FILTER_OPTIONS: { value: VehicleType | 'all'; label: string }[] = [
  { value: 'all', label: 'All Vehicles' },
  { value: 'car_hatchback', label: 'Hatchback' },
  { value: 'car_sedan', label: 'Sedan' },
  { value: 'car_suv', label: 'SUV / MUV' },
  { value: 'two_wheeler', label: 'Two-Wheeler' },
  { value: 'ev_four_wheeler', label: 'EV 4-Wheeler' },
];

function formatDurationLabel(mins: number): string {
  if (mins < 60) return `${mins} min`;
  const h = mins / 60;
  if (Number.isInteger(h)) return `${h} hr${h > 1 ? 's' : ''}`;
  return `${h.toFixed(1)} hrs`;
}

function formatCountdown(seconds: number): string {
  const s = Math.max(0, seconds);
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export function QuickBookClient({
  initialGlobalConfig,
  initialDiscovery,
  activeCities,
  initialCityName,
  initialCityId,
  initialDurationMinutes,
  activePolicy,
  initialVehicles,
  viewerRole = null,
  user,
}: QuickBookClientProps) {
  const router = useRouter();
  usePortalRealtimeSync({ role: 'public', autoRefreshRouter: false });
  const isNonCustomerSignedIn = Boolean(viewerRole && viewerRole !== 'customer');

  const [globalConfig, setGlobalConfig] = useState<GlobalQuickBookConfig>(initialGlobalConfig);
  const [results, setResults] = useState<QuickBookCandidateResult[]>(initialDiscovery.results);
  const [matchedRadiusKm, setMatchedRadiusKm] = useState<number | null>(initialDiscovery.matchedRadiusKm);
  const [radiusStepsTried, setRadiusStepsTried] = useState<number[]>(initialDiscovery.radiusStepsTried);

  // Location & Filters
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [gpsStatus, setGpsStatus] = useState<'idle' | 'detecting' | 'granted' | 'denied'>('idle');
  const [gpsMessage, setGpsMessage] = useState<string | null>(null);
  const [selectedCityId, setSelectedCityId] = useState<string>(initialCityId);
  const [selectedCityName, setSelectedCityName] = useState<string>(initialCityName);
  const [destination, setDestination] = useState<string>('');
  const [durationMinutes, setDurationMinutes] = useState<number>(initialDurationMinutes);
  const [vehicleFilter, setVehicleFilter] = useState<VehicleType | 'all'>('all');
  const [sortBy, setSortBy] = useState<'distance_asc' | 'price_asc' | 'price_desc'>('distance_asc');
  const [viewMode, setViewMode] = useState<'list' | 'map'>('list');
  const [loading, setLoading] = useState(false);

  // Checkout Drawer & Inline Auth State
  const [currentUser, setCurrentUser] = useState(user);
  const [vehicles, setVehicles] = useState<CustomerVehicle[]>(initialVehicles);
  const [selectedCandidate, setSelectedCandidate] = useState<QuickBookCandidateResult | null>(null);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>(
    initialVehicles.find((v) => v.is_default)?.id || initialVehicles[0]?.id || ''
  );
  const [newVehiclePlate, setNewVehiclePlate] = useState('');
  const [newVehicleType, setNewVehicleType] = useState<VehicleType>('car_sedan');
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');

  // Inline Guest Sign-In inside Quick Book Drawer (Email primary, Mobile OTP optional)
  const [guestAuthMode, setGuestAuthMode] = useState<'email' | 'otp'>('email');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authPhone, setAuthPhone] = useState('');
  const [authOtp, setAuthOtp] = useState('');
  const [authOtpSent, setAuthOtpSent] = useState(false);
  const [authCooldown, setAuthCooldown] = useState(0);
  const [authDevOtp, setAuthDevOtp] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [activeHold, setActiveHold] = useState<BookingHold | null>(null);
  const [holdBookingId, setHoldBookingId] = useState<string | null>(null);
  const [holdBookingRef, setHoldBookingRef] = useState<string | null>(null);
  const [holdPricing, setHoldPricing] = useState<any>(null);
  const [holdSecondsLeft, setHoldSecondsLeft] = useState<number>(0);

  const [policyAccepted, setPolicyAccepted] = useState(false);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);
  const [drawerRoleWarning, setDrawerRoleWarning] = useState<{
    title: string;
    message: string;
    expectedPortalPath: string;
    expectedPortalLabel: string;
  } | null>(null);
  const [topRoleWarning, setTopRoleWarning] = useState<string | null>(null);
  const [confirmedPass, setConfirmedPass] = useState<{
    bookingId: string;
    bookingRef: string;
    spaceTitle: string;
    endTime: string;
    navUrl: string;
  } | null>(null);

  const fetchDiscovery = useCallback(
    async (opts?: {
      lat?: number;
      lng?: number;
      cityId?: string;
      cityName?: string;
      dest?: string;
      mins?: number;
      veh?: VehicleType | 'all';
      sort?: 'distance_asc' | 'price_asc' | 'price_desc';
      silent?: boolean;
    }) => {
      const targetLat = opts?.lat !== undefined ? opts.lat : coords?.lat;
      const targetLng = opts?.lng !== undefined ? opts.lng : coords?.lng;
      const targetCityId = opts?.cityId !== undefined ? opts.cityId : selectedCityId;
      const targetCityName = opts?.cityName !== undefined ? opts.cityName : selectedCityName;
      const targetDest = opts?.dest !== undefined ? opts.dest : destination;
      const targetMins = opts?.mins !== undefined ? opts.mins : durationMinutes;
      const targetVeh = opts?.veh !== undefined ? opts.veh : vehicleFilter;
      const targetSort = opts?.sort !== undefined ? opts.sort : sortBy;

      if (!opts?.silent) setLoading(true);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 10_000);
      try {
        const qs = new URLSearchParams();
        if (targetLat !== undefined && targetLng !== undefined) {
          qs.set('lat', String(targetLat));
          qs.set('lng', String(targetLng));
        }
        if (targetCityId) qs.set('cityId', targetCityId);
        if (targetCityName) qs.set('cityName', targetCityName);
        if (targetDest.trim()) qs.set('destination', targetDest.trim());
        qs.set('durationMinutes', String(targetMins));
        if (targetVeh !== 'all') qs.set('vehicleType', targetVeh);
        qs.set('sortBy', targetSort);

        const res = await fetch(`/api/quick-book/nearby?${qs.toString()}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const data = await res.json();
        if (data.success) {
          if (data.globalConfig) setGlobalConfig(data.globalConfig);
          setResults(data.results || []);
          setMatchedRadiusKm(data.matchedRadiusKm ?? null);
          setRadiusStepsTried(data.radiusStepsTried || []);
        }
      } catch {
        // Keep current results visible gracefully
      } finally {
        clearTimeout(timeoutId);
        if (!opts?.silent) setLoading(false);
      }
    },
    [coords, selectedCityId, selectedCityName, destination, durationMinutes, vehicleFilter, sortBy]
  );

  // Realtime availability updates across tabs / users
  useEffect(() => {
    return subscribePortalRealtimeEvents(() => {
      void fetchDiscovery({ silent: true });
    }, ['space', 'booking']);
  }, [fetchDiscovery]);

  // Live 1-second hold countdown inside checkout drawer
  useEffect(() => {
    if (!activeHold || !activeHold.expires_at) return;
    const tick = () => {
      const secs = Math.max(0, Math.floor((new Date(activeHold.expires_at).getTime() - Date.now()) / 1000));
      setHoldSecondsLeft(secs);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [activeHold]);

  async function handleRequestGps() {
    if (typeof window === 'undefined' || !navigator.geolocation) {
      setGpsStatus('denied');
      setGpsMessage('GPS is unavailable on this browser. Please select your city or destination below.');
      return;
    }

    setGpsStatus('detecting');
    setGpsMessage(null);

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const lat = Number(position.coords.latitude.toFixed(6));
        const lng = Number(position.coords.longitude.toFixed(6));
        setCoords({ lat, lng });
        setGpsStatus('granted');

        let detectedCityId = selectedCityId;
        let detectedCityName = selectedCityName;
        try {
          const revRes = await fetch(`/api/location/reverse-geocode?lat=${lat}&lng=${lng}`, { cache: 'no-store' });
          const revData = await revRes.json();
          if (revData?.matchedCity) {
            detectedCityId = revData.matchedCity.id;
            detectedCityName = revData.matchedCity.name;
            setSelectedCityId(detectedCityId);
            setSelectedCityName(detectedCityName);
          } else if (revData?.cityName) {
            setGpsMessage(`Detected near ${revData.cityName}. Showing verified spaces in your active city.`);
          }
        } catch {
          // Proceed directly with coordinates
        }

        await fetchDiscovery({
          lat,
          lng,
          cityId: detectedCityId,
          cityName: detectedCityName,
        });
      },
      (err) => {
        setGpsStatus('denied');
        setGpsMessage(
          err.code === 1
            ? 'Location permission denied. Select a city or type a destination below to continue.'
            : 'Unable to acquire GPS fix. Use city & destination search below.'
        );
      },
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60_000 }
    );
  }

  const lockHoldForCandidate = useCallback(
    async (opts: {
      candidate: QuickBookCandidateResult;
      durationMins: number;
      vehicleId?: string;
      vehiclePlate?: string;
      vehicleType?: VehicleType;
      idemKey?: string;
    }) => {
      setDrawerLoading(true);
      setDrawerError(null);
      const startIso = new Date().toISOString();
      const endIso = new Date(Date.now() + opts.durationMins * 60_000).toISOString();

      try {
        const res = await initiateQuickBookHoldAction({
          spaceId: opts.candidate.space.id,
          vehicleId: opts.vehicleId || undefined,
          vehiclePlate: !opts.vehicleId && opts.vehiclePlate ? opts.vehiclePlate.trim().toUpperCase() : undefined,
          vehicleType: !opts.vehicleId ? opts.vehicleType : undefined,
          startTime: startIso,
          endTime: endIso,
          idempotencyKey: opts.idemKey || `qb_${opts.candidate.space.id}_${Date.now()}`,
        });

        setDrawerLoading(false);

        if (res.error || !res.hold || !res.bookingId) {
          setDrawerError(res.error || 'Could not hold this space. Please try another nearby option.');
          void fetchDiscovery({ silent: true });
          return;
        }

        setActiveHold(res.hold);
        setHoldBookingId(res.bookingId);
        setHoldBookingRef(res.bookingRef || null);
        if (res.pricing) setHoldPricing(res.pricing);
      } catch (err: any) {
        if (recoverFromStaleServerAction(err)) return;
        setDrawerLoading(false);
        setDrawerError(err?.message || 'Unable to lock spot right now. Please try again.');
      }
    },
    [fetchDiscovery]
  );

  // OTP resend timer
  const isAuthCoolingDown = authCooldown > 0;
  useEffect(() => {
    if (!isAuthCoolingDown) return;
    const t = setInterval(() => setAuthCooldown((c) => (c <= 1 ? 0 : c - 1)), 1000);
    return () => clearInterval(t);
  }, [isAuthCoolingDown]);

  // Restore any pending Quick Book reservation automatically upon returning logged-in from /login or /register
  useEffect(() => {
    if (isNonCustomerSignedIn) {
      clearPendingBookingIntents();
      return;
    }
    if (!currentUser) return;
    const pending = consumePendingQuickBookIntent();
    if (!pending) return;

    const match = results.find((r) => r.space.id === pending.spaceId);
    if (!match) return;

    setDurationMinutes(pending.durationMinutes);
    setSelectedCandidate(match);
    setActiveHold(null);
    setHoldBookingId(null);
    setHoldBookingRef(null);
    setHoldPricing(match.quotedPricing);
    setPolicyAccepted(false);
    setDrawerError(null);
    setConfirmedPass(null);
    const restoredIdemKey = pending.idempotencyKey || `qb_${match.space.id}_${Date.now()}`;
    setIdempotencyKey(restoredIdemKey);

    if (pending.vehiclePlate) {
      setNewVehiclePlate(pending.vehiclePlate);
      if (pending.vehicleType) setNewVehicleType(pending.vehicleType);
      setSelectedVehicleId('');
    }

    const effectiveVehicleId = pending.vehiclePlate
      ? undefined
      : pending.vehicleId || vehicles.find((v) => v.is_default)?.id || vehicles[0]?.id;

    if (effectiveVehicleId || pending.vehiclePlate) {
      void lockHoldForCandidate({
        candidate: match,
        durationMins: pending.durationMinutes,
        vehicleId: effectiveVehicleId,
        vehiclePlate: pending.vehiclePlate,
        vehicleType: pending.vehicleType || newVehicleType,
        idemKey: restoredIdemKey,
      });
    }
  }, [currentUser, results, vehicles, newVehicleType, lockHoldForCandidate]);

  function openCheckoutDrawer(candidate: QuickBookCandidateResult) {
    if (isNonCustomerSignedIn) {
      clearPendingBookingIntents();
      setTopRoleWarning(
        viewerRole === 'provider'
          ? 'You are signed in as a Parking Owner (Host). Parking Owners cannot book parking or open the Driver Quick Book panel.'
          : 'Staff / Admin accounts cannot book parking from the Driver Quick Book panel.'
      );
      return;
    }
    setTopRoleWarning(null);
    setSelectedCandidate(candidate);
    setActiveHold(null);
    setHoldBookingId(null);
    setHoldBookingRef(null);
    setHoldPricing(candidate.quotedPricing);
    setHoldSecondsLeft(0);
    setPolicyAccepted(false);
    setDrawerError(null);
    setDrawerRoleWarning(null);
    setConfirmedPass(null);
    setAuthOtp('');
    setAuthOtpSent(false);
    setAuthDevOtp(null);
    setIdempotencyKey(`qb_${candidate.space.id}_${Date.now()}`);
  }

  async function releaseCurrentHoldIfNeeded() {
    if (activeHold?.id) {
      try {
        await fetch(`/api/quick-book/holds/${activeHold.id}`, { method: 'DELETE' });
      } catch {
        // Non-blocking
      }
    }
    setSelectedCandidate(null);
    setActiveHold(null);
    setHoldBookingId(null);
    setHoldBookingRef(null);
    setDrawerError(null);
  }

  async function handleInlineEmailLoginAndReserve() {
    if (!selectedCandidate) return;
    if (!authEmail.trim() || !authPassword) {
      setDrawerError('Please enter your email address and password, or create a free account.');
      return;
    }

    setAuthLoading(true);
    setDrawerError(null);
    setDrawerRoleWarning(null);
    try {
      const fd = new FormData();
      fd.append('email', authEmail.trim());
      fd.append('password', authPassword);
      fd.append('portalContext', 'customer_booking');
      const res = await loginAction(fd);

      if (res?.error || !res?.success || res?.role !== 'customer') {
        setAuthLoading(false);
        const resAny = res as any;
        if (resAny?.code?.startsWith('ROLE_MISMATCH') || (res?.role && res.role !== 'customer')) {
          clearPendingBookingIntents();
          setAuthPassword('');
          setDrawerRoleWarning({
            title: resAny?.title || 'Parking Owner / Staff Account Cannot Book',
            message:
              res?.error ||
              'Only Driver / Customer accounts can reserve Quick Book spots. Please sign in with a Driver account.',
            expectedPortalPath: resAny?.expectedPortalPath || getPortalHomePath(res?.role),
            expectedPortalLabel:
              resAny?.expectedPortalLabel || (res?.role === 'provider' ? 'Host Portal' : 'Admin Console'),
          });
          return;
        }
        setDrawerError(res?.error || 'Invalid email or password.');
        return;
      }

      const mem = await getCustomerMemoryAction();
      if (!mem.isAuthenticated || !mem.profile || mem.profile.role !== 'customer') {
        setAuthLoading(false);
        setDrawerRoleWarning({
          title: 'Driver Account Required',
          message:
            'Only Driver / Customer accounts can reserve Quick Book spots. Please sign in with a Driver account.',
          expectedPortalPath: getPortalHomePath(mem.profile?.role),
          expectedPortalLabel: mem.profile?.role === 'provider' ? 'Host Portal' : 'Admin Console',
        });
        return;
      }
      const loadedVehicles = mem.vehicles || [];
      setVehicles(loadedVehicles);
      setCurrentUser({
        id: mem.profile.id,
        fullName: mem.profile.full_name || 'Verified Driver',
        phone: mem.profile.phone || '',
        email: mem.profile.email || authEmail.trim(),
      });

      const defaultVehId = loadedVehicles.find((v) => v.is_default)?.id || loadedVehicles[0]?.id || '';
      const resolvedVehId = newVehiclePlate.trim() ? '' : selectedVehicleId || defaultVehId;
      if (resolvedVehId && !selectedVehicleId) {
        setSelectedVehicleId(resolvedVehId);
      }

      setAuthLoading(false);

      if (resolvedVehId || newVehiclePlate.trim()) {
        await lockHoldForCandidate({
          candidate: selectedCandidate,
          durationMins: durationMinutes,
          vehicleId: resolvedVehId || undefined,
          vehiclePlate: newVehiclePlate.trim() || undefined,
          vehicleType: newVehicleType,
          idemKey: idempotencyKey,
        });
      }
    } catch (err: any) {
      if (recoverFromStaleServerAction(err)) return;
      setAuthLoading(false);
      setDrawerError(err?.message || 'Sign in failed unexpectedly. Please try again.');
    }
  }

  async function handleInlineSendOtp() {
    const cleanPhone = authPhone.replace(/\D/g, '').slice(-10);
    if (!/^[6-9]\d{9}$/.test(cleanPhone)) {
      setDrawerError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    setAuthLoading(true);
    setDrawerError(null);
    try {
      const res = await sendOtpAction(cleanPhone);
      setAuthLoading(false);
      if (res.error) {
        setDrawerError(res.error);
        if (res.cooldownSeconds) setAuthCooldown(res.cooldownSeconds);
        return;
      }
      setAuthOtpSent(true);
      setAuthCooldown(res.cooldownSeconds || 60);
      setAuthDevOtp(res.devCode || null);
    } catch (err: any) {
      if (recoverFromStaleServerAction(err)) return;
      setAuthLoading(false);
      setDrawerError(err?.message || 'Unable to send verification code.');
    }
  }

  async function handleInlineVerifyAndReserve() {
    if (!selectedCandidate) return;
    const cleanPhone = authPhone.replace(/\D/g, '').slice(-10);
    if (!/^\d{6}$/.test(authOtp.trim())) {
      setDrawerError('Please enter the 6-digit verification code.');
      return;
    }

    setAuthLoading(true);
    setDrawerError(null);
    setDrawerRoleWarning(null);
    try {
      const res = await verifyOtpAction({
        phone: cleanPhone,
        otp: authOtp.trim(),
        portalContext: 'customer_booking',
      });
      if (res.error || !res.success || !res.profile) {
        setAuthLoading(false);
        const resAny = res as any;
        if (resAny?.code?.startsWith('ROLE_MISMATCH')) {
          clearPendingBookingIntents();
          setAuthOtp('');
          setDrawerRoleWarning({
            title: resAny.title || 'Parking Owner / Staff Account Cannot Book',
            message: res.error || 'Only Driver / Customer accounts can book parking.',
            expectedPortalPath: resAny.expectedPortalPath || '/host',
            expectedPortalLabel: resAny.expectedPortalLabel || 'Host Portal',
          });
          return;
        }
        setDrawerError(res.error || 'Verification failed. Please check the code.');
        return;
      }
      if (res.profile.role !== 'customer') {
        clearPendingBookingIntents();
        setAuthLoading(false);
        setAuthOtp('');
        setDrawerRoleWarning({
          title: 'Parking Owner / Staff Account Cannot Book',
          message:
            'Only Driver / Customer accounts can reserve Quick Book spots. Please sign in with a Driver account.',
          expectedPortalPath: getPortalHomePath(res.profile.role),
          expectedPortalLabel: res.profile.role === 'provider' ? 'Host Portal' : 'Admin Console',
        });
        return;
      }

      const mem = await getCustomerMemoryAction();
      const loadedVehicles = mem.vehicles || [];
      setVehicles(loadedVehicles);
      const verifiedUser = {
        id: res.profile.id,
        fullName: res.profile.full_name || 'Verified Driver',
        phone: res.profile.phone || cleanPhone,
        email: res.profile.email || '',
      };
      setCurrentUser(verifiedUser);

      const defaultVehId = loadedVehicles.find((v) => v.is_default)?.id || loadedVehicles[0]?.id || '';
      const resolvedVehId = newVehiclePlate.trim() ? '' : selectedVehicleId || defaultVehId;
      if (resolvedVehId && !selectedVehicleId) {
        setSelectedVehicleId(resolvedVehId);
      }

      setAuthLoading(false);

      // Immediately lock the spot with zero extra navigation or second attempt needed
      if (resolvedVehId || newVehiclePlate.trim()) {
        await lockHoldForCandidate({
          candidate: selectedCandidate,
          durationMins: durationMinutes,
          vehicleId: resolvedVehId || undefined,
          vehiclePlate: newVehiclePlate.trim() || undefined,
          vehicleType: newVehicleType,
          idemKey: idempotencyKey,
        });
      }
    } catch (err: any) {
      if (recoverFromStaleServerAction(err)) return;
      setAuthLoading(false);
      setDrawerError(err?.message || 'Verification failed unexpectedly. Please try again.');
    }
  }

  async function handleLockHold() {
    if (!selectedCandidate) return;
    if (isNonCustomerSignedIn) {
      setDrawerError('Only Driver / Customer accounts can reserve Quick Book parking spots.');
      return;
    }
    if (!currentUser) {
      if (authOtpSent && /^\d{6}$/.test(authOtp.trim())) {
        await handleInlineVerifyAndReserve();
      } else {
        setDrawerError('Verify your mobile number above to immediately reserve this parking space.');
      }
      return;
    }

    if (!selectedVehicleId && !newVehiclePlate.trim()) {
      setDrawerError('Please select a saved vehicle or enter your registration plate number.');
      return;
    }

    await lockHoldForCandidate({
      candidate: selectedCandidate,
      durationMins: durationMinutes,
      vehicleId: selectedVehicleId || undefined,
      vehiclePlate: !selectedVehicleId ? newVehiclePlate.trim().toUpperCase() : undefined,
      vehicleType: !selectedVehicleId ? newVehicleType : undefined,
      idemKey: idempotencyKey,
    });
  }

  async function handlePayAndConfirm() {
    if (!selectedCandidate || !holdBookingId || !activeHold) return;
    if (holdSecondsLeft <= 0) {
      setDrawerError('Your 5-minute hold expired. Click Re-check & Lock Again to verify live availability.');
      return;
    }
    if (!policyAccepted) {
      setDrawerError('Please confirm the cancellation & overstay policy before paying.');
      return;
    }

    setDrawerLoading(true);
    setDrawerError(null);

    const policyRes = await acceptCancellationPolicyAction({
      bookingId: holdBookingId,
      policyId: activePolicy?.id || '00000000-0000-4000-a000-000000000100',
      policyVersion: activePolicy?.policy_version || 'v1.0.0',
      accepted: true,
      checkoutSessionRef: activeHold.id,
      bookingSnapshot: {
        source: 'quick_book',
        durationMinutes,
        totalAmount: holdPricing?.totalAmount,
      },
    });
    if ((policyRes as any)?.error) {
      setDrawerLoading(false);
      setDrawerError((policyRes as any).error);
      return;
    }

    const orderRes = await createQuickBookPaymentOrderAction({ bookingId: holdBookingId });
    if ((orderRes as any).error || !(orderRes as any).razorpayConfigured || !(orderRes as any).order) {
      setDrawerLoading(false);
      setDrawerError(
        (orderRes as any).error ||
          'Payment gateway keys are not configured on this server. Your 5-minute hold remains locked safely.'
      );
      return;
    }

    const sdkReady = await loadRazorpayCheckoutScript();
    if (!sdkReady || !(window as any).Razorpay) {
      setDrawerLoading(false);
      setDrawerError('Could not load Razorpay checkout SDK. Check your connection and retry.');
      return;
    }

    const order = (orderRes as any).order;
    const keyId = (orderRes as any).keyId;
    const navUrl = generateGoogleMapsDirectionUrl({
      latitude: selectedCandidate.space.property?.latitude,
      longitude: selectedCandidate.space.property?.longitude,
      address: selectedCandidate.space.property?.address_line1,
      area: selectedCandidate.space.property?.area,
      city: selectedCandidate.space.property?.city,
      postal_code: selectedCandidate.space.property?.postal_code,
      customUrl: selectedCandidate.space.google_maps_link || selectedCandidate.space.property?.google_maps_link,
    });

    const options = {
      key: keyId,
      amount: order.amount,
      currency: order.currency || 'INR',
      name: 'ParkBnB Quick Book',
      description: `${selectedCandidate.space.title} (${formatDurationLabel(durationMinutes)})`,
      order_id: order.id,
      prefill: {
        name: currentUser?.fullName || '',
        email: currentUser?.email || '',
        contact: currentUser?.phone || '',
      },
      theme: { color: '#0F3D34' },
      modal: {
        ondismiss: () => {
          setDrawerLoading(false);
          setDrawerError('Payment window closed before completion. Your spot hold remains active until the timer ends.');
        },
      },
      handler: async (response: {
        razorpay_payment_id: string;
        razorpay_order_id: string;
        razorpay_signature: string;
      }) => {
        const confirmRes = await confirmQuickBookPaymentAction({
          bookingId: holdBookingId,
          paymentId: response.razorpay_payment_id,
          orderId: response.razorpay_order_id,
          signature: response.razorpay_signature,
          method: 'razorpay',
        });

        setDrawerLoading(false);
        if ((confirmRes as any).error) {
          setDrawerError((confirmRes as any).error);
          return;
        }

        const resolvedBookingId = (confirmRes as any)?.booking?.id || holdBookingId;
        const resolvedBookingRef =
          (confirmRes as any)?.booking?.booking_reference || holdBookingRef || 'PKB-QUICK';

        setConfirmedPass({
          bookingId: resolvedBookingId,
          bookingRef: resolvedBookingRef,
          spaceTitle: selectedCandidate.space.title,
          endTime: activeHold.end_time,
          navUrl,
        });
        void fetchDiscovery({ silent: true });
      },
    };

    const rzp = new (window as any).Razorpay(options);
    rzp.on('payment.failed', async (failureResp: { error?: { description?: string; reason?: string } }) => {
      const reason =
        failureResp?.error?.description ||
        failureResp?.error?.reason ||
        'Payment declined on Razorpay gateway';
      if (activeHold?.id) {
        try {
          await fetch(`/api/quick-book/holds/${activeHold.id}`, { method: 'DELETE' });
        } catch {
          // Non-blocking cleanup
        }
      }
      setDrawerLoading(false);
      setActiveHold(null);
      setHoldBookingId(null);
      setHoldBookingRef(null);
      setDrawerError(`Payment failed: ${reason}. No booking was confirmed and the hold has been released.`);
      void fetchDiscovery({ silent: true });
    });
    rzp.open();
  }

  const allowedDurations: number[] = globalConfig.allowedDurations?.length
    ? globalConfig.allowedDurations
    : [30, 60, 120, 180, 240];

  return (
    <div className="min-h-screen bg-background pb-28 sm:pb-14">
      {/* Compact Hero / Mode Switcher Header */}
      <section className="hero-architectural-bg border-b border-border px-4 sm:px-6 lg:px-8 pt-6 pb-8">
        <div className="max-w-6xl mx-auto space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-primary text-[11px] font-bold uppercase tracking-wider">
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                <span>Instant Park Now • {globalConfig.defaultHoldMinutes || 5}-Min Atomic Hold</span>
              </div>
              <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight text-foreground">
                Quick Book — Park Right Now
              </h1>
              <p className="text-xs sm:text-sm text-muted-foreground max-w-2xl">
                Find verified parking available immediately around you. Instant arrival pricing with automatic multi-radius discovery ({radiusStepsTried.length ? radiusStepsTried.join(' → ') : '1 → 2 → 3 → 5'} km).
              </p>
            </div>

            <div className="flex items-center gap-2 bg-white p-1.5 rounded-card border border-border shadow-xs self-start sm:self-center">
              <span className="px-3 py-2 rounded-control bg-primary text-white text-xs font-bold flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5" />
                <span>Quick Book</span>
              </span>
              <Link
                href="/search"
                className="px-3 py-2 rounded-control text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-surface-muted transition-colors flex items-center gap-1.5"
              >
                <Calendar className="w-3.5 h-3.5" />
                <span>Schedule Parking</span>
              </Link>
            </div>
          </div>

          {!globalConfig.quickBookEnabled && (
            <div className="p-4 rounded-card bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" />
              <span>
                Quick Book instant reservations are currently paused by ParkBnB Operations. You can still reserve future slots via{' '}
                <Link href="/search" className="underline font-bold">
                  Schedule Parking
                </Link>.
              </span>
            </div>
          )}

          {/* Location + Duration + Filters Card */}
          <div className="bg-surface rounded-card border border-border p-4 sm:p-5 shadow-sm space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              {/* GPS Button */}
              <div className="md:col-span-3">
                <button
                  type="button"
                  onClick={handleRequestGps}
                  disabled={gpsStatus === 'detecting'}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-control text-xs font-bold flex items-center justify-center gap-2 border transition-colors ${
                    gpsStatus === 'granted'
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-primary text-white border-primary hover:bg-primary-hover'
                  }`}
                >
                  {gpsStatus === 'detecting' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Navigation className="w-4 h-4" />
                  )}
                  <span>
                    {gpsStatus === 'detecting'
                      ? 'Locating GPS...'
                      : gpsStatus === 'granted'
                        ? 'GPS Active (Update)'
                        : 'Use My GPS Location'}
                  </span>
                </button>
              </div>

              {/* City Selector */}
              <div className="md:col-span-3">
                <select
                  aria-label="City"
                  value={selectedCityId}
                  onChange={(e) => {
                    const id = e.target.value;
                    const cityObj = activeCities.find((c) => c.id === id);
                    setSelectedCityId(id);
                    setSelectedCityName(cityObj?.name || '');
                    setCoords(null);
                    setGpsStatus('idle');
                    void fetchDiscovery({
                      lat: undefined,
                      lng: undefined,
                      cityId: id,
                      cityName: cityObj?.name || '',
                    });
                  }}
                  className="w-full min-h-[44px] px-3 py-2 text-xs font-semibold bg-surface-muted border border-border rounded-control text-foreground"
                >
                  {activeCities.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}{c.state?.name ? `, ${c.state.name}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Destination / Area Filter */}
              <div className="md:col-span-4 relative">
                <MapPin className="w-4 h-4 text-primary absolute left-3 top-3.5 pointer-events-none" />
                <input
                  type="text"
                  enterKeyHint="search"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void fetchDiscovery();
                    }
                  }}
                  placeholder={`Area, street or hub in ${selectedCityName || 'city'}...`}
                  className="w-full min-h-[44px] pl-9 pr-9 py-2 text-xs bg-surface-muted border border-border rounded-control text-foreground"
                />
                {destination && (
                  <button
                    type="button"
                    aria-label="Clear area search"
                    onClick={() => {
                      setDestination('');
                      void fetchDiscovery({ dest: '' });
                    }}
                    className="absolute right-2.5 top-3 p-0.5 rounded-full text-muted-foreground hover:text-foreground hover:bg-border/60 transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="md:col-span-2">
                <button
                  type="button"
                  onClick={() => void fetchDiscovery()}
                  disabled={loading}
                  className="w-full min-h-[44px] px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-control transition-colors flex items-center justify-center gap-1.5"
                >
                  {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  <span>Search</span>
                </button>
              </div>
            </div>

            {gpsMessage && (
              <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-control px-3 py-2 flex items-center gap-2">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{gpsMessage}</span>
              </div>
            )}

            {/* Duration Pills + Vehicle Filter + Sort + View Mode */}
            <div className="pt-2 border-t border-border/70 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1 mr-1">
                  <Clock className="w-3.5 h-3.5 text-primary" />
                  Park For:
                </span>
                {allowedDurations.map((mins: number) => {
                  const active = durationMinutes === mins;
                  return (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => {
                        setDurationMinutes(mins);
                        void fetchDiscovery({ mins });
                      }}
                      className={`px-3 py-1.5 rounded-full text-xs font-bold transition-colors ${
                        active
                          ? 'bg-primary text-white shadow-xs'
                          : 'bg-surface-muted text-foreground hover:bg-primary-soft hover:text-primary'
                      }`}
                    >
                      {formatDurationLabel(mins)}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Vehicle filter"
                  value={vehicleFilter}
                  onChange={(e) => {
                    const veh = e.target.value as VehicleType | 'all';
                    setVehicleFilter(veh);
                    void fetchDiscovery({ veh });
                  }}
                  className="px-2.5 py-1.5 rounded-control text-xs bg-surface-muted border border-border text-foreground font-medium"
                >
                  {VEHICLE_FILTER_OPTIONS.map((v) => (
                    <option key={v.value} value={v.value}>
                      {v.label}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Sort results"
                  value={sortBy}
                  onChange={(e) => {
                    const s = e.target.value as 'distance_asc' | 'price_asc' | 'price_desc';
                    setSortBy(s);
                    void fetchDiscovery({ sort: s });
                  }}
                  className="px-2.5 py-1.5 rounded-control text-xs bg-surface-muted border border-border text-foreground font-medium"
                >
                  <option value="distance_asc">Nearest First</option>
                  <option value="price_asc">Lowest Price</option>
                  <option value="price_desc">Highest Price</option>
                </select>

                <div className="inline-flex rounded-control border border-border bg-surface-muted p-0.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('list')}
                    className={`px-2.5 py-1 rounded text-xs font-bold flex items-center gap-1 ${
                      viewMode === 'list' ? 'bg-surface text-foreground shadow-xs' : 'text-muted-foreground'
                    }`}
                  >
                    <List className="w-3.5 h-3.5" />
                    <span>List</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('map')}
                    className={`px-2.5 py-1 rounded text-xs font-bold flex items-center gap-1 ${
                      viewMode === 'map' ? 'bg-surface text-foreground shadow-xs' : 'text-muted-foreground'
                    }`}
                  >
                    <MapIcon className="w-3.5 h-3.5" />
                    <span>Map</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Main Discovery Results */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 space-y-4">
        {(isNonCustomerSignedIn || topRoleWarning) && (
          <div className="p-4 rounded-card bg-amber-50 border-2 border-amber-300 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-xs">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <div className="font-extrabold">
                  {viewerRole === 'provider'
                    ? 'Signed in as Parking Owner (Host) — Booking Disabled'
                    : 'Staff / Admin Account — Booking Disabled'}
                </div>
                <p className="text-[11px] text-amber-900">
                  {topRoleWarning ||
                    (viewerRole === 'provider'
                      ? 'Parking Owners cannot reserve Quick Book parking from the Driver panel. Please sign in with a Driver / Customer account to book.'
                      : 'Staff / Admin accounts cannot reserve Quick Book parking from the Driver panel.')}
                </p>
              </div>
            </div>
            <Link
              href={getPortalHomePath(viewerRole)}
              className="px-3.5 py-2 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control shrink-0 text-center"
            >
              Open {viewerRole === 'provider' ? 'Host Portal' : 'Admin Console'} &rarr;
            </Link>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <span className="font-bold text-foreground">
              {results.length} {results.length === 1 ? 'parking location' : 'parking locations'} found
            </span>
            {selectedCityName && (
              <span className="px-2 py-0.5 rounded-full bg-surface-muted border border-border font-medium">
                {selectedCityName}
              </span>
            )}
            {matchedRadiusKm !== null && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
                Within {matchedRadiusKm} km radius
              </span>
            )}
          </div>
          <span className="text-[11px]">
            Instant start • {formatDurationLabel(durationMinutes)} prorated pricing • ₹0 convenience fee
          </span>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="bg-surface border border-border rounded-card p-5 space-y-3 animate-pulse">
                <div className="h-4 bg-surface-muted rounded w-2/3" />
                <div className="h-3 bg-surface-muted rounded w-1/2" />
                <div className="h-10 bg-surface-muted rounded w-full mt-4" />
              </div>
            ))}
          </div>
        ) : results.length === 0 ? (
          <div className="bg-surface border border-border rounded-card p-10 text-center space-y-3">
            <div className="w-12 h-12 rounded-full bg-surface-muted text-muted-foreground mx-auto flex items-center justify-center">
              <MapPin className="w-6 h-6" />
            </div>
            <h2 className="text-base font-bold text-foreground">
              No Quick Book parking spaces available right now
            </h2>
            <p className="text-xs text-muted-foreground max-w-md mx-auto">
              We checked across {radiusStepsTried.length ? radiusStepsTried.join(', ') + ' km radii' : 'verified city hubs'} in {selectedCityName || 'this city'}. Try changing duration or schedule for later.
            </p>
            <div className="flex items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setDestination('');
                  setVehicleFilter('all');
                  void fetchDiscovery({ dest: '', veh: 'all' });
                }}
                className="px-4 py-2 bg-surface-muted hover:bg-border text-foreground text-xs font-bold rounded-control"
              >
                Reset Filters
              </button>
              <Link
                href="/search"
                className="px-4 py-2 bg-primary text-white text-xs font-bold rounded-control flex items-center gap-1.5"
              >
                <span>Try Scheduled Search</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>
        ) : viewMode === 'map' ? (
          <div className="bg-surface border border-border rounded-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
              <div>
                <h2 className="text-sm font-bold text-foreground flex items-center gap-1.5">
                  <MapIcon className="w-4 h-4 text-primary" />
                  <span>Verified GPS Coordinates &amp; Navigation Pins</span>
                </h2>
                <p className="text-[11px] text-muted-foreground">
                  Live coordinates from ParkBnB verified property records. Open any pin directly in Google Maps or reserve immediately.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className="text-xs font-bold text-primary hover:underline"
              >
                Back to Card List
              </button>
            </div>
            <div className="h-[380px] sm:h-[440px] w-full">
              <ParkingLeafletMap
                spaces={results.map((item) => ({
                  ...item.space,
                  distanceKm: item.distanceKm ?? undefined,
                  distanceText: item.distanceKm !== null ? `${item.distanceKm} km` : undefined,
                }))}
                availabilityMap={Object.fromEntries(
                  results.map((item) => [item.space.id, item.availabilityBadge === 'available_now'])
                )}
                selectedSpaceId={selectedCandidate?.space.id || null}
                customerCoords={coords}
                fallbackCenter={(() => {
                  if (coords) return coords;
                  const cityMatch = activeCities.find(
                    (c) => c.id === selectedCityId || c.name.toLowerCase() === (selectedCityName || '').toLowerCase()
                  );
                  if (cityMatch && cityMatch.latitude && cityMatch.longitude) {
                    return { lat: cityMatch.latitude, lng: cityMatch.longitude };
                  }
                  const staticMatch = INDIAN_CITIES.find(
                    (c) => c.name.toLowerCase() === (selectedCityName || '').toLowerCase()
                  );
                  return staticMatch
                    ? { lat: staticMatch.lat, lng: staticMatch.lng }
                    : { lat: 23.0225, lng: 72.5714 };
                })()}
                buildDetailHref={(spaceId) => `/parking/${spaceId}`}
                isNonCustomerSignedIn={isNonCustomerSignedIn}
                onNavigate={(href) => router.push(href)}
                visible={viewMode === 'map'}
                headerTitle={selectedCityName ? `${selectedCityName} Quick-Book Live Map` : 'Quick-Book Live Map'}
                headerBadge={`${results.length} Spot${results.length === 1 ? '' : 's'}`}
                minHeightClass="min-h-[380px]"
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {results.map((item) => {
                const mapsUrl = generateGoogleMapsDirectionUrl({
                  latitude: item.space.property?.latitude,
                  longitude: item.space.property?.longitude,
                  address: item.space.property?.address_line1,
                  area: item.space.property?.area,
                  city: item.space.property?.city,
                  postal_code: item.space.property?.postal_code,
                  customUrl: item.space.google_maps_link || item.space.property?.google_maps_link,
                });
                const isAvail = item.availabilityBadge === 'available_now';
                return (
                  <div
                    key={item.space.id}
                    className="p-4 rounded-card border border-border bg-surface-muted/50 flex items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm text-foreground truncate">{item.space.title}</span>
                        {item.distanceKm !== null && (
                          <span className="text-[11px] font-bold text-primary shrink-0">{item.distanceKm} km</span>
                        )}
                      </div>
                      <p className="text-[11px] text-muted-foreground truncate">
                        {item.space.property?.area}, {item.space.property?.city} • ₹{Number(item.quotedPricing?.totalAmount || 0).toFixed(0)} total
                      </p>
                      <div className="flex items-center gap-3 pt-1">
                        <a
                          href={mapsUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-700 hover:underline"
                        >
                          <span>Navigate in Maps</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                        <Link
                          href={`/parking/${item.space.id}`}
                          className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
                        >
                          Full Details
                        </Link>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={isNonCustomerSignedIn || !isAvail}
                      onClick={() => openCheckoutDrawer(item)}
                      className={`px-3.5 py-2 rounded-control text-xs font-bold shrink-0 ${
                        isNonCustomerSignedIn
                          ? 'bg-amber-100 text-amber-900 border border-amber-300 cursor-not-allowed'
                          : isAvail
                            ? 'bg-primary hover:bg-primary-hover text-white'
                            : 'bg-slate-200 text-slate-500 cursor-not-allowed'
                      }`}
                    >
                      {isNonCustomerSignedIn ? 'Driver Only' : isAvail ? 'Park Now' : 'Held / Full'}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {results.map((item) => {
              const isAvailable = item.availabilityBadge === 'available_now';
              const isHeld = item.availabilityBadge === 'temporarily_held';
              return (
                <div
                  key={item.space.id}
                  className={`bg-surface rounded-card border p-5 flex flex-col justify-between gap-4 transition-all ${
                    isAvailable
                      ? 'border-border hover:border-primary/50 hover:shadow-md'
                      : 'border-border/70 opacity-85'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                          {isAvailable && (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                              Available Now
                            </span>
                          )}
                          {isHeld && (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                              Temporarily Held
                            </span>
                          )}
                          {!isAvailable && !isHeld && (
                            <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200">
                              {item.availabilityBadge === 'check_availability' ? 'Check Schedule' : 'Unavailable'}
                            </span>
                          )}
                          {item.distanceKm !== null && (
                            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary-soft text-primary">
                              {item.distanceKm} km away
                            </span>
                          )}
                        </div>
                        <h3 className="text-base font-bold text-foreground leading-snug">
                          {item.space.title}
                        </h3>
                        <p className="text-xs text-muted-foreground flex items-center gap-1 mt-0.5">
                          <Building2 className="w-3.5 h-3.5 shrink-0 text-primary" />
                          <span className="truncate">
                            {item.space.property?.area || item.space.property?.address_line1}, {item.space.property?.city}
                          </span>
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-[11px] bg-surface-muted/70 p-2.5 rounded-control border border-border/60">
                      <div>
                        <span className="text-muted-foreground block">Capacity Open</span>
                        <span className="font-bold text-foreground">
                          {item.availableSpots} / {item.totalCapacity} slot(s)
                        </span>
                      </div>
                      <div className="text-right">
                        <span className="text-muted-foreground block">
                          {formatDurationLabel(item.quotedPricing?.durationMinutes || durationMinutes)} Est. Total
                        </span>
                        <span className="font-extrabold text-sm text-primary">
                          ₹{Number(item.quotedPricing?.totalAmount || 0).toFixed(0)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <ShieldCheck className="w-3.5 h-3.5 text-primary" />
                        Verified NOC
                      </span>
                      <span>•</span>
                      <span className="capitalize">{item.space.parking_type.replace(/_/g, ' ')}</span>
                      <span>•</span>
                      <span>₹{item.space.hourly_rate}/hr</span>
                    </div>

                    {!isAvailable && item.availabilityMessage && (
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded">
                        {item.availabilityMessage}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={isNonCustomerSignedIn || !isAvailable || !globalConfig.quickBookEnabled}
                      onClick={() => openCheckoutDrawer(item)}
                      className={`flex-1 min-h-[42px] px-3 py-2 rounded-control text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                        isNonCustomerSignedIn
                          ? 'bg-amber-100 text-amber-900 border border-amber-300 cursor-not-allowed'
                          : isAvailable && globalConfig.quickBookEnabled
                            ? 'bg-primary hover:bg-primary-hover text-white shadow-xs'
                            : 'bg-surface-muted text-muted-foreground cursor-not-allowed'
                      }`}
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>
                        {isNonCustomerSignedIn
                          ? 'Driver Account Only'
                          : isAvailable
                            ? 'Book Now'
                            : isHeld
                              ? 'Held'
                              : 'Unavailable'}
                      </span>
                    </button>
                    <Link
                      href={`/parking/${item.space.id}`}
                      className="min-h-[42px] px-3 py-2 rounded-control border border-border text-xs font-semibold text-foreground hover:bg-surface-muted flex items-center justify-center"
                    >
                      Details
                    </Link>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Streamlined Mobile-First Quick Book Checkout Drawer / Modal */}
      {selectedCandidate &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-[110] bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="bg-surface w-full sm:max-w-lg rounded-t-2xl sm:rounded-card border border-border shadow-2xl max-h-[88dvh] sm:max-h-[90dvh] flex flex-col overflow-hidden">
              <div className="px-5 pt-4 pb-3 sm:px-6 sm:pt-5 border-b border-border shrink-0 bg-surface">
                <div className="w-12 h-1 bg-border rounded-full mx-auto mb-3 sm:hidden" />
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-primary">
                      <Zap className="w-3.5 h-3.5 text-amber-500" />
                      <span>Quick Book Instant Checkout</span>
                    </div>
                    <h2 className="text-lg font-extrabold text-foreground mt-0.5 truncate">
                      {selectedCandidate.space.title}
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      {selectedCandidate.space.property?.area}, {selectedCandidate.space.property?.city} • {formatDurationLabel(durationMinutes)} starting now
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void releaseCurrentHoldIfNeeded()}
                    className="p-1.5 rounded-full hover:bg-surface-muted text-muted-foreground shrink-0"
                    aria-label="Close checkout"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              <div className="flex-1 min-h-0 overflow-y-auto px-5 pt-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-6 space-y-5">

            {confirmedPass ? (
              <div className="space-y-4 py-2">
                <div className="p-4 rounded-card bg-emerald-50 border border-emerald-200 text-emerald-950 space-y-2">
                  <div className="flex items-center gap-2 font-extrabold text-sm">
                    <CheckCircle2 className="w-5 h-5 text-emerald-600" />
                    <span>Quick Book Confirmed! Spot Ready Now.</span>
                  </div>
                  <p className="text-xs">
                    Reference: <strong className="font-mono">{confirmedPass.bookingRef}</strong>
                  </p>
                  <p className="text-xs">
                    Checkout by{' '}
                    <strong>
                      {new Date(confirmedPass.endTime).toLocaleTimeString('en-IN', {
                        timeZone: 'Asia/Kolkata',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      IST
                    </strong>
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row gap-2.5">
                  <a
                    href={confirmedPass.navUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-1 min-h-[44px] px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-control flex items-center justify-center gap-1.5"
                  >
                    <Navigation className="w-4 h-4" />
                    <span>Navigate to Parking</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  <button
                    type="button"
                    onClick={() => {
                      if (!confirmedPass?.bookingId) return;
                      if (typeof document !== 'undefined') {
                        document.body.style.overflow = '';
                        document.body.style.pointerEvents = '';
                      }
                      window.location.assign(`/account/bookings/${confirmedPass.bookingId}`);
                    }}
                    className="flex-1 min-h-[44px] px-4 py-2.5 bg-primary hover:bg-primary-hover text-white text-xs font-bold rounded-control flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span>Open Digital Pass</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Live 5-Min Hold Timer Banner */}
                {activeHold && (
                  <div
                    className={`p-3 rounded-control border flex items-center justify-between text-xs font-bold ${
                      holdSecondsLeft > 60
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : holdSecondsLeft > 0
                          ? 'bg-amber-50 border-amber-300 text-amber-900'
                          : 'bg-red-50 border-red-300 text-red-800'
                    }`}
                  >
                    <span className="flex items-center gap-1.5">
                      <Timer className="w-4 h-4" />
                      {holdSecondsLeft > 0 ? 'Spot locked for you:' : 'Hold expired — re-lock spot'}
                    </span>
                    <span className="font-mono text-sm">{formatCountdown(holdSecondsLeft)}</span>
                  </div>
                )}

                {drawerRoleWarning && (
                  <div className="p-3.5 rounded-control bg-amber-50 border-2 border-amber-400 text-amber-950 text-xs space-y-2 shadow-sm">
                    <div className="flex items-start gap-2 font-extrabold">
                      <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                      <span>{drawerRoleWarning.title}</span>
                    </div>
                    <p className="text-[11px] text-amber-900 leading-relaxed">
                      {drawerRoleWarning.message}
                    </p>
                    <div className="flex flex-wrap gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerRoleWarning(null);
                          setDrawerError(null);
                        }}
                        className="py-1.5 px-3 bg-white border border-amber-400 text-amber-950 font-semibold rounded-control text-[11px] hover:bg-amber-100"
                      >
                        Use Driver Account
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearPendingBookingIntents();
                          setSelectedCandidate(null);
                          router.push(
                            drawerRoleWarning.expectedPortalPath === '/admin' ? '/admin/login' : '/login'
                          );
                        }}
                        className="py-1.5 px-3 bg-primary text-white font-semibold rounded-control text-[11px] hover:bg-primary-hover"
                      >
                        Sign In to {drawerRoleWarning.expectedPortalLabel} &rarr;
                      </button>
                    </div>
                  </div>
                )}

                {drawerError && (
                  <div className="p-3 rounded-control bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{drawerError}</span>
                  </div>
                )}

                {/* Vehicle Selection */}
                {!activeHold && (
                  <div className="space-y-3">
                    <label className="block text-xs font-bold text-foreground">
                      <Car className="w-3.5 h-3.5 inline mr-1.5 text-primary" />
                      Select Vehicle for Gate Entry
                    </label>
                    {vehicles.length > 0 && (
                      <div className="grid grid-cols-1 gap-2">
                        {vehicles.map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => {
                              setSelectedVehicleId(v.id);
                              setNewVehiclePlate('');
                            }}
                            className={`p-3 rounded-control border text-left text-xs flex items-center justify-between ${
                              selectedVehicleId === v.id
                                ? 'border-primary bg-primary-soft/50 text-foreground font-bold'
                                : 'border-border bg-surface-muted text-muted-foreground'
                            }`}
                          >
                            <span className="font-mono">{v.registration_number}</span>
                            <span className="capitalize">{v.vehicle_type.replace(/_/g, ' ')}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="space-y-2 pt-1">
                      <span className="text-[11px] font-semibold text-muted-foreground block">
                        {vehicles.length > 0 ? 'Or enter another vehicle plate:' : 'Enter your vehicle number:'}
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="text"
                          value={newVehiclePlate}
                          onChange={(e) => {
                            setNewVehiclePlate(e.target.value.toUpperCase());
                            if (e.target.value.trim()) setSelectedVehicleId('');
                          }}
                          placeholder="e.g. GJ01AB1234"
                          className="px-3 py-2 text-xs font-mono uppercase bg-surface-muted border border-border rounded-control text-foreground"
                        />
                        <select
                          value={newVehicleType}
                          onChange={(e) => setNewVehicleType(e.target.value as VehicleType)}
                          className="px-2.5 py-2 text-xs bg-surface-muted border border-border rounded-control text-foreground"
                        >
                          <option value="car_hatchback">Hatchback</option>
                          <option value="car_sedan">Sedan</option>
                          <option value="car_suv">SUV</option>
                          <option value="two_wheeler">Two-Wheeler</option>
                          <option value="ev_four_wheeler">EV 4-Wheeler</option>
                        </select>
                      </div>
                    </div>
                  </div>
                )}

                {/* Authoritative Pricing Breakdown */}
                {holdPricing && (
                  <div className="p-4 rounded-card bg-surface-muted/80 border border-border space-y-2 text-xs">
                    <div className="font-bold text-foreground flex items-center justify-between">
                      <span>Price Breakdown ({formatDurationLabel(holdPricing.durationMinutes || durationMinutes)})</span>
                      <span className="text-[10px] font-mono text-muted-foreground uppercase">Server Quote</span>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>Parking Charge ({holdPricing.totalHours}h)</span>
                      <span>₹{Number(holdPricing.baseAmount).toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between text-muted-foreground">
                      <span>Platform Convenience Fee</span>
                      <span className="text-emerald-700 font-semibold">₹0.00</span>
                    </div>
                    <div className="flex justify-between font-extrabold text-sm text-foreground pt-2 border-t border-border">
                      <span>Total Payable</span>
                      <span className="text-primary">₹{Number(holdPricing.totalAmount).toFixed(2)}</span>
                    </div>
                  </div>
                )}

                {/* Policy Confirmation when Hold is Active */}
                {activeHold && (
                  <label className="flex items-start gap-2.5 p-3 rounded-control border border-border bg-surface-muted/40 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={policyAccepted}
                      onChange={(e) => setPolicyAccepted(e.target.checked)}
                      className="mt-0.5 rounded border-border text-primary"
                    />
                    <span className="text-muted-foreground leading-relaxed">
                      I accept ParkBnB&apos;s{' '}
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
                      , and acknowledge that checkout delays past the grace period incur overstay charges.
                    </span>
                  </label>
                )}

                {/* Inline Guest Sign-In (Email primary, Mobile OTP optional) */}
                {!activeHold && !currentUser && (
                  <div className="p-3.5 rounded-card bg-emerald-50/70 border border-emerald-200 space-y-3 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-emerald-950 flex items-center gap-1.5">
                        {guestAuthMode === 'email' ? (
                          <Mail className="w-4 h-4 text-primary" />
                        ) : (
                          <Smartphone className="w-4 h-4 text-primary" />
                        )}
                        <span>
                          {guestAuthMode === 'email'
                            ? 'Sign in with Email to Reserve'
                            : 'Verify Mobile OTP (Optional)'}
                        </span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setDrawerError(null);
                          setGuestAuthMode(guestAuthMode === 'email' ? 'otp' : 'email');
                        }}
                        className="text-[11px] font-semibold text-primary hover:underline shrink-0"
                      >
                        {guestAuthMode === 'email' ? 'Use Mobile OTP' : 'Use Email Sign In'}
                      </button>
                    </div>

                    {guestAuthMode === 'email' ? (
                      <div className="space-y-2.5">
                        <input
                          type="email"
                          value={authEmail}
                          onChange={(e) => setAuthEmail(e.target.value)}
                          placeholder="Email address (receipts & pass sent here)"
                          className="w-full px-3 py-1.5 text-xs bg-surface border border-border rounded-control text-foreground"
                        />
                        <input
                          type="password"
                          value={authPassword}
                          onChange={(e) => setAuthPassword(e.target.value)}
                          placeholder="Password"
                          className="w-full px-3 py-1.5 text-xs bg-surface border border-border rounded-control text-foreground"
                        />
                        <div className="flex items-center justify-between text-[11px] text-muted-foreground pt-0.5">
                          <span>New to ParkBnB?</span>
                          <button
                            type="button"
                            onClick={() => {
                              savePendingQuickBookIntent({
                                spaceId: selectedCandidate.space.id,
                                durationMinutes,
                                vehicleId: selectedVehicleId || undefined,
                                vehiclePlate: newVehiclePlate.trim().toUpperCase() || undefined,
                                vehicleType: newVehicleType,
                                idempotencyKey,
                              });
                              router.push('/register?redirect=/quick-book');
                            }}
                            className="font-bold text-primary hover:underline"
                          >
                            Create Free Email Account &rarr;
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="flex gap-2">
                          <div className="relative flex-1">
                            <span className="absolute left-2.5 top-2 text-xs font-mono font-bold text-muted-foreground">
                              +91
                            </span>
                            <input
                              type="tel"
                              value={authPhone}
                              onChange={(e) => setAuthPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                              placeholder="9876543210"
                              maxLength={10}
                              className="w-full pl-10 pr-2.5 py-1.5 text-xs font-mono bg-surface border border-border rounded-control text-foreground"
                            />
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleInlineSendOtp()}
                            disabled={authLoading || authPhone.replace(/\D/g, '').length < 10 || authCooldown > 0}
                            className="px-3 py-1.5 bg-primary hover:bg-primary-hover text-white font-bold rounded-control disabled:opacity-50 shrink-0"
                          >
                            {authCooldown > 0 ? `${authCooldown}s` : authOtpSent ? 'Resend' : 'Send OTP'}
                          </button>
                        </div>

                        {authOtpSent && (
                          <div className="space-y-2">
                            {authDevOtp && (
                              <div className="p-2 rounded bg-blue-50 border border-blue-200 text-blue-900 flex items-center justify-between font-mono text-[11px]">
                                <span>Dev Code: <strong>{authDevOtp}</strong></span>
                                <button
                                  type="button"
                                  onClick={() => setAuthOtp(authDevOtp)}
                                  className="underline font-bold"
                                >
                                  Auto-fill
                                </button>
                              </div>
                            )}
                            <input
                              type="text"
                              value={authOtp}
                              onChange={(e) => setAuthOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                              placeholder="Enter 6-digit OTP"
                              maxLength={6}
                              className="w-full text-center tracking-widest font-mono font-bold text-sm py-1.5 bg-surface border border-border rounded-control text-foreground"
                            />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {/* Drawer Action Buttons */}
                <div className="flex items-center gap-3 pt-1">
                  {!activeHold ? (
                    !currentUser ? (
                      guestAuthMode === 'email' ? (
                        <button
                          type="button"
                          disabled={authLoading || drawerLoading || !authEmail.trim() || !authPassword}
                          onClick={() => void handleInlineEmailLoginAndReserve()}
                          className="w-full min-h-[46px] px-4 py-3 bg-primary hover:bg-primary-hover text-white text-xs font-extrabold rounded-control shadow transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                        >
                          {authLoading || drawerLoading ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Lock className="w-4 h-4" />
                          )}
                          <span>Sign In &amp; Reserve Spot Now</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={authLoading || drawerLoading || !authOtpSent || authOtp.length < 6}
                          onClick={() => void handleInlineVerifyAndReserve()}
                          className="w-full min-h-[46px] px-4 py-3 bg-primary hover:bg-primary-hover text-white text-xs font-extrabold rounded-control shadow transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                        >
                          {authLoading || drawerLoading ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <Lock className="w-4 h-4" />
                          )}
                          <span>Verify OTP &amp; Reserve Spot Now</span>
                        </button>
                      )
                    ) : (
                      <button
                        type="button"
                        disabled={drawerLoading}
                        onClick={() => void handleLockHold()}
                        className="w-full min-h-[46px] px-4 py-3 bg-primary hover:bg-primary-hover text-white text-xs font-extrabold rounded-control shadow transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        {drawerLoading ? (
                          <Loader2 className="w-4 h-4 animate-spin" />
                        ) : (
                          <Lock className="w-4 h-4" />
                        )}
                        <span>
                          {`Lock Spot for ${globalConfig.defaultHoldMinutes || 5} Mins & Review Total`}
                        </span>
                      </button>
                    )
                  ) : holdSecondsLeft <= 0 ? (
                    <button
                      type="button"
                      disabled={drawerLoading}
                      onClick={() => void handleLockHold()}
                      className="w-full min-h-[46px] px-4 py-3 bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold rounded-control flex items-center justify-center gap-2"
                    >
                      <span>Hold Expired — Re-check &amp; Lock Again</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={drawerLoading || !policyAccepted}
                      onClick={() => void handlePayAndConfirm()}
                      className="w-full min-h-[46px] px-4 py-3 bg-primary hover:bg-primary-hover text-white text-xs font-extrabold rounded-control shadow transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
                    >
                      {drawerLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <CreditCard className="w-4 h-4" />
                      )}
                      <span>
                        Pay ₹{Number(holdPricing?.totalAmount || 0).toFixed(2)} &amp; Confirm Park Now
                      </span>
                    </button>
                  )}
                </div>
              </>
            )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
