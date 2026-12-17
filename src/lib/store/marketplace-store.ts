import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  evaluateCheckInWindow,
  isUncheckedInExpiredBooking,
} from '@/lib/booking/check-in-window';
import { isBookingPaymentConfirmed } from '@/lib/booking/payment-visibility';
import {
  Profile,
  ProviderProfile,
  Property,
  ParkingSpace,
  CustomerVehicle,
  Booking,
  BookingHold,
  FinancialLedgerEntry,
  Review,
  SupportTicket,
  UserRole,
  VerificationStatus,
  BookingStatus,
  VehicleType,
  AuditLogEntry,
  CustomerDataAccessLog,
  PlatformSettings,
  InAppNotification,
  AvailabilityBlock,
  RefundRecord,
  ReviewResponse,
  Country,
  State,
  City,
  Locality,
  WeeklyScheduleRule,
  AvailabilityAuditLog,
  HowItWorksGuide,
  BookingExtension,
  BookingCheckoutEvent,
  BookingStatusHistoryEntry,
  NotificationEvent,
  OccupancyConfirmation,
  NotificationRecord,
  NotificationDevice,
  NotificationPreferencesRecord,
  NotificationJob,
  NotificationDelivery,
  AdminCommissionSummary,
  QuickBookingSettings,
  BookingPriceQuote,
  BookingConversation,
  BookingMessage,
} from '@/types/database';
import { evaluateSpaceAvailability } from '@/lib/availability/availability-engine';
import {
  generateCustomerPublicId,
  generateOwnerPublicId,
  generateSpacePublicId,
  detectIdentifierType,
  generateBookingCustomerReference,
  maskCustomerDisplayName,
  maskPhoneNumber,
  maskEmail,
} from '@/lib/privacy/customer-privacy';
import { hashPassword, verifyPassword } from '@/lib/auth/session-token';

export interface AuthCredential {
  userId: string;
  email: string;
  passwordHash: string;
  salt: string;
  role: UserRole;
  fullName: string;
  phone?: string | null;
  createdAt: string;
}

export interface OtpVerification {
  id: string;
  phone: string;
  otp_hash: string;
  attempts: number;
  max_attempts: number;
  expires_at: string;
  verified_at?: string;
  created_at: string;
}

export type UniversalIdentifierType = 'owner' | 'customer' | 'space' | 'booking' | 'vehicle' | 'unknown' | 'not_found';

export interface UniversalLookupResult {
  query: string;
  detectedType: UniversalIdentifierType;
  found: boolean;
  timestamp: string;

  ownerData?: {
    provider: ProviderProfile;
    profile?: Profile;
    spaces: ParkingSpace[];
    totalBookings: number;
    totalEarnings: number;
    disputesCount: number;
    flags: string[];
  };

  customerData?: {
    profile: Profile;
    vehicles: CustomerVehicle[];
    totalBookings: number;
    totalSpent: number;
    bookings: Booking[];
  };

  spaceData?: {
    space: ParkingSpace;
    owner?: ProviderProfile;
    ownerProfile?: Profile;
    property?: Property;
    totalBookings: number;
    activeBookings: number;
  };

  bookingData?: {
    booking: Booking;
    space?: ParkingSpace;
    owner?: ProviderProfile;
    customerProfile?: Profile;
  };

  vehicleData?: {
    vehicle?: CustomerVehicle;
    plateNumber: string;
    customerProfile?: Profile;
    bookingsCount: number;
    bookings: Booking[];
  };
}

/**
 * Production In-Memory Database Store conforming strictly to PostgreSQL schema.
 * STRICT NON-NEGOTIABLE COMPLIANCE:
 * - Empty collections display true empty states and zeros.
 * - Privacy architecture: Customer Public ID, Booking Privacy References, Masked Names.
 * - Privileged Customer Lookup audit logging.
 * - Pilot Ahmedabad parking supply enabled for discovery and reservations.
 */
class MarketplaceStore {
  private profiles: Map<string, Profile> = new Map();
  private providerProfiles: Map<string, ProviderProfile> = new Map();
  private properties: Map<string, Property> = new Map();
  private spaces: Map<string, ParkingSpace> = new Map();
  private vehicles: Map<string, CustomerVehicle> = new Map();
  private holds: Map<string, BookingHold> = new Map();
  private bookings: Map<string, Booking> = new Map();
  private ledger: FinancialLedgerEntry[] = [];
  private reviews: Review[] = [];
  private tickets: SupportTicket[] = [];
  private auditLogs: AuditLogEntry[] = [];
  private customerDataAccessLogs: CustomerDataAccessLog[] = [];
  private otps: Map<string, OtpVerification[]> = new Map();
  private credentials: Map<string, AuthCredential> = new Map();
  private notifications: Map<string, InAppNotification> = new Map();
  private availabilityBlocks: Map<string, AvailabilityBlock> = new Map();
  private weeklyScheduleRules: Map<string, WeeklyScheduleRule[]> = new Map();
  private availabilityAuditLogs: AvailabilityAuditLog[] = [];
  private bookingExtensions: Map<string, BookingExtension> = new Map();
  private bookingCheckoutEvents: BookingCheckoutEvent[] = [];
  private bookingStatusHistory: BookingStatusHistoryEntry[] = [];
  private notificationEvents: Map<string, NotificationEvent> = new Map();
  private notificationRecords: Map<string, NotificationRecord> = new Map();
  private notificationDevices: Map<string, NotificationDevice> = new Map();
  private notificationPreferencesMap: Map<string, NotificationPreferencesRecord> = new Map();
  private notificationJobs: Map<string, NotificationJob> = new Map();
  private notificationDeliveries: NotificationDelivery[] = [];
  private occupancyConfirmations: OccupancyConfirmation[] = [];
  private refundRecords: Map<string, RefundRecord> = new Map();
  private deletionRequests: Map<string, { userId: string; reason: string; requestedAt: string; status: string }> = new Map();
  private countries: Map<string, Country> = new Map();
  private states: Map<string, State> = new Map();
  private cities: Map<string, City> = new Map();
  private localities: Map<string, Locality> = new Map();
  private guides: Map<string, HowItWorksGuide> = new Map();
  private guidesInitialized = false;
  private quickBookingSettings: Map<string, QuickBookingSettings> = new Map();
  private bookingPriceQuotes: Map<string, BookingPriceQuote> = new Map();
  private bookingConversations: Map<string, BookingConversation> = new Map();
  private bookingMessages: Map<string, BookingMessage[]> = new Map();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private diskWriteInFlight = false;
  private settings: PlatformSettings = {
    platformCommissionRate: 0.10,
    gstRate: 0,
    temporaryHoldMinutes: 10,
    cancellationWindowHours: 2,
    emergencyMaintenanceMode: false,
    instantPayoutsEnabled: true,
    supportHotline: '+91 79 4900 1234',
    supportEmail: 'ops@parkbnb.in',
    activeZones: [
      'Prahlad Nagar',
      'Sindhu Bhavan Road / Bodakdev',
      'Navrangpura & CG Road',
      'Ashram Road',
      'Vastrapur',
    ],
    listingTitleOptions: [
      'Covered Basement Parking Bay',
      'Prime Surface Parking Slot with Security',
      'Residential Gated Stilt Parking',
      'Covered Parking Bay with EV Charging Socket',
      'Commercial Multi-Level Parking Slot',
      'Secure Overnight Parking Bay',
      'Private Driveway Parking Space',
      'Open-Air Visitor Parking Bay',
    ],
    quickBookEnabled: true,
    quickBookHoldMinutes: 5,
    quickBookMinDurationMinutes: 30,
    quickBookMaxDurationMinutes: 480,
    quickBookAllowedDurations: [30, 60, 120, 180, 240],
    quickBookRadiusStepsKm: [1, 2, 3, 5],
  };

  private syncInFlight: Promise<void> | null = null;
  private lastSyncAt = 0;

  constructor() {
    this.initializeSystemBootstrap();
    this.loadFromDisk();
    if (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL) {
      this.syncFromSupabase().catch((err) => {
        console.warn('[MarketplaceStore] Initial Supabase sync deferred/non-blocking:', err?.message || err);
      });
    }
  }

  // -------------------------------------------------------------
  // DURABLE DISK PERSISTENCE & CLOUD DATABASE SYNC
  // -------------------------------------------------------------
  public saveToDisk(immediate = false): void {
    if (typeof window !== 'undefined') return;
    if ((process.env.NODE_ENV === 'test' || process.argv.some(a => a.includes('test'))) && !process.env.PARKBNB_STORE_FILE) {
      return;
    }

    // Tests referencing PARKBNB_STORE_FILE expect synchronous deterministic persistence
    if (immediate || process.env.PARKBNB_STORE_FILE || process.env.NODE_ENV === 'test') {
      this.writeDiskSync();
      return;
    }

    // Production / dev runtime: debounce async disk flush so SSR reads & actions never stall the event loop
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.writeDiskAsync();
    }, 450);
  }

  private buildDiskPayloadString(): string {
    const payload = {
      version: 1,
      saved_at: new Date().toISOString(),
      profiles: Array.from(this.profiles.entries()),
      providerProfiles: Array.from(this.providerProfiles.entries()),
      properties: Array.from(this.properties.entries()),
      spaces: Array.from(this.spaces.entries()),
      vehicles: Array.from(this.vehicles.entries()),
      holds: Array.from(this.holds.entries()),
      bookings: Array.from(this.bookings.entries()),
      credentials: Array.from(this.credentials.entries()),
      otps: Array.from(this.otps.entries()),
      notifications: Array.from(this.notifications.entries()),
      availabilityBlocks: Array.from(this.availabilityBlocks.entries()),
      weeklyScheduleRules: Array.from(this.weeklyScheduleRules.entries()),
      availabilityAuditLogs: this.availabilityAuditLogs,
      bookingExtensions: Array.from(this.bookingExtensions.entries()),
      bookingCheckoutEvents: this.bookingCheckoutEvents,
      bookingStatusHistory: this.bookingStatusHistory,
      notificationEvents: Array.from(this.notificationEvents.entries()),
      notificationRecords: Array.from(this.notificationRecords.entries()),
      notificationDevices: Array.from(this.notificationDevices.entries()),
      notificationPreferencesMap: Array.from(this.notificationPreferencesMap.entries()),
      notificationJobs: Array.from(this.notificationJobs.entries()),
      notificationDeliveries: this.notificationDeliveries,
      occupancyConfirmations: this.occupancyConfirmations,
      refundRecords: Array.from(this.refundRecords.entries()),
      deletionRequests: Array.from(this.deletionRequests.entries()),
      countries: Array.from(this.countries.entries()),
      states: Array.from(this.states.entries()),
      cities: Array.from(this.cities.entries()),
      localities: Array.from(this.localities.entries()),
      guides: Array.from(this.guides.entries()),
      guidesInitialized: this.guidesInitialized,
      quickBookingSettings: Array.from(this.quickBookingSettings.entries()),
      bookingPriceQuotes: Array.from(this.bookingPriceQuotes.entries()),
      bookingConversations: Array.from(this.bookingConversations.entries()),
      bookingMessages: Array.from(this.bookingMessages.entries()),
      ledger: this.ledger,
      reviews: this.reviews,
      tickets: this.tickets,
      auditLogs: this.auditLogs,
      customerDataAccessLogs: this.customerDataAccessLogs,
      settings: this.settings,
    };
    return JSON.stringify(payload);
  }

  private writeDiskSync(): void {
    try {
      const dataDir = path.resolve(process.cwd(), 'data');
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      const storeFile = process.env.PARKBNB_STORE_FILE || path.join(dataDir, 'parkbnb-store.json');
      const serialized = this.buildDiskPayloadString();
      try {
        const tmpFile = `${storeFile}.tmp.${process.pid}.${Date.now()}`;
        fs.writeFileSync(tmpFile, serialized, 'utf8');
        try {
          fs.renameSync(tmpFile, storeFile);
        } catch {
          fs.copyFileSync(tmpFile, storeFile);
          try { fs.unlinkSync(tmpFile); } catch {}
        }
      } catch {
        fs.writeFileSync(storeFile, serialized, 'utf8');
      }
    } catch {
      // Non-blocking in read-only environments
    }
  }

  private async writeDiskAsync(): Promise<void> {
    if (this.diskWriteInFlight) return;
    this.diskWriteInFlight = true;
    try {
      const dataDir = path.resolve(process.cwd(), 'data');
      await fs.promises.mkdir(dataDir, { recursive: true });
      const storeFile = process.env.PARKBNB_STORE_FILE || path.join(dataDir, 'parkbnb-store.json');
      const serialized = this.buildDiskPayloadString();
      const tmpFile = `${storeFile}.tmp.${process.pid}.${Date.now()}`;
      await fs.promises.writeFile(tmpFile, serialized, 'utf8');
      try {
        await fs.promises.rename(tmpFile, storeFile);
      } catch {
        await fs.promises.copyFile(tmpFile, storeFile);
        await fs.promises.unlink(tmpFile).catch(() => {});
      }
    } catch {
      // Non-blocking in read-only environments
    } finally {
      this.diskWriteInFlight = false;
    }
  }

  public loadFromDisk(): void {
    if (typeof window !== 'undefined') return;
    if ((process.env.NODE_ENV === 'test' || process.argv.some(a => a.includes('test'))) && !process.env.PARKBNB_STORE_FILE) {
      return;
    }
    try {
      const storeFile = process.env.PARKBNB_STORE_FILE || path.resolve(process.cwd(), 'data', 'parkbnb-store.json');
      if (!fs.existsSync(storeFile)) return;
      const raw = fs.readFileSync(storeFile, 'utf8');
      if (!raw || raw.trim().length === 0) return;
      const data = JSON.parse(raw);

      const isTestRunner = process.env.NODE_ENV === 'test' || (typeof process !== 'undefined' && process.argv.some(a => a.includes('--test')));

      if (Array.isArray(data.profiles)) {
        for (const [k, v] of data.profiles) {
          if (!isTestRunner && typeof k === 'string' && k.startsWith('usr-host-')) {
            continue;
          }
          this.profiles.set(k, v);
        }
      }
      if (Array.isArray(data.providerProfiles)) {
        for (const [k, v] of data.providerProfiles) {
          if (!isTestRunner && typeof k === 'string' && k.startsWith('usr-host-')) {
            continue;
          }
          this.providerProfiles.set(k, v);
        }
      }
      if (Array.isArray(data.properties)) {
        for (const [k, v] of data.properties) {
          if (!isTestRunner && typeof k === 'string' && (k.startsWith('prop-') || k.startsWith('prop_'))) {
            continue;
          }
          this.properties.set(k, v);
        }
      }
      if (Array.isArray(data.spaces)) {
        for (const [k, v] of data.spaces) {
          if (!isTestRunner && typeof k === 'string' && (k.startsWith('spc-') || k.startsWith('spc_'))) {
            continue;
          }
          this.spaces.set(k, v);
        }
      }
      if (Array.isArray(data.vehicles)) {
        for (const [k, v] of data.vehicles) {
          this.vehicles.set(k, v);
        }
      }
      if (Array.isArray(data.holds)) {
        for (const [k, v] of data.holds) {
          this.holds.set(k, v);
        }
      }
      if (Array.isArray(data.bookings)) {
        for (const [k, v] of data.bookings) {
          this.bookings.set(k, v);
        }
      }
      if (Array.isArray(data.credentials)) {
        for (const [k, v] of data.credentials) {
          this.credentials.set(k, v);
        }
      }
      if (Array.isArray(data.otps)) {
        for (const [k, v] of data.otps) {
          this.otps.set(k, v);
        }
      }
      if (Array.isArray(data.notifications)) {
        for (const [k, v] of data.notifications) {
          this.notifications.set(k, v);
        }
      }
      if (Array.isArray(data.availabilityBlocks)) {
        for (const [k, v] of data.availabilityBlocks) {
          this.availabilityBlocks.set(k, v);
        }
      }
      if (Array.isArray(data.weeklyScheduleRules)) {
        for (const [k, v] of data.weeklyScheduleRules) {
          this.weeklyScheduleRules.set(k, v);
        }
      }
      if (Array.isArray(data.availabilityAuditLogs)) {
        this.availabilityAuditLogs = data.availabilityAuditLogs;
      }
      if (Array.isArray(data.bookingExtensions)) {
        for (const [k, v] of data.bookingExtensions) {
          this.bookingExtensions.set(k, v);
        }
      }
      if (Array.isArray(data.bookingCheckoutEvents)) {
        this.bookingCheckoutEvents = data.bookingCheckoutEvents;
      }
      if (Array.isArray(data.bookingStatusHistory)) {
        this.bookingStatusHistory = data.bookingStatusHistory;
      }
      if (Array.isArray(data.notificationEvents)) {
        for (const [k, v] of data.notificationEvents) {
          this.notificationEvents.set(k, v);
        }
      }
      if (Array.isArray(data.notificationRecords)) {
        for (const [k, v] of data.notificationRecords) {
          this.notificationRecords.set(k, v);
        }
      }
      if (Array.isArray(data.notificationDevices)) {
        for (const [k, v] of data.notificationDevices) {
          this.notificationDevices.set(k, v);
        }
      }
      if (Array.isArray(data.notificationPreferencesMap)) {
        for (const [k, v] of data.notificationPreferencesMap) {
          this.notificationPreferencesMap.set(k, v);
        }
      }
      if (Array.isArray(data.notificationJobs)) {
        for (const [k, v] of data.notificationJobs) {
          this.notificationJobs.set(k, v);
        }
      }
      if (Array.isArray(data.notificationDeliveries)) {
        this.notificationDeliveries = data.notificationDeliveries;
      }
      if (Array.isArray(data.occupancyConfirmations)) {
        this.occupancyConfirmations = data.occupancyConfirmations;
      }
      if (Array.isArray(data.bookingConversations)) {
        for (const [k, v] of data.bookingConversations) {
          this.bookingConversations.set(k, v);
        }
      }
      if (Array.isArray(data.bookingMessages)) {
        for (const [k, v] of data.bookingMessages) {
          if (Array.isArray(v)) this.bookingMessages.set(k, v);
        }
      }
      if (Array.isArray(data.countries)) {
        for (const [k, v] of data.countries) {
          this.countries.set(k, v);
        }
      }
      if (Array.isArray(data.states)) {
        for (const [k, v] of data.states) {
          this.states.set(k, v);
        }
      }
      if (Array.isArray(data.cities)) {
        for (const [k, v] of data.cities) {
          this.cities.set(k, v);
        }
      }
      if (Array.isArray(data.localities)) {
        for (const [k, v] of data.localities) {
          this.localities.set(k, v);
        }
      }
      if (Array.isArray(data.guides)) {
        for (const [k, v] of data.guides) {
          this.guides.set(k, v);
        }
      }
      if (typeof data.guidesInitialized === 'boolean') {
        this.guidesInitialized = data.guidesInitialized;
      }
      if (Array.isArray(data.refundRecords)) {
        for (const [k, v] of data.refundRecords) {
          this.refundRecords.set(k, v);
        }
      }
      if (Array.isArray(data.deletionRequests)) {
        for (const [k, v] of data.deletionRequests) {
          this.deletionRequests.set(k, v);
        }
      }
      if (Array.isArray(data.quickBookingSettings)) {
        for (const [k, v] of data.quickBookingSettings) {
          this.quickBookingSettings.set(k, v);
        }
      }
      if (Array.isArray(data.bookingPriceQuotes)) {
        for (const [k, v] of data.bookingPriceQuotes) {
          this.bookingPriceQuotes.set(k, v);
        }
      }
      if (Array.isArray(data.ledger) && data.ledger.length > 0) {
        this.ledger = data.ledger;
      }
      if (Array.isArray(data.reviews) && data.reviews.length > 0) {
        this.reviews = data.reviews;
      }
      if (Array.isArray(data.tickets) && data.tickets.length > 0) {
        this.tickets = data.tickets;
      }
      if (Array.isArray(data.auditLogs) && data.auditLogs.length > 0) {
        this.auditLogs = data.auditLogs;
      }
      if (Array.isArray(data.customerDataAccessLogs) && data.customerDataAccessLogs.length > 0) {
        this.customerDataAccessLogs = data.customerDataAccessLogs;
      }
      if (data.settings && typeof data.settings === 'object') {
        this.settings = { ...this.settings, ...data.settings };
      }
      console.info(`[MarketplaceStore] Hydrated from disk: ${this.spaces.size} spaces, ${this.properties.size} properties, ${this.profiles.size} profiles, ${this.bookings.size} bookings.`);
    } catch (err) {
      console.warn('[MarketplaceStore] Failed to load store from disk:', err);
    }
  }

  public async syncFromSupabase(force = false): Promise<void> {
    if (!force && this.syncInFlight) {
      return this.syncInFlight;
    }
    if (!force && Date.now() - this.lastSyncAt < 15_000) {
      return;
    }
    const run = (async () => {
      try {
      const { getSupabaseServiceRoleClient } = await import('@/lib/supabase/service-role');
      const supabase = getSupabaseServiceRoleClient();
      if (!supabase) return;

      // 1. Sync Profiles
      const { data: profilesData } = await supabase.from('profiles').select('*');
      if (profilesData && Array.isArray(profilesData)) {
        const validProfileIds = new Set(profilesData.map(p => p.id));
        for (const id of Array.from(this.profiles.keys())) {
          if (!validProfileIds.has(id) && !id.startsWith('usr-admin-system-')) {
            this.profiles.delete(id);
          }
        }
        for (const p of profilesData) {
          const existing = this.profiles.get(p.id);
          this.profiles.set(p.id, {
            id: p.id,
            customer_public_id: p.customer_public_id || existing?.customer_public_id || generateCustomerPublicId(),
            full_name: p.full_name || existing?.full_name || 'Customer',
            email: p.email || existing?.email || null,
            phone: p.phone || existing?.phone || null,
            phone_verified: Boolean(p.phone_verified),
            role: p.role || existing?.role || 'customer',
            status: p.status || existing?.status || 'active',
            avatar_url: p.avatar_url || existing?.avatar_url || null,
            created_at: p.created_at || existing?.created_at || new Date().toISOString(),
            updated_at: p.updated_at || existing?.updated_at || new Date().toISOString(),
          });
        }
      }

      // 2. Sync Provider Profiles
      const { data: providerData } = await supabase.from('provider_profiles').select('*');
      if (providerData && Array.isArray(providerData)) {
        const validProviderIds = new Set(providerData.map(p => p.id));
        for (const id of Array.from(this.providerProfiles.keys())) {
          if (!validProviderIds.has(id)) {
            this.providerProfiles.delete(id);
          }
        }
        for (const p of providerData) {
          const existing = this.providerProfiles.get(p.id);
          this.providerProfiles.set(p.id, {
            id: p.id,
            owner_public_id: p.owner_public_id || existing?.owner_public_id || generateOwnerPublicId(),
            provider_type: p.provider_type || existing?.provider_type || 'individual_residential',
            business_name: p.business_name || existing?.business_name || null,
            pan_number: p.pan_number || existing?.pan_number || null,
            gstin: p.gstin || existing?.gstin || null,
            verification_status: p.verification_status || existing?.verification_status || 'approved',
            verified_at: p.verified_at || existing?.verified_at || null,
            verified_by: p.verified_by || existing?.verified_by || null,
            bank_name: p.bank_name || existing?.bank_name || null,
            bank_account_holder: p.bank_account_holder || existing?.bank_account_holder || null,
            bank_account_number: p.bank_account_number || existing?.bank_account_number || null,
            bank_ifsc_code: p.bank_ifsc_code || existing?.bank_ifsc_code || null,
            upi_id: p.upi_id || existing?.upi_id || null,
            payout_preference: p.payout_preference || existing?.payout_preference || 'bank_transfer',
            commission_rate: p.commission_rate ?? existing?.commission_rate ?? null,
            created_at: p.created_at || existing?.created_at || new Date().toISOString(),
            updated_at: p.updated_at || existing?.updated_at || new Date().toISOString(),
          });
        }
      }

      // 3. Sync Properties
      const { data: propertiesData } = await supabase.from('properties').select('*');
      if (propertiesData && Array.isArray(propertiesData)) {
        const validPropIds = new Set(propertiesData.map(pr => pr.id));
        for (const id of Array.from(this.properties.keys())) {
          if (!validPropIds.has(id)) {
            this.properties.delete(id);
          }
        }
        for (const prop of propertiesData) {
          this.properties.set(prop.id, {
            id: prop.id,
            provider_id: prop.provider_id,
            title: prop.title,
            property_type: prop.property_type,
            address_line1: prop.address_line1,
            address_line2: prop.address_line2 || null,
            landmark: prop.landmark || null,
            google_maps_link: prop.google_maps_link || null,
            area: prop.area,
            city: prop.city,
            postal_code: prop.postal_code,
            latitude: Number(prop.latitude || 23.0225),
            longitude: Number(prop.longitude || 72.5714),
            created_at: prop.created_at || new Date().toISOString(),
          });
        }
      }

      // 4. Sync Parking Spaces
      const { data: spacesData } = await supabase
        .from('parking_spaces')
        .select(`
          *,
          property:properties (*),
          photos:parking_space_photos (*)
        `);
      if (spacesData && Array.isArray(spacesData)) {
        const validSpaceIds = new Set(spacesData.map(sp => sp.id));
        for (const id of Array.from(this.spaces.keys())) {
          if (!validSpaceIds.has(id)) {
            this.spaces.delete(id);
          }
        }
        for (const s of spacesData) {
          const provider = this.providerProfiles.get(s.provider_id);
          const existing = this.spaces.get(s.id);
          const resolvedProperty = s.property || this.properties.get(s.property_id);
          if (resolvedProperty && !this.properties.has(resolvedProperty.id)) {
            this.properties.set(resolvedProperty.id, resolvedProperty);
          }
          this.spaces.set(s.id, {
            ...s,
            space_public_id: s.space_public_id || existing?.space_public_id || generateSpacePublicId(),
            owner_public_id: s.owner_public_id || existing?.owner_public_id || provider?.owner_public_id,
            property: resolvedProperty,
            photos: s.photos || existing?.photos || [],
          });
        }
      }

      // 5. Sync Customer Vehicles
      const { data: vehiclesData } = await supabase.from('customer_vehicles').select('*');
      if (vehiclesData && Array.isArray(vehiclesData)) {
        const validVehicleIds = new Set(vehiclesData.map(vh => vh.id));
        for (const id of Array.from(this.vehicles.keys())) {
          if (!validVehicleIds.has(id)) {
            this.vehicles.delete(id);
          }
        }
        for (const v of vehiclesData) {
          this.vehicles.set(v.id, v);
        }
      }

      // 6. Sync Bookings
      const { data: bookingsData } = await supabase.from('bookings').select('*');
      if (bookingsData && Array.isArray(bookingsData)) {
        const validBookingIds = new Set(bookingsData.map(bk => bk.id));
        for (const id of Array.from(this.bookings.keys())) {
          if (!validBookingIds.has(id)) {
            this.bookings.delete(id);
          }
        }
        for (const b of bookingsData) {
          const existing = this.bookings.get(b.id);
          this.bookings.set(b.id, {
            ...b,
            booking_customer_reference: b.booking_customer_reference || existing?.booking_customer_reference || generateBookingCustomerReference(),
            space_public_id: b.space_public_id || existing?.space_public_id,
            owner_public_id: b.owner_public_id || existing?.owner_public_id,
            customer_display_name: b.customer_display_name || existing?.customer_display_name,
          });
        }
      }

      // 7. Sync Booking Extensions & Status History so HMR / restart never serves stale pending states
      const { data: extData } = await supabase
        .from('booking_extensions')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500);
      if (extData && Array.isArray(extData)) {
        for (const ext of extData) {
          this.bookingExtensions.set(ext.id, ext as BookingExtension);
        }
      }

      const { data: histData } = await supabase
        .from('booking_status_history')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(500);
      if (histData && Array.isArray(histData)) {
        this.upsertBookingStatusHistory(histData as BookingStatusHistoryEntry[], false);
      }

      this.lastSyncAt = Date.now();
      this.saveToDisk();
      console.info(`[MarketplaceStore] Synced from Supabase: ${this.spaces.size} spaces, ${this.properties.size} properties, ${this.bookings.size} bookings.`);
    } catch (err) {
      console.warn('[MarketplaceStore] Supabase sync notice:', err);
    } finally {
      this.syncInFlight = null;
    }
    })();
    this.syncInFlight = run;
    return run;
  }

  private hydrateSpaceRelations(space: ParkingSpace): ParkingSpace {
    let resolved = space;
    if (!resolved.property && resolved.property_id) {
      const prop = this.properties.get(resolved.property_id);
      if (prop) {
        resolved = { ...resolved, property: prop };
      }
    }
    return resolved;
  }

  private initializeSystemBootstrap() {
    // 1. Initial Root Administrator
    const adminId = 'usr-admin-system-01';
    const systemAdmin: Profile = {
      id: adminId,
      customer_public_id: 'PBN-C-ADMIN001',
      full_name: 'ParkBnB Administrator',
      email: 'admin@parkbnb.in',
      phone: '9876543210',
      phone_verified: true,
      role: 'super_admin',
      status: 'active',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(adminId, systemAdmin);

    // Bootstrap administrator credential from environment if provided (or default secure credential), using cryptographically generated unique salt
    const adminInitialPassword = process.env.ADMIN_INITIAL_PASSWORD || 'Admin@2026!';
    if (adminInitialPassword) {
      const dynamicSalt = crypto.randomBytes(16).toString('hex');
      const adminHash = hashPassword(adminInitialPassword, dynamicSalt);
      this.credentials.set('admin@parkbnb.in', {
        userId: adminId,
        email: 'admin@parkbnb.in',
        passwordHash: adminHash.hash,
        salt: adminHash.salt,
        role: 'super_admin',
        fullName: 'ParkBnB Administrator',
        phone: '9876543210',
        createdAt: new Date().toISOString(),
      });
    }

    this.bootstrapDefaultLocations();

    // 2. Pilot Ahmedabad Parking Supply (Verified & Bookable)
    // Only bootstrap mock/pilot inventory in automated unit tests where offline mock assertions require it.
    // In production, staging, and development environments, mock hosts are strictly excluded so only genuine registered owners exist.
    const isTestEnvironment =
      process.env.NODE_ENV === 'test' ||
      (typeof process !== 'undefined' && Array.isArray(process.argv) && process.argv.some(a => a.includes('test')));
    if (!isTestEnvironment) {
      return;
    }

    // Host 1: Rajesh Patel (Residential Individual, Prahlad Nagar)
    const host1Id = 'usr-host-ahmedabad-01';
    const host1Profile: Profile = {
      id: host1Id,
      customer_public_id: 'PBN-C-HST001',
      full_name: 'Rajesh Patel',
      email: 'rajesh.patel@example.com',
      phone: '9825012345',
      phone_verified: true,
      role: 'provider',
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(host1Id, host1Profile);

    const provider1: ProviderProfile = {
      id: host1Id,
      owner_public_id: 'PBN-O-HST001',
      provider_type: 'individual_residential',
      business_name: 'Shivalik Heights Parking Allotment',
      verification_status: 'approved',
      verified_at: new Date(Date.now() - 86400000 * 28).toISOString(),
      verified_by: adminId,
      bank_account_holder: 'Rajesh Patel',
      bank_account_number: '123456789012',
      bank_ifsc_code: 'HDFC0001234',
      upi_id: 'rajesh.patel@okhdfcbank',
      commission_rate: null,
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(host1Id, provider1);

    const prop1Id = 'prop-prahladnagar-01';
    const prop1: Property = {
      id: prop1Id,
      provider_id: host1Id,
      title: 'Shivalik Business Hub & Residences',
      property_type: 'apartment_complex',
      address_line1: 'B-Wing, Opp. Prahlad Nagar Garden',
      address_line2: 'Prahlad Nagar Road',
      landmark: 'Near Prahlad Nagar Garden Gate 2',
      area: 'Prahlad Nagar',
      city: 'Ahmedabad',
      postal_code: '380015',
      latitude: 23.0124,
      longitude: 72.5085,
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
    };
    this.properties.set(prop1Id, prop1);

    const space1Id = 'spc-prahladnagar-01';
    const space1: ParkingSpace = {
      id: space1Id,
      space_public_id: 'PBN-S-AHM001',
      owner_public_id: 'PBN-O-HST001',
      property_id: prop1Id,
      provider_id: host1Id,
      identifier: 'Basement Slot B-22',
      title: 'Covered Secure Parking near Prahlad Nagar Garden',
      description: 'CCTV monitored, dedicated underground spot with 24/7 security guard. Easy access ramp off main road.',
      parking_type: 'covered',
      hourly_rate: 40.0,
      daily_rate: 300.0,
      monthly_rate: 4500.0,
      min_duration_hours: 1,
      max_duration_hours: 720,
      access_instructions: 'Drive into Gate 2, inform security attendant slot B-22. Display your ParkBnB booking reference.',
      security_features: ['cctv', 'gated_security', 'covered_shade', 'lighting', 'wide_slot'],
      has_ev_charging: true,
      height_limit_meters: 2.4,
      status: 'approved',
      is_active: true,
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      updated_at: new Date().toISOString(),
      property: prop1,
      photos: [
        {
          id: 'p1',
          space_id: space1Id,
          storage_path: 'https://images.unsplash.com/photo-1506521781263-d8422e82f27a?auto=format&fit=crop&w=800&q=80',
          is_primary: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
      ],
      vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'ev_four_wheeler'],
    };
    this.spaces.set(space1Id, space1);

    // Host 2: Vikram Shah / Times Square Commercial (Sindhu Bhavan Road)
    const host2Id = 'usr-host-ahmedabad-02';
    const host2Profile: Profile = {
      id: host2Id,
      customer_public_id: 'PBN-C-HST002',
      full_name: 'Vikram Shah',
      email: 'management@timessquare-ahmedabad.com',
      phone: '9879511223',
      phone_verified: true,
      role: 'provider',
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 25).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(host2Id, host2Profile);

    const provider2: ProviderProfile = {
      id: host2Id,
      owner_public_id: 'PBN-O-HST002',
      provider_type: 'commercial_operator',
      business_name: 'Times Square Commercial Precinct LLP',
      pan_number: 'AABCT1234E',
      gstin: '24AABCT1234E1Z5',
      verification_status: 'approved',
      verified_at: new Date(Date.now() - 86400000 * 20).toISOString(),
      verified_by: adminId,
      bank_account_holder: 'Times Square Commercial Precinct LLP',
      bank_account_number: '987654321098',
      bank_ifsc_code: 'ICIC0000102',
      upi_id: 'timessquare@icici',
      commission_rate: null,
      created_at: new Date(Date.now() - 86400000 * 25).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(host2Id, provider2);

    const prop2Id = 'prop-sbr-02';
    const prop2: Property = {
      id: prop2Id,
      provider_id: host2Id,
      title: 'Times Square Commercial Precinct',
      property_type: 'commercial_lot',
      address_line1: 'Near Sindhu Bhavan Marg',
      landmark: 'Next to Taj Skyline',
      area: 'Sindhu Bhavan Road / Bodakdev',
      city: 'Ahmedabad',
      postal_code: '380054',
      latitude: 23.045,
      longitude: 72.508,
      created_at: new Date(Date.now() - 86400000 * 25).toISOString(),
    };
    this.properties.set(prop2Id, prop2);

    const space2Id = 'spc-sbr-02';
    const space2: ParkingSpace = {
      id: space2Id,
      space_public_id: 'PBN-S-AHM002',
      owner_public_id: 'PBN-O-HST002',
      property_id: prop2Id,
      provider_id: host2Id,
      identifier: 'Surface Bay EV-04',
      title: 'Prime Surface Parking with EV Charging on Sindhu Bhavan',
      description: 'Wide, well-lit parking bay ideal for premium SUVs, sedans, and two-wheelers. Level 2 AC EV charging point installed.',
      parking_type: 'open',
      hourly_rate: 50.0,
      daily_rate: 380.0,
      monthly_rate: 5500.0,
      min_duration_hours: 1,
      max_duration_hours: 720,
      access_instructions: 'Enter commercial gate, tell barrier attendant ParkBnB Booking EV-04. Charger activation code is 4492.',
      security_features: ['cctv', 'ev_charger', 'gated_security', '24x7_access'],
      has_ev_charging: true,
      height_limit_meters: 3.5,
      status: 'approved',
      is_active: true,
      created_at: new Date(Date.now() - 86400000 * 25).toISOString(),
      updated_at: new Date().toISOString(),
      property: prop2,
      photos: [
        {
          id: 'p2',
          space_id: space2Id,
          storage_path: 'https://images.unsplash.com/photo-1590674899484-d5640e854abe?auto=format&fit=crop&w=800&q=80',
          is_primary: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
      ],
      vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'two_wheeler', 'ev_four_wheeler', 'ev_two_wheeler'],
    };
    this.spaces.set(space2Id, space2);

    // =============================================================
    // PAN-INDIA METRO SUPPLY (MUMBAI, DELHI NCR, BENGALURU, PUNE, HYDERABAD, CHENNAI, KOLKATA)
    // =============================================================
    // Host 3: Mumbai Metro Supply
    const host3Id = 'usr-host-mumbai-01';
    const host3Profile: Profile = {
      id: host3Id,
      customer_public_id: 'PBN-C-MUM001',
      full_name: 'Aditya Singhania',
      email: 'aditya.singhania@bkc-parking.in',
      phone: '9820011223',
      phone_verified: true,
      role: 'provider',
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 40).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(host3Id, host3Profile);

    const provider3: ProviderProfile = {
      id: host3Id,
      owner_public_id: 'PBN-O-MUM001',
      provider_type: 'commercial_operator',
      business_name: 'BKC Financial Center Parking Towers',
      pan_number: 'AAACS9876K',
      gstin: '27AAACS9876K1Z9',
      verification_status: 'approved',
      verified_at: new Date(Date.now() - 86400000 * 35).toISOString(),
      verified_by: adminId,
      bank_account_holder: 'BKC Financial Center Parking Towers',
      bank_account_number: '50200012345678',
      bank_ifsc_code: 'HDFC0000060',
      upi_id: 'bkc.parking@hdfcbank',
      commission_rate: null,
      created_at: new Date(Date.now() - 86400000 * 40).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(host3Id, provider3);

    const prop3Id = 'prop-mumbai-bkc-01';
    const prop3: Property = {
      id: prop3Id,
      provider_id: host3Id,
      title: 'One BKC Commercial Tower',
      property_type: 'commercial_lot',
      address_line1: 'G Block, Bandra Kurla Complex',
      landmark: 'Near MCA Club & US Consulate',
      area: 'Bandra Kurla Complex (BKC)',
      city: 'Mumbai',
      postal_code: '400051',
      latitude: 19.0657,
      longitude: 72.8687,
      created_at: new Date(Date.now() - 86400000 * 40).toISOString(),
    };
    this.properties.set(prop3Id, prop3);

    const space3Id = 'spc-mumbai-bkc-01';
    const space3: ParkingSpace = {
      id: space3Id,
      space_public_id: 'PBN-S-MUM001',
      owner_public_id: 'PBN-O-MUM001',
      property_id: prop3Id,
      provider_id: host3Id,
      identifier: 'Podium Bay P2-18',
      title: 'Covered Executive Parking at BKC Financial Center',
      description: 'Boom barrier ANPR access, 24/7 CISF grade security, EV fast charging. Premium multi-level podium spot in Mumbai BKC.',
      parking_type: 'covered',
      hourly_rate: 80.0,
      daily_rate: 650.0,
      monthly_rate: 9500.0,
      min_duration_hours: 1,
      max_duration_hours: 720,
      access_instructions: 'Scan entry QR or display ParkBnB Booking ID to gate attendant. Automatic ANPR barrier clears verified plates.',
      security_features: ['cctv', 'gated_security', 'ev_charger', 'covered_shade', 'boom_barrier', 'valet'],
      has_ev_charging: true,
      height_limit_meters: 2.8,
      status: 'approved',
      is_active: true,
      created_at: new Date(Date.now() - 86400000 * 40).toISOString(),
      updated_at: new Date().toISOString(),
      property: prop3,
      photos: [
        {
          id: 'p3',
          space_id: space3Id,
          storage_path: 'https://images.unsplash.com/photo-1573348722427-f1d6819fdf98?auto=format&fit=crop&w=800&q=80',
          is_primary: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
      ],
      vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'two_wheeler', 'ev_four_wheeler', 'ev_two_wheeler'],
    };
    this.spaces.set(space3Id, space3);

    // Host 4: Delhi NCR Supply
    const host4Id = 'usr-host-delhi-01';
    const host4Profile: Profile = {
      id: host4Id,
      customer_public_id: 'PBN-C-DEL001',
      full_name: 'Rohit Mehra',
      email: 'rohit.mehra@cybercity-dlf.in',
      phone: '9811099887',
      phone_verified: true,
      role: 'provider',
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 35).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(host4Id, host4Profile);

    const provider4: ProviderProfile = {
      id: host4Id,
      owner_public_id: 'PBN-O-DEL001',
      provider_type: 'commercial_operator',
      business_name: 'Cyber City Mobility Services',
      pan_number: 'AABCM6543R',
      gstin: '07AABCM6543R1Z2',
      verification_status: 'approved',
      verified_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      verified_by: adminId,
      bank_account_holder: 'Cyber City Mobility Services',
      bank_account_number: '002105001234',
      bank_ifsc_code: 'ICIC0000021',
      upi_id: 'cybercity.parking@icici',
      commission_rate: null,
      created_at: new Date(Date.now() - 86400000 * 35).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(host4Id, provider4);

    const prop4Id = 'prop-delhi-cybercity-01';
    const prop4: Property = {
      id: prop4Id,
      provider_id: host4Id,
      title: 'DLF Cyber City Tower 10',
      property_type: 'commercial_lot',
      address_line1: 'DLF Phase 2, Cyber Hub Corridor',
      landmark: 'Next to Cyber Hub Metro Station',
      area: 'Gurgaon Cyber City (DLF Phase 2/3)',
      city: 'Delhi NCR',
      postal_code: '122002',
      latitude: 28.4950,
      longitude: 77.0895,
      created_at: new Date(Date.now() - 86400000 * 35).toISOString(),
    };
    this.properties.set(prop4Id, prop4);

    const space4Id = 'spc-delhi-cybercity-01';
    const space4: ParkingSpace = {
      id: space4Id,
      space_public_id: 'PBN-S-DEL001',
      owner_public_id: 'PBN-O-DEL001',
      property_id: prop4Id,
      provider_id: host4Id,
      identifier: 'Basement 1, Spot 42',
      title: 'Premium Corporate Spot at DLF Cyber City Tower',
      description: 'Underground climate-controlled parking with direct high-speed elevator access to corporate offices and Cyber Hub food court.',
      parking_type: 'basement',
      hourly_rate: 70.0,
      daily_rate: 550.0,
      monthly_rate: 8000.0,
      min_duration_hours: 1,
      max_duration_hours: 720,
      access_instructions: 'Drive into Basement Gate 3, show booking QR code to security. Slot #42 is immediately beside Tower 10 lobby.',
      security_features: ['cctv', 'gated_security', 'covered_shade', 'ev_charger', 'elevator_access'],
      has_ev_charging: true,
      height_limit_meters: 2.5,
      status: 'approved',
      is_active: true,
      created_at: new Date(Date.now() - 86400000 * 35).toISOString(),
      updated_at: new Date().toISOString(),
      property: prop4,
      photos: [
        {
          id: 'p4',
          space_id: space4Id,
          storage_path: 'https://images.unsplash.com/photo-1506521781263-d8422e82f27a?auto=format&fit=crop&w=800&q=80',
          is_primary: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
      ],
      vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'two_wheeler', 'ev_four_wheeler', 'ev_two_wheeler'],
    };
    this.spaces.set(space4Id, space4);

    // Host 5: Bengaluru Silicon Valley Supply
    const host5Id = 'usr-host-blr-01';
    const host5Profile: Profile = {
      id: host5Id,
      customer_public_id: 'PBN-C-BLR001',
      full_name: 'Suresh Narayanan',
      email: 'suresh.n@koramangala-parking.com',
      phone: '9845012399',
      phone_verified: true,
      role: 'provider',
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(host5Id, host5Profile);

    const provider5: ProviderProfile = {
      id: host5Id,
      owner_public_id: 'PBN-O-BLR001',
      provider_type: 'individual_residential',
      business_name: 'Koramangala Gated Stilt Parking',
      verification_status: 'approved',
      verified_at: new Date(Date.now() - 86400000 * 25).toISOString(),
      verified_by: adminId,
      bank_account_holder: 'Suresh Narayanan',
      bank_account_number: '600123456789',
      bank_ifsc_code: 'SBIN0001234',
      upi_id: 'suresh.n@oksbi',
      commission_rate: null,
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(host5Id, provider5);

    const prop5Id = 'prop-blr-kora-01';
    const prop5: Property = {
      id: prop5Id,
      provider_id: host5Id,
      title: 'Green Glen Residences',
      property_type: 'apartment_complex',
      address_line1: '17th Main Road, 4th Block',
      landmark: 'Near Sony World Signal & Bethany High School',
      area: 'Koramangala',
      city: 'Bengaluru',
      postal_code: '560034',
      latitude: 12.9352,
      longitude: 77.6245,
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
    };
    this.properties.set(prop5Id, prop5);

    const space5Id = 'spc-blr-kora-01';
    const space5: ParkingSpace = {
      id: space5Id,
      space_public_id: 'PBN-S-BLR001',
      owner_public_id: 'PBN-O-BLR001',
      property_id: prop5Id,
      provider_id: host5Id,
      identifier: 'Stilt Slot S-08',
      title: 'Gated Stilt Parking in Koramangala 4th Block',
      description: 'Covered stilt parking in premium residential society. 24-hour guard on duty, CCTV monitoring, walking distance to cafes and startups.',
      parking_type: 'covered',
      hourly_rate: 50.0,
      daily_rate: 400.0,
      monthly_rate: 5800.0,
      min_duration_hours: 1,
      max_duration_hours: 720,
      access_instructions: 'Show guard booking reference code at society main gate. Park in assigned stilt slot S-08.',
      security_features: ['cctv', 'gated_security', 'covered_shade', 'lighting'],
      has_ev_charging: true,
      height_limit_meters: 2.6,
      status: 'approved',
      is_active: true,
      created_at: new Date(Date.now() - 86400000 * 30).toISOString(),
      updated_at: new Date().toISOString(),
      property: prop5,
      photos: [
        {
          id: 'p5',
          space_id: space5Id,
          storage_path: 'https://images.unsplash.com/photo-1590674899484-d5640e854abe?auto=format&fit=crop&w=800&q=80',
          is_primary: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
      ],
      vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'two_wheeler', 'ev_four_wheeler', 'ev_two_wheeler'],
    };
    this.spaces.set(space5Id, space5);

    // Host 6: Pune IT Hub Supply
    const host6Id = 'usr-host-pune-01';
    const host6Profile: Profile = {
      id: host6Id,
      customer_public_id: 'PBN-C-PUN001',
      full_name: 'Nitin Deshmukh',
      email: 'nitin.d@hinjewadi-parking.in',
      phone: '9890123456',
      phone_verified: true,
      role: 'provider',
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 28).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(host6Id, host6Profile);

    const provider6: ProviderProfile = {
      id: host6Id,
      owner_public_id: 'PBN-O-PUN001',
      provider_type: 'commercial_operator',
      business_name: 'Hinjewadi Tech Corridor Parking',
      verification_status: 'approved',
      verified_at: new Date(Date.now() - 86400000 * 20).toISOString(),
      verified_by: adminId,
      bank_account_holder: 'Nitin Deshmukh',
      bank_account_number: '112233445566',
      bank_ifsc_code: 'BARB0HINJEW',
      upi_id: 'nitin.d@barodampay',
      commission_rate: null,
      created_at: new Date(Date.now() - 86400000 * 28).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(host6Id, provider6);

    const prop6Id = 'prop-pune-hinj-01';
    const prop6: Property = {
      id: prop6Id,
      provider_id: host6Id,
      title: 'Infotech Park Plaza',
      property_type: 'commercial_lot',
      address_line1: 'Phase 1, Hinjewadi Rajiv Gandhi Infotech Park',
      landmark: 'Near Wipro Circle & Blue Ridge',
      area: 'Hinjewadi IT Park',
      city: 'Pune',
      postal_code: '411057',
      latitude: 18.5913,
      longitude: 73.7389,
      created_at: new Date(Date.now() - 86400000 * 28).toISOString(),
    };
    this.properties.set(prop6Id, prop6);

    const space6Id = 'spc-pune-hinj-01';
    const space6: ParkingSpace = {
      id: space6Id,
      space_public_id: 'PBN-S-PUN001',
      owner_public_id: 'PBN-O-PUN001',
      property_id: prop6Id,
      provider_id: host6Id,
      identifier: 'Bay IT-14',
      title: 'Covered IT Park Parking at Hinjewadi Phase 1',
      description: 'Dedicated parking bay with shade net, CCTV surveillance, and 24/7 access. Ideal for daily IT professionals.',
      parking_type: 'covered',
      hourly_rate: 40.0,
      daily_rate: 320.0,
      monthly_rate: 4500.0,
      min_duration_hours: 1,
      max_duration_hours: 720,
      access_instructions: 'Enter via Gate 1 on Wipro Road. Attendant will verify license plate against ParkBnB manifest.',
      security_features: ['cctv', 'gated_security', 'covered_shade', '24x7_access'],
      has_ev_charging: true,
      height_limit_meters: 2.7,
      status: 'approved',
      is_active: true,
      created_at: new Date(Date.now() - 86400000 * 28).toISOString(),
      updated_at: new Date().toISOString(),
      property: prop6,
      photos: [
        {
          id: 'p6',
          space_id: space6Id,
          storage_path: 'https://images.unsplash.com/photo-1573348722427-f1d6819fdf98?auto=format&fit=crop&w=800&q=80',
          is_primary: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
      ],
      vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'two_wheeler', 'ev_four_wheeler', 'ev_two_wheeler'],
    };
    this.spaces.set(space6Id, space6);

    // Host 7: Hyderabad Cyberabad Supply
    const host7Id = 'usr-host-hyd-01';
    const host7Profile: Profile = {
      id: host7Id,
      customer_public_id: 'PBN-C-HYD001',
      full_name: 'Venkat Reddy',
      email: 'venkat.reddy@cyberabad-parking.com',
      phone: '9849011224',
      phone_verified: true,
      role: 'provider',
      status: 'active',
      created_at: new Date(Date.now() - 86400000 * 26).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(host7Id, host7Profile);

    const provider7: ProviderProfile = {
      id: host7Id,
      owner_public_id: 'PBN-O-HYD001',
      provider_type: 'commercial_operator',
      business_name: 'HITEC City Smart Park Services',
      verification_status: 'approved',
      verified_at: new Date(Date.now() - 86400000 * 22).toISOString(),
      verified_by: adminId,
      bank_account_holder: 'HITEC City Smart Park Services',
      bank_account_number: '998877665544',
      bank_ifsc_code: 'ANDB0000123',
      upi_id: 'hitecpark@unionbank',
      commission_rate: null,
      created_at: new Date(Date.now() - 86400000 * 26).toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(host7Id, provider7);

    const prop7Id = 'prop-hyd-hitec-01';
    const prop7: Property = {
      id: prop7Id,
      provider_id: host7Id,
      title: 'Mindspace Cyber Towers Arcade',
      property_type: 'commercial_lot',
      address_line1: 'Madhapur Road, HITEC City',
      landmark: 'Opposite Cyber Towers Main Gate',
      area: 'HITEC City / Cyberabad',
      city: 'Hyderabad',
      postal_code: '500081',
      latitude: 17.4435,
      longitude: 78.3772,
      created_at: new Date(Date.now() - 86400000 * 26).toISOString(),
    };
    this.properties.set(prop7Id, prop7);

    const space7Id = 'spc-hyd-hitec-01';
    const space7: ParkingSpace = {
      id: space7Id,
      space_public_id: 'PBN-S-HYD001',
      owner_public_id: 'PBN-O-HYD001',
      property_id: prop7Id,
      provider_id: host7Id,
      identifier: 'Multi-Level P3-11',
      title: 'Mindspace Corporate Bay at HITEC City Phase 2',
      description: 'Multi-level covered parking bay with automated license plate recognition and CCS2 fast DC charger on site.',
      parking_type: 'multi_level',
      hourly_rate: 55.0,
      daily_rate: 450.0,
      monthly_rate: 6500.0,
      min_duration_hours: 1,
      max_duration_hours: 720,
      access_instructions: 'Drive up to Podium Level 3. Boom barrier automatically raises when license plate matches booking.',
      security_features: ['cctv', 'gated_security', 'ev_charger', 'covered_shade', 'boom_barrier'],
      has_ev_charging: true,
      height_limit_meters: 2.8,
      status: 'approved',
      is_active: true,
      created_at: new Date(Date.now() - 86400000 * 26).toISOString(),
      updated_at: new Date().toISOString(),
      property: prop7,
      photos: [
        {
          id: 'p7',
          space_id: space7Id,
          storage_path: 'https://images.unsplash.com/photo-1506521781263-d8422e82f27a?auto=format&fit=crop&w=800&q=80',
          is_primary: true,
          display_order: 0,
          created_at: new Date().toISOString(),
        },
      ],
      vehicle_types: ['car_sedan', 'car_suv', 'car_hatchback', 'two_wheeler', 'ev_four_wheeler', 'ev_two_wheeler'],
    };
    this.spaces.set(space7Id, space7);
  }

  // =============================================================
  // PROFILE & USER MANAGEMENT (Drivers / Customers / Admins)
  // =============================================================
  public saveAuthCredentials(credential: AuthCredential): void {
    this.credentials.set(credential.email.toLowerCase().trim(), credential);
    this.saveToDisk();
  }

  public getAuthCredential(email: string): AuthCredential | undefined {
    return this.credentials.get(email.toLowerCase().trim());
  }

  public verifyUserCredentials(email: string, password: string): { verified: boolean; profile?: Profile } {
    const cleanEmail = email.toLowerCase().trim();
    const cred = this.credentials.get(cleanEmail);
    if (cred) {
      const isMatch = verifyPassword(password, cred.passwordHash, cred.salt);
      if (isMatch) {
        const profile = this.profiles.get(cred.userId) || this.getProfileByEmail(cleanEmail);
        return { verified: true, profile };
      }
    }
    // Also verify against database-synced profiles containing password_hash and password_salt
    const profile = this.getProfileByEmail(cleanEmail);
    if (profile?.password_hash && profile?.password_salt) {
      const isMatch = verifyPassword(password, profile.password_hash, profile.password_salt);
      if (isMatch) {
        return { verified: true, profile };
      }
    }
    return { verified: false };
  }

  public getProfileById(id: string): Profile | undefined {
    return this.profiles.get(id);
  }

  public getProfileByEmail(email: string): Profile | undefined {
    return Array.from(this.profiles.values()).find(
      p => p.email && p.email.toLowerCase() === email.toLowerCase()
    );
  }

  public getProfileByPublicId(publicId: string): Profile | undefined {
    const clean = publicId.trim().toUpperCase();
    return Array.from(this.profiles.values()).find(
      p => p.customer_public_id && p.customer_public_id.toUpperCase() === clean
    );
  }

  public getProfileByPhone(phone: string): Profile | undefined {
    const clean = phone.replace(/\D/g, '').slice(-10);
    if (!clean) return undefined;
    return Array.from(this.profiles.values()).find(p => {
      if (!p.phone) return false;
      const pClean = p.phone.replace(/\D/g, '').slice(-10);
      return pClean === clean;
    });
  }

  public createProfile(profile: Profile, persist = true): Profile {
    const publicId = profile.customer_public_id || generateCustomerPublicId();
    const cleanProfile: Profile = {
      ...profile,
      customer_public_id: publicId,
      status: profile.status || 'active',
    };
    this.profiles.set(profile.id, cleanProfile);
    if (persist) this.saveToDisk();
    return cleanProfile;
  }

  public updateProfile(id: string, updates: Partial<Profile>): Profile | null {
    const existing = this.profiles.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...updates, updated_at: new Date().toISOString() };
    this.profiles.set(id, updated);
    this.saveToDisk();
    return updated;
  }

  public getAllProfiles(): Profile[] {
    return Array.from(this.profiles.values());
  }

  public getAllVehicles(): CustomerVehicle[] {
    return Array.from(this.vehicles.values());
  }

  public getAllCustomers(): Array<
    Profile & {
      vehicles: CustomerVehicle[];
      totalBookings: number;
      lifetimeSpend: number;
      activeBookingsCount: number;
    }
  > {
    return Array.from(this.profiles.values())
      .filter(p => p.role === 'customer')
      .map(p => {
        const vehicles = Array.from(this.vehicles.values()).filter(v => v.customer_id === p.id);
        const customerBookings = Array.from(this.bookings.values()).filter(b => b.customer_id === p.id);
        const lifetimeSpend = customerBookings
          .filter(b => b.status === 'confirmed' || b.status === 'completed' || b.status === 'active')
          .reduce((sum, b) => sum + b.total_amount, 0);
        const activeBookingsCount = customerBookings.filter(
          b => b.status === 'confirmed' || b.status === 'active'
        ).length;

        return {
          ...p,
          status: p.status || 'active',
          vehicles,
          totalBookings: customerBookings.length,
          lifetimeSpend: Math.round(lifetimeSpend * 100) / 100,
          activeBookingsCount,
        };
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public toggleUserStatus(userId: string, newStatus: 'active' | 'suspended', reason?: string): Profile | null {
    const profile = this.profiles.get(userId);
    if (!profile) return null;

    const updated: Profile = {
      ...profile,
      status: newStatus,
      updated_at: new Date().toISOString(),
    };
    this.profiles.set(userId, updated);

    this.recordAuditLog({
      operator_email: 'admin@parkbnb.in',
      action: newStatus === 'suspended' ? 'USER_SUSPENDED' : 'USER_REACTIVATED',
      category: 'user',
      target_id: userId,
      target_name: profile.full_name,
      details: reason || `Administrator changed account status to ${newStatus}.`,
    });

    return updated;
  }

  // =============================================================
  // OTP AUTHENTICATION & PHONE VERIFICATION
  // =============================================================
  public saveOtp(phone: string, otpHash: string, expiresAt: string): OtpVerification {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    const record: OtpVerification = {
      id: 'otp-' + Math.random().toString(36).substring(2, 9),
      phone: cleanPhone,
      otp_hash: otpHash,
      attempts: 0,
      max_attempts: 3,
      expires_at: expiresAt,
      created_at: new Date().toISOString(),
    };
    const list = this.otps.get(cleanPhone) || [];
    list.unshift(record);
    this.otps.set(cleanPhone, list);
    this.saveToDisk();
    return record;
  }

  public getLatestOtp(phone: string): OtpVerification | undefined {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    const list = this.otps.get(cleanPhone) || [];
    return list[0];
  }

  public recordOtpAttempt(phone: string): number {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    const list = this.otps.get(cleanPhone) || [];
    if (list.length > 0) {
      list[0].attempts += 1;
      this.saveToDisk();
      return list[0].attempts;
    }
    return 0;
  }

  public markOtpVerified(phone: string): void {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    const list = this.otps.get(cleanPhone) || [];
    if (list.length > 0) {
      list[0].verified_at = new Date().toISOString();
      this.saveToDisk();
    }
  }

  public getRecentOtpCount(phone: string, windowMinutes: number = 60): number {
    const cleanPhone = phone.replace(/\D/g, '').slice(-10);
    const list = this.otps.get(cleanPhone) || [];
    const cutoff = Date.now() - windowMinutes * 60 * 1000;
    return list.filter(o => new Date(o.created_at).getTime() >= cutoff).length;
  }

  // =============================================================
  // PRIVILEGED CUSTOMER LOOKUP ENGINE (AUDITED STAFF ACCESS)
  // =============================================================
  public privilegedCustomerLookup(params: {
    searchTerm: string;
    reason: string;
    staffId: string;
    staffRole: UserRole;
    staffEmail: string;
    unmaskSensitive?: boolean;
  }): {
    success: boolean;
    customer?: {
      id: string;
      customer_public_id: string;
      masked_display_name: string;
      full_name: string;
      email_masked: string;
      email_unmasked?: string;
      phone_masked: string;
      phone_unmasked?: string;
      status: string;
      created_at: string;
      bookingsCount: number;
    };
    auditLogId?: string;
    error?: string;
  } {
    const { searchTerm, reason, staffId, staffRole, staffEmail, unmaskSensitive } = params;

    if (!reason || reason.trim().length < 5) {
      return { success: false, error: 'A legitimate business reason (min 5 chars) is mandatory for customer lookup.' };
    }

    const term = searchTerm.trim().toLowerCase();
    let targetProfile: Profile | undefined;

    for (const p of this.profiles.values()) {
      if (
        (p.customer_public_id && p.customer_public_id.toLowerCase() === term) ||
        p.id.toLowerCase() === term ||
        (p.email && p.email.toLowerCase() === term) ||
        (p.phone && p.phone.includes(term))
      ) {
        targetProfile = p;
        break;
      }
    }

    if (!targetProfile) {
      for (const b of this.bookings.values()) {
        if (
          b.booking_reference.toLowerCase() === term ||
          (b.booking_customer_reference && b.booking_customer_reference.toLowerCase() === term)
        ) {
          targetProfile = this.profiles.get(b.customer_id);
          break;
        }
      }
    }

    if (!targetProfile) {
      return { success: false, error: 'No customer matching the specified reference was found.' };
    }

    const auditId = 'cda-' + Math.random().toString(36).substring(2, 9);
    const accessLog: CustomerDataAccessLog = {
      id: auditId,
      staff_id: staffId,
      staff_role: staffRole,
      customer_id: targetProfile.id,
      booking_reference: searchTerm,
      reason,
      fields_accessed: unmaskSensitive ? ['full_name', 'email', 'phone', 'vehicles'] : ['masked_identity', 'booking_count'],
      outcome: 'SUCCESS_REVEALED',
      created_at: new Date().toISOString(),
    };
    this.customerDataAccessLogs.unshift(accessLog);

    this.recordAuditLog({
      operator_email: staffEmail,
      action: 'PRIVILEGED_CUSTOMER_LOOKUP',
      category: 'privacy_lookup',
      target_id: targetProfile.customer_public_id || targetProfile.id,
      target_name: targetProfile.full_name,
      details: `Staff member performed audited customer lookup. Reason: ${reason}. Sensitive unmasked: ${Boolean(unmaskSensitive)}`,
    });

    const customerBookings = Array.from(this.bookings.values()).filter(b => b.customer_id === targetProfile!.id);

    return {
      success: true,
      auditLogId: auditId,
      customer: {
        id: targetProfile.id,
        customer_public_id: targetProfile.customer_public_id || generateCustomerPublicId(),
        masked_display_name: maskCustomerDisplayName(targetProfile.full_name),
        full_name: unmaskSensitive ? targetProfile.full_name : maskCustomerDisplayName(targetProfile.full_name),
        email_masked: maskEmail(targetProfile.email),
        email_unmasked: (unmaskSensitive && targetProfile.email) ? targetProfile.email : undefined,
        phone_masked: maskPhoneNumber(targetProfile.phone),
        phone_unmasked: unmaskSensitive ? targetProfile.phone || undefined : undefined,
        status: targetProfile.status || 'active',
        created_at: targetProfile.created_at,
        bookingsCount: customerBookings.length,
      },
    };
  }

  public getCustomerDataAccessLogs(): CustomerDataAccessLog[] {
    return [...this.customerDataAccessLogs];
  }

  // =============================================================
  // UNIVERSAL FORENSIC IDENTIFIER LOOKUP ENGINE
  // (Owners, Customers, Parking Spaces, Bookings, Vehicles)
  // =============================================================
  public universalLookup(
    query: string,
    staffContext?: { staffId?: string; staffEmail?: string; staffRole?: UserRole }
  ): UniversalLookupResult {
    const rawTerm = (query || '').trim();
    const cleanTerm = rawTerm.toUpperCase();
    const cleanAlphaNum = rawTerm.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
    const detectedType = detectIdentifierType(rawTerm);
    const timestamp = new Date().toISOString();

    if (!rawTerm) {
      return {
        query: '',
        detectedType: 'not_found',
        found: false,
        timestamp,
      };
    }

    // 1. Try Owner Search (PBN-O- or ID or Provider business name or matching profile)
    let foundProvider = Array.from(this.providerProfiles.values()).find(
      p => (p.owner_public_id && p.owner_public_id.toUpperCase() === cleanTerm) ||
           p.id.toUpperCase() === cleanTerm
    );

    if (!foundProvider && !cleanTerm.startsWith('PBN-C-') && !cleanTerm.startsWith('PBN-S-') && !cleanTerm.startsWith('PKB-') && !cleanTerm.startsWith('PBN-REF-')) {
      const matchedProfile = Array.from(this.profiles.values()).find(
        p => p.role === 'provider' && (
          p.id.toUpperCase() === cleanTerm ||
          (p.customer_public_id && p.customer_public_id.toUpperCase() === cleanTerm) ||
          (p.email && p.email.toLowerCase() === rawTerm.toLowerCase()) ||
          (p.phone && p.phone.replace(/\D/g, '') === cleanAlphaNum && cleanAlphaNum.length >= 10)
        )
      );
      if (matchedProfile) {
        foundProvider = this.providerProfiles.get(matchedProfile.id);
      }
    }

    if (foundProvider) {
      const profile = this.profiles.get(foundProvider.id);
      const hostSpaces = Array.from(this.spaces.values()).filter(s => s.provider_id === foundProvider!.id);
      const hostBookings = Array.from(this.bookings.values()).filter(b => b.provider_id === foundProvider!.id);
      const completed = hostBookings.filter(b => b.status === 'completed' || b.status === 'confirmed' || b.status === 'active');
      const totalEarnings = completed.reduce((sum, b) => sum + b.provider_payout_amount, 0);
      const disputesCount = this.tickets.filter(t => t.user_id === foundProvider!.id).length;

      const flags: string[] = [];
      if (foundProvider.verification_status === 'rejected') flags.push('SUSPENDED_BY_ADMIN');
      if (foundProvider.verification_status === 'submitted' || foundProvider.verification_status === 'under_review') flags.push('VERIFICATION_PENDING');
      if (hostSpaces.some(s => !s.is_active || s.status === 'rejected')) flags.push('CONTAINS_DELISTED_SPACES');
      if (disputesCount > 0) flags.push(`ACTIVE_DISPUTES_${disputesCount}`);

      if (staffContext?.staffEmail) {
        this.recordAuditLog({
          operator_email: staffContext.staffEmail,
          action: 'UNIVERSAL_LOOKUP_OWNER',
          category: 'host',
          target_id: foundProvider.owner_public_id || foundProvider.id,
          target_name: foundProvider.business_name || profile?.full_name || 'Parking Owner',
          details: `Staff performed forensic universal lookup on Owner ID: ${foundProvider.owner_public_id || foundProvider.id}`,
        });
      }

      return {
        query: rawTerm,
        detectedType: 'owner',
        found: true,
        timestamp,
        ownerData: {
          provider: foundProvider,
          profile,
          spaces: hostSpaces,
          totalBookings: hostBookings.length,
          totalEarnings,
          disputesCount,
          flags,
        },
      };
    }

    // 2. Try Parking Space Search (PBN-S- or ID or space identifier)
    let foundSpace = Array.from(this.spaces.values()).find(
      s => (s.space_public_id && s.space_public_id.toUpperCase() === cleanTerm) ||
           s.id.toUpperCase() === cleanTerm
    );

    if (foundSpace) {
      const owner = foundSpace.provider_id ? this.providerProfiles.get(foundSpace.provider_id) : undefined;
      const ownerProfile = foundSpace.provider_id ? this.profiles.get(foundSpace.provider_id) : undefined;
      const property = foundSpace.property_id ? this.properties.get(foundSpace.property_id) : undefined;
      const spaceBookings = Array.from(this.bookings.values()).filter(b => b.space_id === foundSpace!.id);
      const activeBookings = spaceBookings.filter(b => b.status === 'active' || b.status === 'confirmed').length;

      if (staffContext?.staffEmail) {
        this.recordAuditLog({
          operator_email: staffContext.staffEmail,
          action: 'UNIVERSAL_LOOKUP_SPACE',
          category: 'space',
          target_id: foundSpace.space_public_id || foundSpace.id,
          target_name: foundSpace.title,
          details: `Staff performed forensic universal lookup on Parking Space ID: ${foundSpace.space_public_id || foundSpace.id}`,
        });
      }

      return {
        query: rawTerm,
        detectedType: 'space',
        found: true,
        timestamp,
        spaceData: {
          space: foundSpace,
          owner,
          ownerProfile,
          property,
          totalBookings: spaceBookings.length,
          activeBookings,
        },
      };
    }

    // 3. Try Customer Search (PBN-C- or Customer profile ID, email, phone)
    let foundCustomer = Array.from(this.profiles.values()).find(
      p => (p.customer_public_id && p.customer_public_id.toUpperCase() === cleanTerm) ||
           p.id.toUpperCase() === cleanTerm ||
           (p.email && p.email.toLowerCase() === rawTerm.toLowerCase()) ||
           (p.phone && p.phone.replace(/\D/g, '') === cleanAlphaNum && cleanAlphaNum.length >= 10)
    );

    if (foundCustomer) {
      const vehicles = Array.from(this.vehicles.values()).filter(v => v.customer_id === foundCustomer!.id);
      const customerBookings = Array.from(this.bookings.values()).filter(b => b.customer_id === foundCustomer!.id);
      const totalSpent = customerBookings
        .filter(b => b.status === 'completed' || b.status === 'confirmed' || b.status === 'active')
        .reduce((sum, b) => sum + b.total_amount, 0);

      if (staffContext?.staffEmail) {
        this.recordAuditLog({
          operator_email: staffContext.staffEmail,
          action: 'UNIVERSAL_LOOKUP_CUSTOMER',
          category: 'user',
          target_id: foundCustomer.customer_public_id || foundCustomer.id,
          target_name: foundCustomer.full_name,
          details: `Staff performed forensic universal lookup on Customer ID: ${foundCustomer.customer_public_id || foundCustomer.id}`,
        });
      }

      return {
        query: rawTerm,
        detectedType: 'customer',
        found: true,
        timestamp,
        customerData: {
          profile: foundCustomer,
          vehicles,
          totalBookings: customerBookings.length,
          totalSpent,
          bookings: customerBookings,
        },
      };
    }

    // 4. Try Booking Search (PKB-, PBN-REF-, or ID)
    let foundBooking = Array.from(this.bookings.values()).find(
      b => (b.booking_reference && b.booking_reference.toUpperCase() === cleanTerm) ||
           (b.booking_customer_reference && b.booking_customer_reference.toUpperCase() === cleanTerm) ||
           b.id.toUpperCase() === cleanTerm
    );

    if (foundBooking) {
      const space = this.spaces.get(foundBooking.space_id);
      const owner = foundBooking.provider_id ? this.providerProfiles.get(foundBooking.provider_id) : undefined;
      const customerProfile = this.profiles.get(foundBooking.customer_id);

      if (staffContext?.staffEmail) {
        this.recordAuditLog({
          operator_email: staffContext.staffEmail,
          action: 'UNIVERSAL_LOOKUP_BOOKING',
          category: 'booking',
          target_id: foundBooking.booking_reference || foundBooking.id,
          target_name: foundBooking.customer_display_name || 'Driver Booking',
          details: `Staff performed forensic universal lookup on Booking Ref: ${foundBooking.booking_reference || foundBooking.id}`,
        });
      }

      return {
        query: rawTerm,
        detectedType: 'booking',
        found: true,
        timestamp,
        bookingData: {
          booking: foundBooking,
          space,
          owner,
          customerProfile,
        },
      };
    }

    // 5. Try Vehicle Plate Search (e.g. GJ 01 AB 1234 or GJ01AB1234)
    const cleanPlateTerm = cleanTerm.replace(/[\s-]/g, '');
    let foundVehicle = Array.from(this.vehicles.values()).find(
      v => v.registration_number && v.registration_number.replace(/[\s-]/g, '').toUpperCase() === cleanPlateTerm
    );

    const plateBookings = foundVehicle
      ? Array.from(this.bookings.values()).filter(b => b.vehicle_id === foundVehicle!.id)
      : [];

    if (foundVehicle || plateBookings.length > 0) {
      const customerId = foundVehicle?.customer_id || (plateBookings[0] ? plateBookings[0].customer_id : undefined);
      const customerProfile = customerId ? this.profiles.get(customerId) : undefined;

      if (staffContext?.staffEmail) {
        this.recordAuditLog({
          operator_email: staffContext.staffEmail,
          action: 'UNIVERSAL_LOOKUP_VEHICLE',
          category: 'user',
          target_id: foundVehicle?.registration_number || rawTerm,
          target_name: foundVehicle?.make_model || 'Vehicle Plate',
          details: `Staff performed forensic universal lookup on Vehicle Registration: ${cleanPlateTerm}`,
        });
      }

      return {
        query: rawTerm,
        detectedType: 'vehicle',
        found: true,
        timestamp,
        vehicleData: {
          vehicle: foundVehicle,
          plateNumber: foundVehicle?.registration_number || rawTerm.toUpperCase(),
          customerProfile,
          bookingsCount: plateBookings.length,
          bookings: plateBookings,
        },
      };
    }

    return {
      query: rawTerm,
      detectedType: detectedType === 'unknown' ? 'not_found' : detectedType,
      found: false,
      timestamp,
    };
  }
  // =============================================================
  // PARKING OWNER & HOST MANAGEMENT (Providers)
  // =============================================================
  public getProviderProfile(id: string): ProviderProfile | undefined {
    let provider = this.providerProfiles.get(id);
    if (!provider) {
      const profile = this.profiles.get(id);
      if (profile && (profile.role === 'provider' || profile.role === 'admin' || profile.role === 'super_admin')) {
        provider = {
          id,
          owner_public_id: generateOwnerPublicId(),
          provider_type: 'individual_residential',
          verification_status: 'approved',
          verified_at: new Date().toISOString(),
          bank_account_holder: profile.full_name,
          payout_preference: 'bank_transfer',
          created_at: profile.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        this.providerProfiles.set(id, provider);
        this.saveToDisk();
      }
    }
    return provider;
  }

  public getProviderByOwnerPublicId(publicId: string): ProviderProfile | undefined {
    const clean = publicId.trim().toUpperCase();
    return Array.from(this.providerProfiles.values()).find(
      p => p.owner_public_id && p.owner_public_id.toUpperCase() === clean
    );
  }

  public saveProviderProfile(provider: ProviderProfile, persist = true): ProviderProfile {
    const cleanProvider: ProviderProfile = {
      ...provider,
      owner_public_id: provider.owner_public_id || generateOwnerPublicId(),
    };
    this.providerProfiles.set(cleanProvider.id, cleanProvider);
    if (persist) this.saveToDisk();
    return cleanProvider;
  }

  public adminSuspendOwner(
    providerIdOrPublicId: string,
    reason: string,
    staffEmail = 'admin@parkbnb.in'
  ): {
    success: boolean;
    provider?: ProviderProfile;
    deactivatedSpacesCount: number;
    error?: string;
  } {
    const clean = providerIdOrPublicId.trim().toUpperCase();
    const provider = Array.from(this.providerProfiles.values()).find(
      p => p.id === providerIdOrPublicId || (p.owner_public_id && p.owner_public_id.toUpperCase() === clean)
    );
    if (!provider) {
      return { success: false, deactivatedSpacesCount: 0, error: 'Provider not found' };
    }

    // 1. Suspend provider profile
    provider.verification_status = 'rejected';
    provider.updated_at = new Date().toISOString();
    this.providerProfiles.set(provider.id, provider);

    // 2. Suspend base user profile
    const profile = this.profiles.get(provider.id);
    if (profile) {
      profile.status = 'suspended';
      profile.updated_at = new Date().toISOString();
      this.profiles.set(profile.id, profile);
    }

    // 3. Deactivate all parking spaces owned by this provider
    let deactivatedSpacesCount = 0;
    for (const [spaceId, space] of this.spaces.entries()) {
      if (space.provider_id === provider.id) {
        space.is_active = false;
        space.status = 'rejected';
        space.updated_at = new Date().toISOString();
        this.spaces.set(spaceId, space);
        deactivatedSpacesCount++;
      }
    }

    // 4. Record audit log
    this.recordAuditLog({
      action: 'SUSPEND_OWNER_DELIST_SPACES',
      category: 'host',
      target_id: provider.owner_public_id || provider.id,
      target_name: provider.business_name || profile?.full_name || 'Parking Owner',
      details: `Admin suspended parking owner and delisted ${deactivatedSpacesCount} spaces. Reason: ${reason}`,
      operator_email: staffEmail,
    });

    this.saveToDisk();
    return { success: true, provider, deactivatedSpacesCount };
  }

  public adminReactivateOwner(
    providerIdOrPublicId: string,
    staffEmail = 'admin@parkbnb.in'
  ): {
    success: boolean;
    provider?: ProviderProfile;
    error?: string;
  } {
    const clean = providerIdOrPublicId.trim().toUpperCase();
    const provider = Array.from(this.providerProfiles.values()).find(
      p => p.id === providerIdOrPublicId || (p.owner_public_id && p.owner_public_id.toUpperCase() === clean)
    );
    if (!provider) {
      return { success: false, error: 'Provider not found' };
    }

    provider.verification_status = 'approved';
    provider.updated_at = new Date().toISOString();
    this.providerProfiles.set(provider.id, provider);

    const profile = this.profiles.get(provider.id);
    if (profile) {
      profile.status = 'active';
      profile.updated_at = new Date().toISOString();
      this.profiles.set(profile.id, profile);
    }

    // Re-activate spaces
    for (const [spaceId, space] of this.spaces.entries()) {
      if (space.provider_id === provider.id) {
        space.is_active = true;
        space.status = 'approved';
        space.updated_at = new Date().toISOString();
        this.spaces.set(spaceId, space);
      }
    }

    this.recordAuditLog({
      action: 'REACTIVATE_OWNER',
      category: 'host',
      target_id: provider.owner_public_id || provider.id,
      target_name: provider.business_name || profile?.full_name || 'Parking Owner',
      details: 'Admin reactivated parking owner and restored verified spaces.',
      operator_email: staffEmail,
    });

    this.saveToDisk();
    return { success: true, provider };
  }

  public getAllProviders(): ProviderProfile[] {
    return Array.from(this.providerProfiles.values());
  }

  public getAllHosts(): Array<{
    profile: Profile;
    provider: ProviderProfile;
    spacesCount: number;
    activeSpacesCount: number;
    totalEarnings: number;
    unpaidBalance: number;
    spaces: ParkingSpace[];
  }> {
    const results: Array<{
      profile: Profile;
      provider: ProviderProfile;
      spacesCount: number;
      activeSpacesCount: number;
      totalEarnings: number;
      unpaidBalance: number;
      spaces: ParkingSpace[];
    }> = [];

    for (const provider of this.providerProfiles.values()) {
      const profile = this.profiles.get(provider.id);
      if (!profile || profile.role !== 'provider') continue;

      const hostSpaces = Array.from(this.spaces.values()).filter(s => s.provider_id === provider.id);
      const hostBookings = Array.from(this.bookings.values()).filter(
        b => b.provider_id === provider.id && (b.status === 'completed' || b.status === 'confirmed')
      );

      const totalEarnings = hostBookings.reduce((sum, b) => sum + b.provider_payout_amount, 0);

      const accountTag = `PROVIDER_ESCROW:${provider.id}`;
      const credits = this.ledger
        .filter(e => e.credit_account === accountTag)
        .reduce((sum, e) => sum + e.amount, 0);
      const debits = this.ledger
        .filter(e => e.debit_account === accountTag)
        .reduce((sum, e) => sum + e.amount, 0);
      const unpaidBalance = Math.max(0, credits - debits);

      results.push({
        profile,
        provider,
        spacesCount: hostSpaces.length,
        activeSpacesCount: hostSpaces.filter(s => s.status === 'approved' && s.is_active).length,
        totalEarnings: Math.round(totalEarnings * 100) / 100,
        unpaidBalance: Math.round(unpaidBalance * 100) / 100,
        spaces: hostSpaces,
      });
    }

    return results.sort((a, b) => b.totalEarnings - a.totalEarnings);
  }

  public updateHostKYC(
    providerId: string,
    status: VerificationStatus,
    reason?: string,
    operatorEmail = 'admin@parkbnb.in'
  ): ProviderProfile | null {
    const provider = this.providerProfiles.get(providerId);
    if (!provider) return null;

    const updated: ProviderProfile = {
      ...provider,
      verification_status: status,
      rejection_reason: reason || null,
      verified_at: status === 'approved' ? new Date().toISOString() : null,
      verified_by: operatorEmail,
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(providerId, updated);

    if (status === 'suspended') {
      for (const [id, space] of this.spaces.entries()) {
        if (space.provider_id === providerId) {
          this.spaces.set(id, { ...space, is_active: false, status: 'suspended' });
        }
      }
    }

    this.recordAuditLog({
      operator_email: operatorEmail,
      action: `HOST_KYC_${status.toUpperCase()}`,
      category: 'host',
      target_id: providerId,
      target_name: provider.business_name || providerId,
      details: reason || `Admin updated host KYC verification status to ${status}.`,
    });

    this.saveToDisk();
    return updated;
  }

  public overrideHostCommission(
    providerId: string,
    customRate: number,
    operatorEmail = 'admin@parkbnb.in'
  ): ProviderProfile | null {
    const provider = this.providerProfiles.get(providerId);
    if (!provider) return null;

    const updated: ProviderProfile = {
      ...provider,
      commission_rate: customRate,
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(providerId, updated);

    this.recordAuditLog({
      operator_email: operatorEmail,
      action: 'COMMISSION_OVERRIDE',
      category: 'host',
      target_id: providerId,
      target_name: provider.business_name || providerId,
      details: `Custom commission rate updated to ${(customRate * 100).toFixed(1)}%.`,
    });

    this.saveToDisk();
    return updated;
  }

  public disburseHostPayout(params: {
    hostId: string;
    amount: number;
    paymentMethod: 'NEFT' | 'IMPS' | 'UPI';
    operatorEmail?: string;
  }) {
    const provider = this.providerProfiles.get(params.hostId);
    if (!provider) {
      throw new Error('Provider not found');
    }

    const reference = `${params.paymentMethod}-IND-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;
    const accountTag = `PROVIDER_ESCROW:${params.hostId}`;

    this.recordLedgerEntry({
      entry_type: 'PROVIDER_PAYOUT',
      debit_account: accountTag,
      credit_account: `BANK_SETTLEMENT:${params.paymentMethod}`,
      amount: params.amount,
      currency: 'INR',
      description: `Disbursement to ${provider.business_name || provider.bank_account_holder || 'Provider'} via ${params.paymentMethod} (Ref: ${reference})`,
      reference_id: reference,
    });

    this.recordAuditLog({
      operator_email: params.operatorEmail || 'admin@parkbnb.in',
      action: 'HOST_PAYOUT_DISBURSED',
      category: 'payout',
      target_id: params.hostId,
      target_name: provider.business_name || params.hostId,
      details: `Processed ₹${params.amount.toFixed(2)} payout via ${params.paymentMethod} with reference ${reference}.`,
    });

    return { success: true, reference, amount: params.amount };
  }

  public updateProviderBankingDetails(providerId: string, details: {
    bank_name?: string | null;
    bank_account_number?: string | null;
    bank_ifsc_code?: string | null;
    bank_account_holder?: string | null;
    upi_id?: string | null;
    payout_preference?: 'bank_transfer' | 'upi';
  }): ProviderProfile | null {
    const existing = this.providerProfiles.get(providerId);
    if (!existing) return null;

    const updated: ProviderProfile = {
      ...existing,
      bank_name: details.bank_name !== undefined ? details.bank_name : existing.bank_name,
      bank_account_number: details.bank_account_number !== undefined ? details.bank_account_number : existing.bank_account_number,
      bank_ifsc_code: details.bank_ifsc_code !== undefined ? details.bank_ifsc_code : existing.bank_ifsc_code,
      bank_account_holder: details.bank_account_holder !== undefined ? details.bank_account_holder : existing.bank_account_holder,
      upi_id: details.upi_id !== undefined ? details.upi_id : existing.upi_id,
      payout_preference: details.payout_preference !== undefined ? details.payout_preference : existing.payout_preference,
      updated_at: new Date().toISOString(),
    };

    this.providerProfiles.set(providerId, updated);

    this.recordAuditLog({
      operator_email: 'host@parkbnb.in',
      action: 'HOST_BANKING_UPDATED',
      category: 'host',
      target_id: providerId,
      target_name: existing.business_name || providerId,
      details: `Disbursement banking details updated: IFSC ${details.bank_ifsc_code || existing.bank_ifsc_code || 'N/A'}, UPI ${details.upi_id || existing.upi_id || 'N/A'}.`,
    });

    this.saveToDisk();
    return updated;
  }

  // =============================================================
  // PARKING SPACES & PROPERTIES
  // =============================================================
  public getAllSpaces(): ParkingSpace[] {
    return Array.from(this.spaces.values()).map(s => this.hydrateSpaceRelations(s));
  }

  public getApprovedPublicSpaces(): ParkingSpace[] {
    return Array.from(this.spaces.values())
      .filter(s => s.status === 'approved' && s.is_active)
      .map(s => this.hydrateSpaceRelations(s));
  }

  public getSpaceById(id: string): ParkingSpace | undefined {
    const s = this.spaces.get(id);
    return s ? this.hydrateSpaceRelations(s) : undefined;
  }

  public getSpacesByProvider(providerId: string): ParkingSpace[] {
    return Array.from(this.spaces.values())
      .filter(s => s.provider_id === providerId)
      .map(s => this.hydrateSpaceRelations(s));
  }

  public getSpaceBySpacePublicId(publicId: string): ParkingSpace | undefined {
    const clean = publicId.trim().toUpperCase();
    const s = Array.from(this.spaces.values()).find(
      s => s.space_public_id && s.space_public_id.toUpperCase() === clean
    );
    return s ? this.hydrateSpaceRelations(s) : undefined;
  }

  public createSpace(space: ParkingSpace, persist = true): ParkingSpace {
    const provider = this.providerProfiles.get(space.provider_id);
    const cleanSpace: ParkingSpace = {
      ...space,
      space_public_id: space.space_public_id || generateSpacePublicId(),
      owner_public_id: space.owner_public_id || provider?.owner_public_id || undefined,
    };
    if (space.property && !this.properties.has(space.property.id)) {
      this.properties.set(space.property.id, space.property);
    }
    this.spaces.set(space.id, cleanSpace);
    if (persist) this.saveToDisk();
    return cleanSpace;
  }

  public updateSpace(id: string, updates: Partial<ParkingSpace>): ParkingSpace | null {
    const existing = this.spaces.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...updates, updated_at: new Date().toISOString() };
    this.spaces.set(id, updated);
    this.saveToDisk();
    return updated;
  }

  public deleteSpace(id: string): boolean {
    const deleted = this.spaces.delete(id);
    if (deleted) this.saveToDisk();
    return deleted;
  }

  public updateSpacePricing(params: {
    spaceId: string;
    hourlyRate: number;
    dailyRate?: number | null;
    monthlyRate?: number | null;
    operatorEmail?: string;
  }): ParkingSpace | null {
    const space = this.spaces.get(params.spaceId);
    if (!space) return null;

    const oldHourly = space.hourly_rate;
    const updated = {
      ...space,
      hourly_rate: params.hourlyRate,
      daily_rate: params.dailyRate !== undefined ? params.dailyRate : space.daily_rate,
      monthly_rate: params.monthlyRate !== undefined ? params.monthlyRate : space.monthly_rate,
      updated_at: new Date().toISOString(),
    };
    this.spaces.set(params.spaceId, updated);

    this.recordAuditLog({
      operator_email: params.operatorEmail || 'admin@parkbnb.in',
      action: 'SPACE_PRICING_UPDATED',
      category: 'space',
      target_id: params.spaceId,
      target_name: space.title,
      details: `Hourly rate adjusted from ₹${oldHourly} to ₹${params.hourlyRate}.`,
    });

    this.saveToDisk();
    return updated;
  }

  public createProperty(property: Property): Property {
    this.properties.set(property.id, property);
    this.saveToDisk();
    return property;
  }

  public getPropertiesByProvider(providerId: string): Property[] {
    return Array.from(this.properties.values()).filter(p => p.provider_id === providerId);
  }

  // =============================================================
  // VEHICLES
  // =============================================================
  public getVehiclesByCustomer(customerId: string): CustomerVehicle[] {
    return Array.from(this.vehicles.values()).filter(v => v.customer_id === customerId);
  }

  public getVehicleById(id: string): CustomerVehicle | undefined {
    return this.vehicles.get(id);
  }

  public createVehicle(vehicle: CustomerVehicle, persist = true): CustomerVehicle {
    if (vehicle.is_default) {
      for (const [k, v] of this.vehicles.entries()) {
        if (v.customer_id === vehicle.customer_id) {
          this.vehicles.set(k, { ...v, is_default: false });
        }
      }
    }
    this.vehicles.set(vehicle.id, vehicle);
    if (persist) this.saveToDisk();
    return vehicle;
  }

  public setDefaultVehicle(id: string, customerId: string): boolean {
    const v = this.vehicles.get(id);
    if (!v || v.customer_id !== customerId) return false;
    for (const vehicle of this.vehicles.values()) {
      if (vehicle.customer_id === customerId) {
        vehicle.is_default = (vehicle.id === id);
      }
    }
    this.saveToDisk();
    return true;
  }

  public deleteVehicle(id: string, customerId: string): boolean {
    const v = this.vehicles.get(id);
    if (!v || v.customer_id !== customerId) return false;
    const res = this.vehicles.delete(id);
    if (res) this.saveToDisk();
    return res;
  }

  public findVehicleByPlate(customerId: string, regNumber: string): CustomerVehicle | undefined {
    const cleanReg = regNumber.replace(/[\s-]/g, '').toUpperCase();
    return Array.from(this.vehicles.values()).find(
      v => v.customer_id === customerId && v.registration_number.replace(/[\s-]/g, '').toUpperCase() === cleanReg
    );
  }

  // =============================================================
  // AVAILABILITY & ATOMIC HOLD CONCURRENCY PROTECTION
  // =============================================================
  public checkAvailability(
    spaceId: string,
    startTime: string,
    endTime: string,
    excludingCustomerId?: string,
    vehicleType?: VehicleType,
    excludingBookingId?: string
  ): boolean {
    return this.evaluateAvailability(
      spaceId,
      startTime,
      endTime,
      excludingCustomerId,
      vehicleType,
      excludingBookingId
    ).available;
  }

  public evaluateAvailability(
    spaceId: string,
    startTime: string,
    endTime: string,
    excludingCustomerId?: string,
    vehicleType?: VehicleType,
    excludingBookingId?: string,
    isExtensionWindow?: boolean,
    isQuickBook?: boolean
  ) {
    // Resolve space by id or public_id
    let space = this.spaces.get(spaceId);
    if (!space) {
      for (const s of this.spaces.values()) {
        if (s.id === spaceId || s.space_public_id === spaceId) {
          space = s;
          break;
        }
      }
    }

    if (!space) {
      return { available: false, reasonCode: 'LISTING_UNPUBLISHED' as const, customerMessage: 'Parking space not found.', timezone: 'Asia/Kolkata' };
    }

    const toUuid = (val?: string | null): string => {
      if (!val) return '';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)) {
        return val.toLowerCase();
      }
      const hash = crypto.createHash('md5').update(val).digest('hex');
      return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`.toLowerCase();
    };

    const spaceIds = new Set<string>([spaceId, space.id]);
    if (space.space_public_id) spaceIds.add(space.space_public_id);
    const uCaller = toUuid(spaceId);
    if (uCaller) spaceIds.add(uCaller);
    const uSpace = toUuid(space.id);
    if (uSpace) spaceIds.add(uSpace);
    if (space.space_public_id) {
      const uPub = toUuid(space.space_public_id);
      if (uPub) spaceIds.add(uPub);
    }

    const matchingBookings: Booking[] = [];
    for (const b of this.bookings.values()) {
      const bSpaceUuid = toUuid(b.space_id);
      const isBookingMatch =
        spaceIds.has(b.space_id) ||
        (bSpaceUuid && spaceIds.has(bSpaceUuid)) ||
        (b.space?.id && (spaceIds.has(b.space.id) || spaceIds.has(toUuid(b.space.id)))) ||
        (b.space?.space_public_id && spaceIds.has(b.space.space_public_id));
      if (isBookingMatch) matchingBookings.push(b);
    }

    const matchingBlocks: AvailabilityBlock[] = [];
    for (const block of this.availabilityBlocks.values()) {
      const blockSpaceUuid = toUuid(block.space_id);
      if (spaceIds.has(block.space_id) || (blockSpaceUuid && spaceIds.has(blockSpaceUuid))) {
        matchingBlocks.push(block);
      }
    }

    const matchingHolds: BookingHold[] = [];
    for (const h of this.holds.values()) {
      const hSpaceUuid = toUuid(h.space_id);
      if (spaceIds.has(h.space_id) || (hSpaceUuid && spaceIds.has(hSpaceUuid))) {
        matchingHolds.push(h);
      }
    }

    const rules =
      this.weeklyScheduleRules.get(space.id) ||
      this.weeklyScheduleRules.get(uSpace) ||
      [];

    const providerProfile = this.providerProfiles.get(space.provider_id);
    const ownerVerified = providerProfile ? providerProfile.verification_status !== 'suspended' && providerProfile.verification_status !== 'rejected' : true;
    const ownerPolicy = providerProfile
      ? {
          overstay_grace_minutes: providerProfile.overstay_grace_minutes ?? 10,
          overstay_hourly_multiplier: providerProfile.overstay_hourly_multiplier ?? 1.5,
          allow_extensions: providerProfile.allow_extensions ?? true,
          immediate_overstay_alerts: providerProfile.immediate_overstay_alerts ?? true,
          allow_new_booking_on_unconfirmed_departure:
            Boolean(providerProfile.allow_new_booking_on_unconfirmed_departure) &&
            Boolean(providerProfile.overstay_policy_acknowledged_at),
          overstay_policy_acknowledged_at: providerProfile.overstay_policy_acknowledged_at || null,
        }
      : undefined;

    const quickBookSettings = this.getQuickBookingSettings(space.id);
    const globalQuickBookEnabled = this.settings.quickBookEnabled !== false;

    return evaluateSpaceAvailability({
      space,
      startTime,
      endTime,
      excludingCustomerId,
      excludingBookingId,
      isExtensionWindow,
      vehicleType,
      rules,
      blocks: matchingBlocks,
      bookings: matchingBookings,
      holds: matchingHolds,
      emergencyMaintenanceMode: this.settings.emergencyMaintenanceMode,
      ownerVerified,
      ownerPolicy,
      isQuickBook,
      quickBookSettings,
      globalQuickBookEnabled,
    });
  }

  public getBookedIntervals(spaceId: string, dateStr?: string): Array<{ startTime: string; endTime: string; status: string }> {
    let space = this.spaces.get(spaceId);
    if (!space) {
      for (const s of this.spaces.values()) {
        if (s.id === spaceId || s.space_public_id === spaceId) {
          space = s;
          break;
        }
      }
    }

    const toUuid = (val?: string | null): string => {
      if (!val) return '';
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val)) {
        return val.toLowerCase();
      }
      const hash = crypto.createHash('md5').update(val).digest('hex');
      return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`.toLowerCase();
    };

    const spaceIds = new Set<string>([spaceId]);
    const uCaller = toUuid(spaceId);
    if (uCaller) spaceIds.add(uCaller);
    if (space) {
      spaceIds.add(space.id);
      const uSpace = toUuid(space.id);
      if (uSpace) spaceIds.add(uSpace);
      if (space.space_public_id) {
        spaceIds.add(space.space_public_id);
        const uPub = toUuid(space.space_public_id);
        if (uPub) spaceIds.add(uPub);
      }
    }

    const now = Date.now();
    const intervals: Array<{ startTime: string; endTime: string; status: string }> = [];

    for (const b of this.bookings.values()) {
      const bSpaceUuid = toUuid(b.space_id);
      const isMatch =
        spaceIds.has(b.space_id) ||
        (bSpaceUuid && spaceIds.has(bSpaceUuid)) ||
        (b.space?.id && (spaceIds.has(b.space.id) || spaceIds.has(toUuid(b.space.id)))) ||
        (b.space?.space_public_id && spaceIds.has(b.space.space_public_id));

      if (isMatch) {
        const isActive = b.status === 'confirmed' || b.status === 'active';
        let isHoldPending = false;
        if (b.status === 'hold_pending') {
          const linkedHold = b.hold_id ? this.holds.get(b.hold_id) : undefined;
          if (linkedHold) {
            isHoldPending =
              linkedHold.is_active &&
              (linkedHold.status || 'active') === 'active' &&
              new Date(linkedHold.expires_at).getTime() > now;
          } else {
            const timeoutMs =
              b.source === 'quick_book' || b.booking_type === 'instant'
                ? (this.settings.quickBookHoldMinutes || 5) * 60_000
                : (this.settings.temporaryHoldMinutes || 10) * 60_000;
            isHoldPending = new Date(b.created_at).getTime() + timeoutMs > now;
          }
        }
        if (isActive || isHoldPending) {
          if (!dateStr || b.start_time.startsWith(dateStr) || b.end_time.startsWith(dateStr)) {
            intervals.push({
              startTime: b.start_time,
              endTime: b.end_time,
              status: b.status,
            });
          }
        }
      }
    }

    return intervals;
  }

  public isSpaceAvailable(spaceId: string, startTime: string, endTime: string, customerId?: string): boolean {
    return this.checkAvailability(spaceId, startTime, endTime, customerId);
  }

  public createHold(
    spaceId: string,
    customerId: string,
    startTime: string,
    endTime: string,
    holdMinutes?: number,
    opts?: {
      vehicleId?: string | null;
      bookingType?: 'instant' | 'scheduled';
      source?: 'quick_book' | 'scheduled';
      idempotencyKey?: string | null;
      quotedPricingJson?: Record<string, unknown> | null;
      isQuickBook?: boolean;
    }
  ): BookingHold | null {
    const minutes = holdMinutes || (opts?.source === 'quick_book' ? this.settings.quickBookHoldMinutes || 5 : this.settings.temporaryHoldMinutes || 10);

    if (opts?.idempotencyKey) {
      const existing = Array.from(this.holds.values()).find(
        (h) =>
          h.idempotency_key === opts.idempotencyKey &&
          h.customer_id === customerId &&
          h.is_active &&
          (h.status || 'active') === 'active' &&
          new Date(h.expires_at).getTime() > Date.now()
      );
      if (existing) {
        return existing;
      }
    }

    const evalRes = this.evaluateAvailability(
      spaceId,
      startTime,
      endTime,
      customerId,
      undefined,
      undefined,
      false,
      opts?.isQuickBook
    );
    if (!evalRes.available) {
      return null;
    }

    // Release prior active hold held by same customer on same space
    for (const [id, h] of this.holds.entries()) {
      if (h.space_id === spaceId && h.customer_id === customerId && h.is_active) {
        this.holds.set(id, { ...h, is_active: false, status: 'released', updated_at: new Date().toISOString() });
      }
    }

    const holdId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const hold: BookingHold = {
      id: holdId,
      space_id: spaceId,
      customer_id: customerId,
      vehicle_id: opts?.vehicleId || null,
      start_time: startTime,
      end_time: endTime,
      expires_at: new Date(Date.now() + minutes * 60000).toISOString(),
      is_active: true,
      status: 'active',
      booking_type: opts?.bookingType || 'scheduled',
      source: opts?.source || 'scheduled',
      idempotency_key: opts?.idempotencyKey || null,
      quoted_pricing_json: opts?.quotedPricingJson || null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    this.holds.set(holdId, hold);
    this.saveToDisk();
    return hold;
  }

  public getHoldById(holdId: string): BookingHold | undefined {
    return this.holds.get(holdId);
  }

  public getAllHolds(): BookingHold[] {
    return Array.from(this.holds.values());
  }

  public updateHoldRecord(holdId: string, updates: Partial<BookingHold>): BookingHold | null {
    const existing = this.holds.get(holdId);
    if (!existing) return null;
    const updated: BookingHold = {
      ...existing,
      ...updates,
      updated_at: new Date().toISOString(),
    };
    this.holds.set(holdId, updated);
    this.saveToDisk();
    return updated;
  }

  public releaseHold(spaceId: string, customerId: string) {
    let changed = false;
    for (const [id, h] of this.holds.entries()) {
      if (h.space_id === spaceId && h.customer_id === customerId && h.is_active) {
        this.holds.set(id, { ...h, is_active: false, status: 'released', updated_at: new Date().toISOString() });
        changed = true;
      }
    }
    if (changed) this.saveToDisk();
  }

  public getQuickBookingSettings(listingId: string): QuickBookingSettings | undefined {
    return this.quickBookingSettings.get(listingId);
  }

  public getAllQuickBookingSettings(): QuickBookingSettings[] {
    return Array.from(this.quickBookingSettings.values());
  }

  public saveQuickBookingSettings(settings: QuickBookingSettings, persist = true): QuickBookingSettings {
    this.quickBookingSettings.set(settings.listing_id, settings);
    if (persist) this.saveToDisk();
    return settings;
  }

  public saveBookingPriceQuote(quote: BookingPriceQuote): BookingPriceQuote {
    this.bookingPriceQuotes.set(quote.id, quote);
    this.saveToDisk();
    return quote;
  }

  public getBookingPriceQuote(quoteId: string): BookingPriceQuote | undefined {
    return this.bookingPriceQuotes.get(quoteId);
  }

  public cleanupExpiredHoldsAndOtps(): { expiredHolds: number; expiredBookings: number; expiredOtps: number } {
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    let expiredHolds = 0;
    let expiredBookings = 0;
    let expiredOtps = 0;

    for (const [id, h] of this.holds.entries()) {
      if (h.is_active && new Date(h.expires_at).getTime() <= nowMs) {
        this.holds.set(id, { ...h, is_active: false, status: 'expired', updated_at: now });
        expiredHolds++;
      }
    }

    for (const [id, b] of this.bookings.entries()) {
      if (b.status === 'hold_pending') {
        const linkedHold = b.hold_id ? this.holds.get(b.hold_id) : undefined;
        const timeoutMs =
          b.source === 'quick_book' || b.booking_type === 'instant'
            ? (this.settings.quickBookHoldMinutes || 5) * 60_000
            : (this.settings.temporaryHoldMinutes || 10) * 60_000;
        const createdMs = new Date(b.created_at).getTime();
        const isExpired = linkedHold
          ? !linkedHold.is_active || new Date(linkedHold.expires_at).getTime() <= nowMs
          : nowMs - createdMs > timeoutMs;

        if (isExpired) {
          this.bookings.set(id, {
            ...b,
            status: 'cancelled_by_admin',
            cancellation_reason: 'Hold reservation expired',
            updated_at: now,
          });
          expiredBookings++;
        }
      }
    }

    for (const [phone, list] of this.otps.entries()) {
      const active = list.filter(otp => otp.expires_at > now);
      expiredOtps += (list.length - active.length);
      this.otps.set(phone, active);
    }

    if (expiredHolds > 0 || expiredBookings > 0 || expiredOtps > 0) {
      this.saveToDisk();
    }

    return { expiredHolds, expiredBookings, expiredOtps };
  }

  public getActiveHoldsForSpace(spaceId: string): BookingHold[] {
    const now = Date.now();
    const result: BookingHold[] = [];
    for (const h of this.holds.values()) {
      if (h.space_id === spaceId && h.is_active && new Date(h.expires_at).getTime() > now) {
        result.push(h);
      }
    }
    return result;
  }

  // =============================================================
  // PRICING ENGINE
  // =============================================================
  public calculatePricing(
    space: ParkingSpace,
    startTime: string,
    endTime: string,
    customCommissionRate?: number | null,
    opts?: { instantProrate?: boolean }
  ) {
    const startMs = new Date(startTime).getTime();
    const endMs = new Date(endTime).getTime();
    const durationMinutes = Math.max(15, Math.round((endMs - startMs) / 60_000));
    const exactHours = Math.max(0.25, Math.round((durationMinutes / 60) * 100) / 100);
    const diffHours = opts?.instantProrate
      ? exactHours
      : Math.max(1, Math.ceil((endMs - startMs) / (1000 * 60 * 60)));

    let baseAmount = 0;
    if (diffHours >= 24 && space.daily_rate) {
      const days = Math.floor(diffHours / 24);
      const remainingHours = diffHours % 24;
      baseAmount = Math.round(((days * space.daily_rate) + (remainingHours * space.hourly_rate)) * 100) / 100;
    } else {
      baseAmount = Math.round(diffHours * space.hourly_rate * 100) / 100;
    }

    const hostCustomRate = this.providerProfiles.get(space.provider_id)?.commission_rate;
    const resolvedRate =
      typeof customCommissionRate === 'number' && !isNaN(customCommissionRate) && customCommissionRate >= 0
        ? customCommissionRate
        : typeof hostCustomRate === 'number' && !isNaN(hostCustomRate) && hostCustomRate >= 0
          ? hostCustomRate
          : this.settings.platformCommissionRate ?? 0.10;

    // ParkXora integer-paise marketplace split:
    // Customer pays 100% of displayed baseAmount (convenience fee = ₹0).
    // ParkXora commission = resolvedRate * baseAmount; Owner share = baseAmount - platformFee.
    const grossAmountPaise = Math.round(baseAmount * 100);
    const commissionPct = Math.round(resolvedRate * 10000) / 100;
    const commissionBps = Math.round(commissionPct * 100);
    const platformCommissionPaise = Math.round((grossAmountPaise * commissionBps) / 10000);
    const ownerSharePaise = grossAmountPaise - platformCommissionPaise;

    const platformFee = platformCommissionPaise / 100;
    const gstRate = 0;
    const taxAmount = 0;
    const totalAmount = grossAmountPaise / 100;
    const providerPayoutAmount = ownerSharePaise / 100;

    return {
      totalHours: diffHours,
      baseAmount: totalAmount,
      platformFee,
      taxAmount,
      totalAmount,
      providerPayoutAmount,
      commissionRateApplied: resolvedRate,
      commissionPercentage: commissionPct,
      gstRateApplied: gstRate,
      grossAmountPaise,
      platformCommissionPaise,
      ownerSharePaise,
      customerConvenienceFeePaise: 0,
    };
  }

  // =============================================================
  // BOOKINGS MANAGEMENT
  // =============================================================
  public createBooking(booking: Booking, persist = true): Booking {
    const customer = this.profiles.get(booking.customer_id);
    const space = this.spaces.get(booking.space_id);
    const provider =
      (booking.provider_id ? this.providerProfiles.get(booking.provider_id) : undefined) ||
      (space?.provider_id ? this.providerProfiles.get(space.provider_id) : undefined);
    const bookingWithPrivacy: Booking = {
      ...booking,
      booking_customer_reference: booking.booking_customer_reference || generateBookingCustomerReference(),
      customer_display_name: booking.customer_display_name || maskCustomerDisplayName(customer?.full_name),
      customer_public_id: booking.customer_public_id || customer?.customer_public_id || undefined,
      space_public_id: booking.space_public_id || space?.space_public_id,
      owner_public_id: booking.owner_public_id || space?.owner_public_id || provider?.owner_public_id,
    };
    this.bookings.set(booking.id, bookingWithPrivacy);
    if (persist) this.saveToDisk();
    return bookingWithPrivacy;
  }

  private hydrateBookingPublicIds(b: Booking, includeCustomerProfile = true): Booking {
    const space = this.spaces.get(b.space_id) || b.space;
    const customer = this.profiles.get(b.customer_id) || b.customer;
    const provider =
      this.providerProfiles.get(b.provider_id) ||
      (space?.provider_id ? this.providerProfiles.get(space.provider_id) : undefined);

    return {
      ...b,
      customer_public_id: b.customer_public_id || customer?.customer_public_id || undefined,
      owner_public_id: b.owner_public_id || space?.owner_public_id || provider?.owner_public_id || undefined,
      space_public_id: b.space_public_id || space?.space_public_id || undefined,
      space,
      vehicle: this.vehicles.get(b.vehicle_id) || b.vehicle,
      customer: includeCustomerProfile ? customer : undefined,
    };
  }

  public getBookingById(id: string): Booking | undefined {
    const b = this.bookings.get(id);
    if (!b) return undefined;
    return this.hydrateBookingPublicIds(b, true);
  }

  public getBookingsByCustomer(customerId: string): Booking[] {
    return Array.from(this.bookings.values())
      .filter(b => b.customer_id === customerId)
      .map(b => this.hydrateBookingPublicIds(b, false))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public getBookingsByProvider(providerId: string): Booking[] {
    return Array.from(this.bookings.values())
      .filter(b => b.provider_id === providerId)
      .map(b => this.hydrateBookingPublicIds(b, false))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public getBookingsBySpace(spaceId: string): Booking[] {
    return Array.from(this.bookings.values())
      .filter(b => b.space_id === spaceId)
      .map(b => this.hydrateBookingPublicIds(b, false))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public getAllBookings(): Booking[] {
    return Array.from(this.bookings.values())
      .map(b => this.hydrateBookingPublicIds(b, true))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public updateBookingStatus(id: string, status: BookingStatus, reason?: string): Booking | null {
    const existing = this.bookings.get(id);
    if (!existing) return null;
    const updated: Booking = {
      ...existing,
      status,
      booking_state:
        status === 'payment_failed' || status === 'expired' || status.includes('cancelled')
          ? 'cancelled'
          : status === 'confirmed' || status === 'active'
            ? 'confirmed'
            : status === 'completed'
              ? 'completed'
              : existing.booking_state,
      payment_status:
        status === 'payment_failed' ? 'failed' : existing.payment_status,
      checkout_status:
        status === 'payment_failed' || status === 'expired' || status.includes('cancelled')
          ? 'CANCELLED'
          : existing.checkout_status,
      occupancy_status:
        status === 'payment_failed' || status === 'expired' || status.includes('cancelled')
          ? 'vacant_confirmed'
          : existing.occupancy_status,
      cancellation_reason: reason || existing.cancellation_reason,
      cancelled_at: status.includes('cancelled') ? new Date().toISOString() : existing.cancelled_at,
      check_out_at: status === 'completed' ? new Date().toISOString() : existing.check_out_at,
      updated_at: new Date().toISOString(),
    };
    this.bookings.set(id, updated);
    this.saveToDisk();
    return updated;
  }

  private validateAndAutoExpireForCheckIn(
    b: Booking,
    nowMs: number = Date.now()
  ): { allowed: true } | { allowed: false; error: string; booking?: Booking } {
    const checkInEval = evaluateCheckInWindow(b, nowMs);
    if (checkInEval.allowed) {
      return { allowed: true };
    }

    if (checkInEval.reason === 'expired' && isUncheckedInExpiredBooking(b, nowMs)) {
      const nowIso = new Date(nowMs).toISOString();
      const expired: Booking = {
        ...b,
        status: 'expired',
        booking_state: 'cancelled',
        checkout_status: 'CANCELLED',
        occupancy_status: 'vacant_confirmed',
        gate_status: 'checked_out',
        departure_confirmed_at: b.departure_confirmed_at || nowIso,
        updated_at: nowIso,
      };
      this.bookings.set(b.id, expired);
      this.recordAuditLog({
        operator_email: 'system@parkbnb.in',
        action: 'RESERVATION_AUTO_EXPIRED',
        category: 'booking',
        target_id: b.id,
        target_name: b.booking_reference,
        details: `Reservation expired automatically after booked window ended (${b.end_time}) without check-in.`,
      });
      this.saveToDisk();
      return {
        allowed: false,
        error: checkInEval.errorMessage || 'Booking expired after end time.',
        booking: expired,
      };
    }

    return {
      allowed: false,
      error: checkInEval.errorMessage || 'Check-in is not allowed for this booking.',
    };
  }

  public hostCheckInBooking(bookingId: string, hostId: string): { success: boolean; error?: string; booking?: Booking } {
    const b = this.bookings.get(bookingId);
    if (!b) return { success: false, error: 'Booking reservation not found.' };
    if (b.provider_id !== hostId) return { success: false, error: 'Unauthorized to manage clearance for this booking.' };

    const gateEval = this.validateAndAutoExpireForCheckIn(b, Date.now());
    if (!gateEval.allowed) {
      return { success: false, error: gateEval.error, booking: gateEval.booking };
    }

    const nowIso = new Date().toISOString();
    const updated: Booking = {
      ...b,
      status: 'active',
      check_in_at: nowIso,
      updated_at: nowIso,
    };
    this.bookings.set(bookingId, updated);

    this.recordAuditLog({
      operator_email: 'host@parkbnb.in',
      action: 'DRIVER_GATE_CHECK_IN',
      category: 'booking',
      target_id: bookingId,
      target_name: b.booking_reference,
      details: `Gate entry granted for vehicle ${b.vehicle?.registration_number || 'Cleared Plate'}. Slot assigned: ${b.space?.identifier}`,
    });

    return { success: true, booking: updated };
  }

  public hostCheckOutBooking(bookingId: string, hostId: string): { success: boolean; error?: string; booking?: Booking; overstayMinutes?: number; overstayAmount?: number } {
    const b = this.bookings.get(bookingId);
    if (!b) return { success: false, error: 'Booking reservation not found.' };
    if (b.provider_id !== hostId) return { success: false, error: 'Unauthorized to manage clearance for this booking.' };
    if (b.status !== 'active') return { success: false, error: `Only active parked vehicles can be checked out (current status: ${b.status}).` };

    const nowMs = Date.now();
    const endMs = new Date(b.end_time).getTime();
    let overstayMinutes = 0;
    let overstayAmount = 0;
    if (nowMs > endMs) {
      overstayMinutes = Math.ceil((nowMs - endMs) / (1000 * 60));
      const overstayHours = Math.ceil(overstayMinutes / 60);
      const hourly = b.space?.hourly_rate || 40;
      overstayAmount = overstayHours * hourly;
    }

    const updated: Booking = {
      ...b,
      status: 'completed',
      check_out_at: new Date().toISOString(),
      overstay_minutes: overstayMinutes > 0 ? overstayMinutes : null,
      overstay_amount: overstayAmount > 0 ? overstayAmount : null,
      updated_at: new Date().toISOString(),
    };
    this.bookings.set(bookingId, updated);

    this.recordAuditLog({
      operator_email: 'host@parkbnb.in',
      action: 'DRIVER_GATE_CHECK_OUT',
      category: 'booking',
      target_id: bookingId,
      target_name: b.booking_reference,
      details: `Driver departed gate. Slot ${b.space?.identifier} released back to inventory.`,
    });

    return { success: true, booking: updated, overstayMinutes, overstayAmount };
  }

  public customerCheckInBooking(bookingId: string, customerId: string): { success: boolean; error?: string; booking?: Booking } {
    const b = this.bookings.get(bookingId);
    if (!b) return { success: false, error: 'Booking reservation not found.' };
    if (b.customer_id !== customerId) return { success: false, error: 'Unauthorized to check in this reservation.' };

    const gateEval = this.validateAndAutoExpireForCheckIn(b, Date.now());
    if (!gateEval.allowed) {
      return { success: false, error: gateEval.error, booking: gateEval.booking };
    }

    const nowIso = new Date().toISOString();
    const updated: Booking = {
      ...b,
      status: 'active',
      check_in_at: nowIso,
      updated_at: nowIso,
    };
    this.bookings.set(bookingId, updated);

    this.recordAuditLog({
      operator_email: 'customer',
      action: 'DRIVER_SELF_CHECK_IN',
      category: 'booking',
      target_id: bookingId,
      target_name: b.booking_reference,
      details: `Driver self-checked in at gate for vehicle ${b.vehicle?.registration_number || 'Plate'}. Slot assigned: ${b.space?.identifier}`,
    });

    return { success: true, booking: updated };
  }

  public customerCheckOutBooking(
    bookingId: string,
    customerId: string,
    overstayParams?: { overstayMinutes: number; overstayCharge: number }
  ): { success: boolean; error?: string; booking?: Booking; overstayMinutes?: number; overstayAmount?: number } {
    const b = this.bookings.get(bookingId);
    if (!b) return { success: false, error: 'Booking reservation not found.' };
    if (b.customer_id !== customerId) return { success: false, error: 'Unauthorized to check out this reservation.' };
    if (b.status !== 'active') return { success: false, error: `Only actively parked vehicles can be checked out (current status: ${b.status}).` };

    const nowMs = Date.now();
    const endMs = new Date(b.end_time).getTime();
    let overstayMinutes = overstayParams?.overstayMinutes || 0;
    let overstayAmount = overstayParams?.overstayCharge || 0;

    if (!overstayMinutes && nowMs > endMs) {
      overstayMinutes = Math.ceil((nowMs - endMs) / (1000 * 60));
      const overstayHours = Math.ceil(overstayMinutes / 60);
      const hourly = b.space?.hourly_rate || 40;
      overstayAmount = overstayHours * hourly;
    }

    const updated: Booking = {
      ...b,
      status: 'completed',
      check_out_at: new Date().toISOString(),
      overstay_minutes: overstayMinutes > 0 ? overstayMinutes : null,
      overstay_amount: overstayAmount > 0 ? overstayAmount : null,
      updated_at: new Date().toISOString(),
    };
    this.bookings.set(bookingId, updated);

    this.recordAuditLog({
      operator_email: 'customer',
      action: 'DRIVER_SELF_CHECK_OUT',
      category: 'booking',
      target_id: bookingId,
      target_name: b.booking_reference,
      details: `Driver confirmed departure. Slot ${b.space?.identifier} released back to inventory.${overstayMinutes > 0 ? ` Overstay: ${overstayMinutes}m (Extra: ₹${overstayAmount})` : ''}`,
    });

    return { success: true, booking: updated, overstayMinutes, overstayAmount };
  }

  public forceCompleteBooking(bookingId: string, reason?: string, operatorEmail = 'admin@parkbnb.in'): Booking | null {
    const b = this.bookings.get(bookingId);
    if (!b) return null;

    const updated = this.updateBookingStatus(bookingId, 'completed', reason || 'Manually completed by Admin operator');
    this.recordAuditLog({
      operator_email: operatorEmail,
      action: 'BOOKING_FORCE_COMPLETED',
      category: 'booking',
      target_id: bookingId,
      target_name: b.booking_reference,
      details: reason || 'Operator triggered manual clearance and spot release.',
    });
    return updated;
  }

  public adminCancelAndRefund(bookingId: string, reason: string, operatorEmail = 'admin@parkbnb.in'): Booking | null {
    const b = this.bookings.get(bookingId);
    if (!b) return null;

    const updated = this.updateBookingStatus(bookingId, 'cancelled_by_admin', reason);

    this.recordLedgerEntry({
      booking_id: b.id,
      entry_type: 'REFUND_CUSTOMER',
      debit_account: 'PLATFORM_UNEARNED',
      credit_account: 'GATEWAY_ESCROW:RAZORPAY',
      amount: b.total_amount,
      currency: 'INR',
      description: `Admin cancel and full refund for ${b.booking_reference}: ${reason}`,
      reference_id: `REF-${b.booking_reference}`,
    });

    this.recordAuditLog({
      operator_email: operatorEmail,
      action: 'BOOKING_CANCELLED_REFUNDED',
      category: 'booking',
      target_id: bookingId,
      target_name: b.booking_reference,
      details: `Issued 100% full refund of ₹${b.total_amount.toFixed(2)}. Reason: ${reason}`,
    });

    return updated;
  }

  public extendBooking(bookingId: string, additionalHours: number): Booking | null {
    const existing = this.bookings.get(bookingId);
    if (!existing) return null;

    const currentEnd = new Date(existing.end_time).getTime();
    const newEnd = new Date(currentEnd + additionalHours * 3600 * 1000).toISOString();

    const space = this.spaces.get(existing.space_id);
    const hourlyRate = space?.hourly_rate || 50;
    const additionalAmount = Math.round(hourlyRate * additionalHours * 100) / 100;
    const rate =
      this.providerProfiles.get(existing.provider_id)?.commission_rate ??
      this.settings.platformCommissionRate ??
      0.10;
    const grossPaise = Math.round(additionalAmount * 100);
    const bps = Math.round(rate * 10000);
    const feePaise = Math.round((grossPaise * bps) / 10000);
    const ownerPaise = grossPaise - feePaise;

    const updated: Booking = {
      ...existing,
      end_time: newEnd,
      total_amount: Math.round((existing.total_amount + grossPaise / 100) * 100) / 100,
      platform_fee: Math.round((existing.platform_fee + feePaise / 100) * 100) / 100,
      provider_payout_amount: Math.round((existing.provider_payout_amount + ownerPaise / 100) * 100) / 100,
      updated_at: new Date().toISOString(),
    };

    this.bookings.set(bookingId, updated);
    this.saveToDisk();
    return updated;
  }

  // =============================================================
  // FINANCIAL LEDGER
  // =============================================================
  public recordLedgerEntry(entry: Omit<FinancialLedgerEntry, 'id' | 'created_at'>): FinancialLedgerEntry {
    const record: FinancialLedgerEntry = {
      id: 'led-' + Math.random().toString(36).substring(2, 9),
      ...entry,
      created_at: new Date().toISOString(),
    };
    this.ledger.push(record);
    this.saveToDisk();
    return record;
  }

  public getLedgerEntries(): FinancialLedgerEntry[] {
    return [...this.ledger].reverse();
  }

  public getProviderLedger(providerId: string): FinancialLedgerEntry[] {
    const accountTag = `PROVIDER_ESCROW:${providerId}`;
    return this.ledger
      .filter(e => e.debit_account === accountTag || e.credit_account === accountTag)
      .reverse();
  }

  public getAdminCommissionSummary(
    ledgerOverride?: FinancialLedgerEntry[],
    bookingsOverride?: Booking[],
    defaultRateOverride?: number,
    gstRateOverride?: number
  ): AdminCommissionSummary {
    const entries = ledgerOverride || this.ledger;
    const bookingsList = bookingsOverride || Array.from(this.bookings.values());
    const round2 = (n: number) => Math.round(n * 100) / 100;

    const grossCollections = round2(
      entries
        .filter((e) => e.entry_type === 'CUSTOMER_PAYMENT')
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );

    const eligibleBookings = bookingsList.filter(
      (b) => b.status === 'confirmed' || b.status === 'active' || b.status === 'completed'
    );
    const commissionFeeOnly = round2(
      eligibleBookings.reduce((s, b) => s + Number(b.platform_fee || 0), 0)
    );
    const taxCollectedOnly = round2(
      eligibleBookings.reduce((s, b) => s + Number(b.tax_amount || 0), 0)
    );

    const commissionCredits = round2(
      entries
        .filter((e) => e.entry_type === 'PLATFORM_COMMISSION' || e.credit_account === 'PLATFORM_REVENUE')
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );
    const commissionReversed = round2(
      entries
        .filter((e) => e.entry_type === 'COMMISSION_REVERSAL')
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );

    // Fallback to booking sums if ledger entries haven't been backfilled for seed/historical bookings
    const grossCommissionAndTaxEarned =
      commissionCredits > 0 ? commissionCredits : round2(commissionFeeOnly + taxCollectedOnly);
    const netCommissionEarned = round2(Math.max(0, grossCommissionAndTaxEarned - commissionReversed));

    const adminAccountSettled = round2(
      entries
        .filter(
          (e) =>
            e.debit_account === 'PLATFORM_REVENUE' &&
            (e.credit_account.startsWith('ADMIN_BANK_SETTLEMENT') || e.entry_type === 'ADJUSTMENT')
        )
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );

    const adminAccountBalance = round2(Math.max(0, netCommissionEarned - adminAccountSettled));

    const providerEscrowPayable = round2(
      entries
        .filter((e) => e.entry_type === 'PROVIDER_PAYABLE')
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );
    const providerPayoutsDisbursed = round2(
      entries
        .filter((e) => e.entry_type === 'PROVIDER_PAYOUT')
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );
    const totalRefundsDisbursed = round2(
      entries
        .filter((e) => e.entry_type === 'REFUND_CUSTOMER')
        .reduce((s, e) => s + Number(e.amount || 0), 0)
    );

    const pendingHostPayouts = round2(
      Math.max(0, providerEscrowPayable - providerPayoutsDisbursed)
    );

    return {
      defaultCommissionRate: defaultRateOverride ?? this.settings.platformCommissionRate ?? 0.10,
      gstRate: gstRateOverride ?? this.settings.gstRate ?? 0,
      grossCollections: grossCollections > 0 ? grossCollections : round2(eligibleBookings.reduce((s, b) => s + Number(b.total_amount || 0), 0)),
      grossCommissionAndTaxEarned,
      commissionFeeOnly,
      taxCollectedOnly,
      commissionReversed,
      netCommissionEarned,
      adminAccountSettled,
      adminAccountBalance,
      providerEscrowPayable,
      providerPayoutsDisbursed,
      pendingHostPayouts,
      totalRefundsDisbursed,
    };
  }

  public settleAdminCommission(params: {
    amount: number;
    method: 'NEFT' | 'IMPS' | 'UPI' | 'TREASURY';
    destinationAccount: string;
    operatorEmail: string;
    notes?: string;
  }): { entry: FinancialLedgerEntry; reference: string } {
    const summary = this.getAdminCommissionSummary();
    const cleanAmount = Math.round(Number(params.amount || 0) * 100) / 100;
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      throw new Error('Settlement amount must be greater than ₹0.');
    }
    if (cleanAmount > summary.adminAccountBalance + 0.01) {
      throw new Error(
        `Insufficient available Admin Commission balance (Available: ₹${summary.adminAccountBalance.toFixed(2)}).`
      );
    }

    const reference = `ADM-${params.method}-${Math.random().toString(36).substring(2, 9).toUpperCase()}`;
    const entry = this.recordLedgerEntry({
      entry_type: 'ADJUSTMENT',
      debit_account: 'PLATFORM_REVENUE',
      credit_account: `ADMIN_BANK_SETTLEMENT:${params.method}`,
      amount: cleanAmount,
      currency: 'INR',
      description: `Admin commission settled to ${params.destinationAccount} (${params.method})${params.notes ? ` — ${params.notes}` : ''}`,
      reference_id: reference,
    });

    this.recordAuditLog({
      operator_email: params.operatorEmail,
      action: 'ADMIN_COMMISSION_SETTLED',
      category: 'financial',
      target_id: reference,
      target_name: params.destinationAccount,
      details: `Transferred ₹${cleanAmount.toFixed(2)} of earned platform commission to Admin settlement account (${params.method}: ${params.destinationAccount}).`,
    });

    return { entry, reference };
  }

  public updateSupportTicket(
    ticketId: string,
    updates: Partial<SupportTicket>
  ): SupportTicket | null {
    const idx = this.tickets.findIndex((t) => t.id === ticketId);
    if (idx === -1) return null;
    const updated: SupportTicket = {
      ...this.tickets[idx],
      ...updates,
      updated_at: new Date().toISOString(),
    };
    this.tickets[idx] = updated;
    this.saveToDisk();
    return updated;
  }

  // =============================================================
  // REVIEWS & TICKETS
  // =============================================================
  public getAllReviews(): Review[] {
    return this.reviews;
  }

  public getReviewsBySpace(spaceId: string): Review[] {
    return this.reviews
      .filter(r => (r.space_id === spaceId || r.space_id === this.spaces.get(spaceId)?.id) && r.is_approved)
      .map(r => ({ ...r, customer: this.profiles.get(r.customer_id) }));
  }

  public addReview(review: Omit<Review, 'id' | 'created_at'> & { id?: string }): Review {
    const existingIdx = this.reviews.findIndex(r => (review.id && r.id === review.id) || (review.booking_id && r.booking_id === review.booking_id));
    const r: Review = {
      id: review.id || 'rev-' + Math.random().toString(36).substring(2, 9),
      ...review,
      created_at: new Date().toISOString(),
    };
    if (existingIdx >= 0) {
      this.reviews[existingIdx] = { ...this.reviews[existingIdx], ...r };
    } else {
      this.reviews.push(r);
    }
    this.saveToDisk();
    return r;
  }

  public createSupportTicket(ticket: Omit<SupportTicket, 'id' | 'created_at' | 'updated_at'>): SupportTicket {
    const t: SupportTicket = {
      id: 'tkt-' + Math.random().toString(36).substring(2, 9),
      ...ticket,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    this.tickets.push(t);
    this.saveToDisk();
    return t;
  }

  public getTicketsByUser(userId: string): SupportTicket[] {
    return this.tickets.filter(t => t.user_id === userId).reverse();
  }

  public getAllTickets(): SupportTicket[] {
    return [...this.tickets].reverse();
  }

  // =============================================================
  // PLATFORM SETTINGS & AUDIT TRAIL
  // =============================================================
  public getListingTitleOptions(): string[] {
    return this.settings.listingTitleOptions && this.settings.listingTitleOptions.length > 0
      ? [...this.settings.listingTitleOptions]
      : [
          'Covered Basement Parking Bay',
          'Prime Surface Parking Slot with Security',
          'Residential Gated Stilt Parking',
          'Covered Parking Bay with EV Charging Socket',
          'Commercial Multi-Level Parking Slot',
          'Secure Overnight Parking Bay',
          'Private Driveway Parking Space',
          'Open-Air Visitor Parking Bay',
        ];
  }

  public addListingTitleOption(title: string, operatorEmail = 'admin@parkbnb.in'): string[] {
    const trimmed = title.trim();
    if (!trimmed) return this.getListingTitleOptions();
    if (!this.settings.listingTitleOptions) {
      this.settings.listingTitleOptions = this.getListingTitleOptions();
    }
    if (!this.settings.listingTitleOptions.some(t => t.toLowerCase() === trimmed.toLowerCase())) {
      this.settings.listingTitleOptions.push(trimmed);
      this.recordAuditLog({
        operator_email: operatorEmail,
        action: 'LISTING_TITLE_OPTION_ADDED',
        category: 'settings',
        details: `Added listing title option: "${trimmed}"`,
      });
    }
    return [...this.settings.listingTitleOptions];
  }

  public updateListingTitleOption(oldTitle: string, newTitle: string, operatorEmail = 'admin@parkbnb.in'): string[] {
    const trimmedOld = oldTitle.trim();
    const trimmedNew = newTitle.trim();
    if (!trimmedNew) return this.getListingTitleOptions();
    if (!this.settings.listingTitleOptions) {
      this.settings.listingTitleOptions = this.getListingTitleOptions();
    }
    const idx = this.settings.listingTitleOptions.findIndex(t => t.toLowerCase() === trimmedOld.toLowerCase());
    if (idx !== -1) {
      this.settings.listingTitleOptions[idx] = trimmedNew;
      this.recordAuditLog({
        operator_email: operatorEmail,
        action: 'LISTING_TITLE_OPTION_UPDATED',
        category: 'settings',
        details: `Updated listing title option from "${trimmedOld}" to "${trimmedNew}"`,
      });
    }
    return [...this.settings.listingTitleOptions];
  }

  public removeListingTitleOption(title: string, operatorEmail = 'admin@parkbnb.in'): string[] {
    const trimmed = title.trim();
    if (!this.settings.listingTitleOptions) {
      this.settings.listingTitleOptions = this.getListingTitleOptions();
    }
    if (this.settings.listingTitleOptions.length > 1) {
      this.settings.listingTitleOptions = this.settings.listingTitleOptions.filter(
        t => t.toLowerCase() !== trimmed.toLowerCase()
      );
      this.recordAuditLog({
        operator_email: operatorEmail,
        action: 'LISTING_TITLE_OPTION_REMOVED',
        category: 'settings',
        details: `Removed listing title option: "${trimmed}"`,
      });
    }
    return [...this.settings.listingTitleOptions];
  }

  public updateProviderPayoutDetails(providerId: string, details: Partial<ProviderProfile>): ProviderProfile | undefined {
    const existing = this.providerProfiles.get(providerId);
    if (!existing) return undefined;
    const updated = {
      ...existing,
      ...details,
      updated_at: new Date().toISOString(),
    };
    this.providerProfiles.set(providerId, updated);
    this.saveToDisk();
    return updated;
  }

  public getPlatformSettings(): PlatformSettings {
    return { ...this.settings };
  }

  public updatePlatformSettings(newSettings: Partial<PlatformSettings>, operatorEmail = 'admin@parkbnb.in'): PlatformSettings {
    this.settings = { ...this.settings, ...newSettings };
    const commStore = (globalThis as Record<string, any>).__parkxoraCommissionStore;
    if (commStore?.settings && typeof newSettings.platformCommissionRate === 'number') {
      commStore.settings.default_commission_percentage = Math.round(newSettings.platformCommissionRate * 10000) / 100;
    }
    this.recordAuditLog({
      operator_email: operatorEmail,
      action: 'PLATFORM_SETTINGS_UPDATED',
      category: 'settings',
      details: `Updated platform configuration: ${JSON.stringify(newSettings)}`,
    });
    this.saveToDisk();
    return { ...this.settings };
  }

  public recordAuditLog(entry: Omit<AuditLogEntry, 'id' | 'timestamp'>): AuditLogEntry {
    const record: AuditLogEntry = {
      id: 'aud-' + Math.random().toString(36).substring(2, 9),
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.auditLogs.unshift(record);
    this.saveToDisk();
    return record;
  }

  public getAuditLogs(): AuditLogEntry[] {
    return [...this.auditLogs];
  }

  // =============================================================
  // PROFILE & ACCOUNT (DPDP ACT 2023)
  // =============================================================
  public updateProfileDetails(userId: string, data: {
    fullName?: string;
    full_name?: string;
    phone?: string;
    email?: string;
    notification_preferences?: { push_enabled?: boolean; in_app_enabled?: boolean };
  }): Profile | undefined {
    const profile = this.profiles.get(userId);
    if (!profile) return undefined;
    const name = data.fullName ?? data.full_name;
    if (name !== undefined) profile.full_name = name;
    if (data.phone !== undefined) profile.phone = data.phone;
    if (data.email !== undefined) profile.email = data.email;
    profile.updated_at = new Date().toISOString();
    this.profiles.set(userId, profile);
    this.saveToDisk();
    return profile;
  }

  public requestAccountDeletion(userId: string, reason: string): { success: boolean; error?: string; message?: string } {
    const profile = this.profiles.get(userId);
    if (!profile) return { success: false, error: 'User profile not found.' };
    this.deletionRequests.set(userId, {
      userId,
      reason,
      requestedAt: new Date().toISOString(),
      status: 'pending',
    });
    this.recordAuditLog({
      operator_email: profile.email || 'customer@parkbnb.in',
      action: 'CUSTOMER_DELETION_REQUESTED',
      category: 'privacy',
      details: "Customer " + profile.id + " submitted DPDP account erasure request: " + reason,
    });
    this.saveToDisk();
    return { success: true, message: 'Account deletion request submitted under DPDP Act 2023. Data privacy officer will process your request within 7 business days.' };
  }

  // =============================================================
  // NOTIFICATIONS (IN-APP)
  // =============================================================
  public getNotificationsByUser(userId: string): InAppNotification[] {
    const list: InAppNotification[] = [];
    for (const notif of this.notifications.values()) {
      if (notif.user_id === userId) {
        list.push({ ...notif });
      }
    }
    return list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public createNotification(data: Omit<InAppNotification, 'id' | 'created_at' | 'is_read'>): InAppNotification {
    const notif: InAppNotification = {
      id: 'notif_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
      user_id: data.user_id,
      title: data.title,
      message: data.message,
      type: data.type,
      link: data.link,
      is_read: false,
      created_at: new Date().toISOString(),
    };
    this.notifications.set(notif.id, notif);
    return notif;
  }

  public markNotificationRead(notificationId: string, userId: string): boolean {
    const notif = this.notifications.get(notificationId);
    if (!notif || notif.user_id !== userId) return false;
    notif.is_read = true;
    this.notifications.set(notificationId, notif);
    return true;
  }

  public markAllNotificationsRead(userId: string): number {
    let count = 0;
    for (const notif of this.notifications.values()) {
      if (notif.user_id === userId && !notif.is_read) {
        notif.is_read = true;
        this.notifications.set(notif.id, notif);
        count++;
      }
    }
    return count;
  }

  // =============================================================
  // REFUNDS & TRANSACTIONS
  // =============================================================
  public getRefundsByCustomer(customerId: string): RefundRecord[] {
    const list: RefundRecord[] = [];
    for (const r of this.refundRecords.values()) {
      if (r.customer_id === customerId) {
        list.push({ ...r });
      }
    }
    return list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public getAllRefunds(): RefundRecord[] {
    return Array.from(this.refundRecords.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  public requestCustomerRefund(params: {
    bookingId: string;
    customerId: string;
    reason: string;
    amount?: number;
  }): { success: boolean; refund?: RefundRecord; error?: string } {
    const booking = this.bookings.get(params.bookingId);
    if (!booking) {
      return { success: false, error: 'Booking reservation not found.' };
    }
    if (booking.customer_id !== params.customerId) {
      return { success: false, error: 'Unauthorized: Booking does not belong to your account.' };
    }

    for (const r of this.refundRecords.values()) {
      if (r.booking_id === params.bookingId && (r.status === 'requested' || r.status === 'processing')) {
        return { success: false, error: 'A refund request is already pending review for this reservation.' };
      }
    }

    const refundAmount = params.amount ?? booking.total_amount;
    const record: RefundRecord = {
      id: 'ref_' + Math.random().toString(36).substring(2, 9),
      booking_id: booking.id,
      booking_reference: booking.booking_reference,
      customer_id: params.customerId,
      amount: refundAmount,
      reason: params.reason,
      status: 'requested',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    this.refundRecords.set(record.id, record);

    this.createNotification({
      user_id: params.customerId,
      title: 'Refund Request Received',
      message: 'Your refund request of ₹' + refundAmount.toFixed(2) + ' for pass ' + booking.booking_reference + ' is being processed.',
      type: 'payment',
      link: '/account/payments',
    });

    this.recordAuditLog({
      operator_email: 'customer@parkbnb.in',
      action: 'CUSTOMER_REFUND_REQUESTED',
      category: 'financial',
      details: 'Customer requested refund of ₹' + refundAmount + ' for booking ' + booking.booking_reference + ': ' + params.reason,
    });

    return { success: true, refund: record };
  }

  // =============================================================
  // AVAILABILITY CALENDAR & MAINTENANCE BLOCKS
  // =============================================================
  public getAvailabilityBlocks(spaceId?: string): AvailabilityBlock[] {
    const list: AvailabilityBlock[] = [];
    for (const block of this.availabilityBlocks.values()) {
      if (!spaceId || block.space_id === spaceId) {
        list.push({ ...block });
      }
    }
    return list.sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
  }

  public getAvailabilityBlocksByProvider(providerId: string): AvailabilityBlock[] {
    const spaces = this.getSpacesByProvider(providerId);
    const spaceIds = new Set(spaces.map(s => s.id));
    const list: AvailabilityBlock[] = [];
    for (const block of this.availabilityBlocks.values()) {
      if (block.provider_id === providerId || spaceIds.has(block.space_id)) {
        list.push({ ...block });
      }
    }
    return list.sort((a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime());
  }

  public createAvailabilityBlock(params: {
    spaceId: string;
    providerId: string;
    startTime: string;
    endTime: string;
    reason: string;
    blockType?: 'full_day' | 'time_range' | 'multi_day' | 'recurring_closure';
    privateNote?: string;
  }): { success: boolean; block?: AvailabilityBlock; error?: string; conflictRefs?: string[] } {
    const space = this.spaces.get(params.spaceId);
    if (!space) {
      return { success: false, error: 'Parking space not found.' };
    }
    if (space.provider_id !== params.providerId) {
      return { success: false, error: 'Unauthorized: You do not own this parking space.' };
    }

    const reqStart = new Date(params.startTime).getTime();
    const reqEnd = new Date(params.endTime).getTime();

    if (isNaN(reqStart) || isNaN(reqEnd) || reqEnd <= reqStart) {
      return { success: false, error: 'Invalid time range: End time must be after start time.' };
    }

    const conflictRefs: string[] = [];
    for (const b of this.bookings.values()) {
      if (b.space_id === params.spaceId && (b.status === 'confirmed' || b.status === 'active')) {
        const bStart = new Date(b.start_time).getTime();
        const bEnd = new Date(b.end_time).getTime();
        if (reqStart < bEnd && reqEnd > bStart) {
          conflictRefs.push(b.booking_reference);
        }
      }
    }
    if (conflictRefs.length > 0) {
      return {
        success: false,
        conflictRefs,
        error: `Collision detected: Existing confirmed booking (${conflictRefs.join(', ')}) overlaps this block. Contact support or follow the cancellation policy rather than blocking over a confirmed reservation.`,
      };
    }

    const now = Date.now();
    for (const h of this.holds.values()) {
      if (h.space_id === params.spaceId && h.is_active && new Date(h.expires_at).getTime() > now) {
        const hStart = new Date(h.start_time).getTime();
        const hEnd = new Date(h.end_time).getTime();
        if (reqStart < hEnd && reqEnd > hStart) {
          return {
            success: false,
            error: 'A driver is currently completing checkout for this slot (active hold expires in under 10 minutes). Please wait until the hold finishes or expires.',
          };
        }
      }
    }

    const block: AvailabilityBlock = {
      id: crypto.randomUUID(),
      space_id: params.spaceId,
      provider_id: params.providerId,
      block_type: params.blockType || 'time_range',
      start_time: params.startTime,
      end_time: params.endTime,
      reason: params.reason,
      private_note: params.privateNote || params.reason,
      is_active: true,
      created_by: params.providerId,
      created_at: new Date().toISOString(),
    };

    this.availabilityBlocks.set(block.id, block);
    this.saveToDisk();

    this.recordAuditLog({
      operator_email: 'owner@parkbnb.in',
      action: 'AVAILABILITY_BLOCK_CREATED',
      category: 'space',
      details: 'Owner blocked space ' + space.identifier + ' (' + space.title + ') from ' + params.startTime + ' to ' + params.endTime + '. Reason: ' + params.reason,
    });

    return { success: true, block };
  }

  public saveAvailabilityBlockRecord(block: AvailabilityBlock): AvailabilityBlock {
    this.availabilityBlocks.set(block.id, block);
    this.saveToDisk();
    return block;
  }

  public deleteAvailabilityBlock(blockId: string, providerId?: string): boolean {
    const block = this.availabilityBlocks.get(blockId);
    if (!block) return false;
    if (providerId && block.provider_id !== providerId) {
      const space = this.spaces.get(block.space_id);
      if (!space || space.provider_id !== providerId) return false;
    }
    this.availabilityBlocks.delete(blockId);
    this.saveToDisk();
    return true;
  }

  public getWeeklyRules(spaceId: string): WeeklyScheduleRule[] {
    return this.weeklyScheduleRules.get(spaceId) || [];
  }

  public setWeeklyRules(spaceId: string, rules: WeeklyScheduleRule[]): void {
    this.weeklyScheduleRules.set(spaceId, rules);
    this.saveToDisk();
  }

  public recordAvailabilityAudit(entry: AvailabilityAuditLog): void {
    this.availabilityAuditLogs.unshift(entry);
    if (this.availabilityAuditLogs.length > 500) {
      this.availabilityAuditLogs = this.availabilityAuditLogs.slice(0, 500);
    }
    this.saveToDisk();
  }

  public getAvailabilityAuditLogs(spaceId?: string): AvailabilityAuditLog[] {
    if (!spaceId) return [...this.availabilityAuditLogs];
    return this.availabilityAuditLogs.filter((l) => l.space_id === spaceId);
  }

  // =============================================================
  // REVIEWS & MODERATION
  // =============================================================
  public getReviewsByProvider(providerId: string): (Review & { space?: ParkingSpace; customer?: Profile })[] {
    const spaces = this.getSpacesByProvider(providerId);
    const spaceMap = new Map<string, ParkingSpace>();
    spaces.forEach(s => {
      spaceMap.set(s.id, s);
      if (s.space_public_id) spaceMap.set(s.space_public_id, s);
    });
    const list: (Review & { space?: ParkingSpace; customer?: Profile })[] = [];

    for (const r of this.reviews) {
      const matchedSpace = spaceMap.get(r.space_id) || Array.from(this.spaces.values()).find(s => s.provider_id === providerId && (s.id === r.space_id || s.space_public_id === r.space_id));
      if (matchedSpace) {
        list.push({
          ...r,
          space: matchedSpace,
          customer: this.profiles.get(r.customer_id),
        });
      }
    }
    return list.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public addReviewResponse(
    reviewId: string,
    providerId: string,
    responseText: string
  ): { success: boolean; error?: string } {
    const review = this.reviews.find(r => r.id === reviewId);
    if (!review) {
      return { success: false, error: 'Review not found.' };
    }
    let space = this.spaces.get(review.space_id);
    if (!space) {
      space = Array.from(this.spaces.values()).find(s => s.id === review.space_id || s.space_public_id === review.space_id);
    }
    if (!space || space.provider_id !== providerId) {
      if ((review as any).space && (review as any).space.provider_id === providerId) {
        space = (review as any).space;
      } else {
        return { success: false, error: 'Unauthorized: You are not the owner of this reviewed parking space.' };
      }
    }

    const response: ReviewResponse = {
      id: 'resp_' + Math.random().toString(36).substring(2, 9),
      review_id: reviewId,
      provider_id: providerId,
      response_text: responseText,
      created_at: new Date().toISOString(),
    };

    review.response = response;
    // updated in place

    this.createNotification({
      user_id: review.customer_id,
      title: 'Parking Owner Replied to Your Review',
      message: 'The host of ' + (space?.title || 'Parking Space') + ' replied: "' + (responseText.slice(0, 80) + (responseText.length > 80 ? '...' : '')) + '"',
      type: 'booking',
      link: '/account/bookings/' + review.booking_id,
    });

    return { success: true };
  }

  public reportReview(reviewId: string, reason: string): { success: boolean; error?: string } {
    const review = this.reviews.find(r => r.id === reviewId);
    if (!review) {
      return { success: false, error: 'Review not found.' };
    }

    review.is_reported = true;
    review.report_reason = reason;
    // updated in place

    this.recordAuditLog({
      operator_email: 'owner@parkbnb.in',
      action: 'REVIEW_REPORTED_BY_OWNER',
      category: 'support',
      details: 'Review ' + reviewId + ' flagged as policy violation: "' + reason + '"',
    });

    return { success: true };
  }

  // =============================================================
  // REAL OPERATIONAL METRICS (WITH DATE RANGE SUPPORT)
  // =============================================================
  public getAdminMetrics(options?: { startDate?: string; endDate?: string }) {
    let filteredBookings = Array.from(this.bookings.values()).filter((b) =>
      isBookingPaymentConfirmed(b)
    );

    if (options?.startDate) {
      const startMs = new Date(options.startDate).getTime();
      filteredBookings = filteredBookings.filter(b => new Date(b.created_at).getTime() >= startMs);
    }
    if (options?.endDate) {
      const endMs = new Date(options.endDate).getTime();
      filteredBookings = filteredBookings.filter(b => new Date(b.created_at).getTime() <= endMs);
    }

    const totalCustomers = Array.from(this.profiles.values()).filter(p => p.role === 'customer').length;
    const activeCustomers = Array.from(this.profiles.values()).filter(p => p.role === 'customer' && p.status === 'active').length;
    const suspendedCustomers = Array.from(this.profiles.values()).filter(p => p.role === 'customer' && p.status === 'suspended').length;

    const totalProviders = Array.from(this.providerProfiles.values()).length;
    const verifiedOwners = Array.from(this.providerProfiles.values()).filter(p => p.verification_status === 'approved').length;
    const pendingOwnerVerification = Array.from(this.providerProfiles.values()).filter(p => p.verification_status === 'submitted' || p.verification_status === 'under_review').length;
    const rejectedOwners = Array.from(this.providerProfiles.values()).filter(p => p.verification_status === 'rejected').length;

    const allSpaces = Array.from(this.spaces.values());
    const totalListings = allSpaces.length;
    const activeListings = allSpaces.filter(s => s.status === 'approved' && s.is_active).length;
    const pendingListings = allSpaces.filter(s => s.status === 'submitted' || s.status === 'under_review').length;
    const rejectedListings = allSpaces.filter(s => s.status === 'rejected').length;

    const upcomingBookings = filteredBookings.filter(b => b.status === 'confirmed').length;
    const activeBookings = filteredBookings.filter(b => b.status === 'active').length;
    const completedBookings = filteredBookings.filter(b => b.status === 'completed').length;
    const cancelledBookings = filteredBookings.filter(b => b.status.includes('cancelled')).length;

    const eligibleRevenueBookings = filteredBookings.filter(b => b.status === 'completed' || b.status === 'confirmed' || b.status === 'active');
    const paymentTotals = eligibleRevenueBookings.reduce((sum, b) => sum + b.total_amount, 0);
    const adminCommissionFee = eligibleRevenueBookings.reduce((sum, b) => sum + (b.platform_fee || 0), 0);
    const adminTaxCollected = eligibleRevenueBookings.reduce((sum, b) => sum + (b.tax_amount || 0), 0);
    const platformRevenue = adminCommissionFee + adminTaxCollected;
    const ownerPayableBalance = eligibleRevenueBookings.reduce((sum, b) => sum + b.provider_payout_amount, 0);

    const overdueBookingsCount = filteredBookings.filter(
      (b) =>
        b.checkout_status === 'OVERDUE_UNCONFIRMED' ||
        b.checkout_status === 'OVERSTAY_CONFIRMED' ||
        b.occupancy_status === 'overstay_confirmed'
    ).length;

    const commissionSummary = this.getAdminCommissionSummary();
    const openDisputes = this.tickets.filter(t => t.status === 'open' || t.status === 'in_progress').length;
    const refundRequests = filteredBookings.filter(b => b.status === 'disputed' || b.status === 'cancelled_by_admin').length;

    let pendingHostPayouts = 0;
    for (const p of this.providerProfiles.values()) {
      const accountTag = `PROVIDER_ESCROW:${p.id}`;
      const credits = this.ledger.filter(e => e.credit_account === accountTag).reduce((sum, e) => sum + e.amount, 0);
      const debits = this.ledger.filter(e => e.debit_account === accountTag).reduce((sum, e) => sum + e.amount, 0);
      pendingHostPayouts += Math.max(0, credits - debits);
    }

    return {
      totalCustomers,
      activeCustomers,
      suspendedCustomers,
      totalProviders,
      totalParkingOwners: totalProviders,
      verifiedOwners,
      pendingOwnerVerification,
      pendingVerifications: pendingOwnerVerification + pendingListings,
      rejectedOwners,
      totalListings,
      activeListings,
      pendingListings,
      rejectedListings,
      availableParkingSpaces: activeListings,
      totalBookings: filteredBookings.length,
      upcomingBookings,
      activeBookings,
      completedBookings,
      cancelledBookings,
      confirmedBookings: upcomingBookings + completedBookings,
      disputedBookings: filteredBookings.filter(b => b.status === 'disputed').length,
      overdueBookingsCount,
      gmv: Math.round(paymentTotals * 100) / 100,
      paymentTotals: Math.round(paymentTotals * 100) / 100,
      grossTransactionVolume: Math.round(paymentTotals * 100) / 100,
      platformRevenue: Math.round(platformRevenue * 100) / 100,
      adminCommissionFee: Math.round(adminCommissionFee * 100) / 100,
      adminTaxCollected: Math.round(adminTaxCollected * 100) / 100,
      adminCommissionReversed: commissionSummary.commissionReversed,
      adminAccountSettled: commissionSummary.adminAccountSettled,
      adminAccountBalance: commissionSummary.adminAccountBalance,
      totalRefunded: commissionSummary.totalRefundsDisbursed,
      platformCommissionRate: this.settings.platformCommissionRate ?? 0.15,
      gstRate: this.settings.gstRate ?? 0.18,
      ownerPayableBalance: Math.round(ownerPayableBalance * 100) / 100,
      pendingPayouts: Math.round(pendingHostPayouts * 100) / 100,
      pendingHostPayouts: Math.round(pendingHostPayouts * 100) / 100,
      refundRequests,
      supportTickets: this.tickets.length,
      openDisputes,
      maintenanceMode: this.settings.emergencyMaintenanceMode,
    };
  }

  // -------------------------------------------------------------
  // LOCATION & GEOGRAPHIC HIERARCHY MANAGEMENT (LOCAL/OFFLINE STORE)
  // -------------------------------------------------------------
  private bootstrapDefaultLocations() {
    const now = new Date().toISOString();
    const indiaId = '11111111-1111-4111-a111-000000000001';
    if (!this.countries.has(indiaId)) {
      this.countries.set(indiaId, {
        id: indiaId,
        name: 'India',
        iso_code: 'IND',
        currency: 'INR',
        phone_code: '+91',
        is_active: true,
        created_at: now,
        updated_at: now,
      });
    }

    const defaultStates = [
      { id: '22222222-2222-4222-a222-000000000001', name: 'Gujarat', code: 'GJ' },
      { id: '22222222-2222-4222-a222-000000000002', name: 'Maharashtra', code: 'MH' },
      { id: '22222222-2222-4222-a222-000000000003', name: 'Delhi', code: 'DL' },
      { id: '22222222-2222-4222-a222-000000000004', name: 'Karnataka', code: 'KA' },
      { id: '22222222-2222-4222-a222-000000000005', name: 'Telangana', code: 'TS' },
      { id: '22222222-2222-4222-a222-000000000006', name: 'Tamil Nadu', code: 'TN' },
      { id: '22222222-2222-4222-a222-000000000007', name: 'West Bengal', code: 'WB' },
      { id: '22222222-2222-4222-a222-000000000008', name: 'Rajasthan', code: 'RJ' },
      { id: '22222222-2222-4222-a222-000000000009', name: 'Uttar Pradesh', code: 'UP' },
      { id: '22222222-2222-4222-a222-000000000010', name: 'Madhya Pradesh', code: 'MP' },
    ];
    for (const s of defaultStates) {
      if (!this.states.has(s.id)) {
        this.states.set(s.id, {
          id: s.id,
          country_id: indiaId,
          name: s.name,
          code: s.code,
          is_active: true,
          created_at: now,
          updated_at: now,
        });
      }
    }

    const defaultCities = [
      { id: 'b03bd0a4-87e6-47ed-93e4-022fd13ee226', state_id: '22222222-2222-4222-a222-000000000001', name: 'Ahmedabad', code: 'AMD', lat: 23.0225, lng: 72.5714 },
      { id: '8cd2dfe5-c167-471b-9b19-ebb64f63262e', state_id: '22222222-2222-4222-a222-000000000001', name: 'Surat', code: 'STV', lat: 21.1702, lng: 72.8311 },
      { id: '33333333-3333-4333-a333-000000000003', state_id: '22222222-2222-4222-a222-000000000001', name: 'Vadodara', code: 'BDQ', lat: 22.3072, lng: 73.1812 },
      { id: '33333333-3333-4333-a333-000000000004', state_id: '22222222-2222-4222-a222-000000000001', name: 'Rajkot', code: 'RAJ', lat: 22.3039, lng: 70.8022 },
      { id: '33333333-3333-4333-a333-000000000005', state_id: '22222222-2222-4222-a222-000000000002', name: 'Mumbai', code: 'BOM', lat: 19.0760, lng: 72.8777 },
      { id: '33333333-3333-4333-a333-000000000006', state_id: '22222222-2222-4222-a222-000000000002', name: 'Pune', code: 'PNQ', lat: 18.5204, lng: 73.8567 },
      { id: '33333333-3333-4333-a333-000000000007', state_id: '22222222-2222-4222-a222-000000000003', name: 'Delhi NCR', code: 'DEL', lat: 28.6139, lng: 77.2090 },
      { id: '33333333-3333-4333-a333-000000000008', state_id: '22222222-2222-4222-a222-000000000004', name: 'Bengaluru', code: 'BLR', lat: 12.9716, lng: 77.5946 },
      { id: '33333333-3333-4333-a333-000000000009', state_id: '22222222-2222-4222-a222-000000000005', name: 'Hyderabad', code: 'HYD', lat: 17.3850, lng: 78.4867 },
    ];
    for (const c of defaultCities) {
      if (!this.cities.has(c.id)) {
        this.cities.set(c.id, {
          id: c.id,
          state_id: c.state_id,
          country_id: indiaId,
          name: c.name,
          code: c.code,
          latitude: c.lat,
          longitude: c.lng,
          is_active: true,
          created_at: now,
          updated_at: now,
        });
      }
    }

    const defaultLocalities = [
      { id: '44444444-4444-4444-a444-000000000001', city_id: 'b03bd0a4-87e6-47ed-93e4-022fd13ee226', name: 'Bodakdev', postal_code: '380054', lat: 23.0338, lng: 72.5150 },
      { id: '44444444-4444-4444-a444-000000000002', city_id: 'b03bd0a4-87e6-47ed-93e4-022fd13ee226', name: 'Vastrapur', postal_code: '380015', lat: 23.0304, lng: 72.5298 },
      { id: '44444444-4444-4444-a444-000000000003', city_id: 'b03bd0a4-87e6-47ed-93e4-022fd13ee226', name: 'Satellite', postal_code: '380015', lat: 23.0270, lng: 72.5120 },
      { id: '44444444-4444-4444-a444-000000000004', city_id: 'b03bd0a4-87e6-47ed-93e4-022fd13ee226', name: 'Prahlad Nagar', postal_code: '380015', lat: 23.0124, lng: 72.5085 },
      { id: '44444444-4444-4444-a444-000000000005', city_id: 'b03bd0a4-87e6-47ed-93e4-022fd13ee226', name: 'SG Highway', postal_code: '380054', lat: 23.0504, lng: 72.5085 },
      { id: '44444444-4444-4444-a444-000000000006', city_id: '8cd2dfe5-c167-471b-9b19-ebb64f63262e', name: 'Vesu', postal_code: '395007', lat: 21.1418, lng: 72.7709 },
      { id: '44444444-4444-4444-a444-000000000007', city_id: '8cd2dfe5-c167-471b-9b19-ebb64f63262e', name: 'Adajan', postal_code: '395009', lat: 21.1926, lng: 72.7997 },
      { id: '44444444-4444-4444-a444-000000000008', city_id: '8cd2dfe5-c167-471b-9b19-ebb64f63262e', name: 'Piplod', postal_code: '395007', lat: 21.1558, lng: 72.7749 },
      { id: '44444444-4444-4444-a444-000000000009', city_id: '33333333-3333-4333-a333-000000000005', name: 'Bandra Kurla Complex (BKC)', postal_code: '400051', lat: 19.0657, lng: 72.8687 },
      { id: '44444444-4444-4444-a444-000000000010', city_id: '33333333-3333-4333-a333-000000000008', name: 'Koramangala', postal_code: '560034', lat: 12.9352, lng: 77.6245 },
    ];
    for (const l of defaultLocalities) {
      if (!this.localities.has(l.id)) {
        this.localities.set(l.id, {
          id: l.id,
          city_id: l.city_id,
          name: l.name,
          postal_code: l.postal_code,
          latitude: l.lat,
          longitude: l.lng,
          is_active: true,
          created_at: now,
          updated_at: now,
        });
      }
    }
  }

  public getCountries(): Country[] {
    return Array.from(this.countries.values());
  }

  public getStates(countryId?: string): State[] {
    const all = Array.from(this.states.values());
    const filtered = countryId ? all.filter(s => s.country_id === countryId) : all;
    return filtered.map(s => ({ ...s, country: this.countries.get(s.country_id) }));
  }

  public saveState(state: State): State {
    this.states.set(state.id, state);
    this.saveToDisk();
    return state;
  }

  public getCities(stateId?: string): City[] {
    const all = Array.from(this.cities.values());
    const filtered = stateId ? all.filter(c => c.state_id === stateId) : all;
    return filtered.map(c => ({
      ...c,
      state: this.states.get(c.state_id),
      country: this.countries.get(c.country_id),
    }));
  }

  public getCityById(id: string): City | undefined {
    const c = this.cities.get(id);
    if (!c) return undefined;
    return {
      ...c,
      state: this.states.get(c.state_id),
      country: this.countries.get(c.country_id),
    };
  }

  public saveCity(city: City): City {
    this.cities.set(city.id, city);
    this.saveToDisk();
    return city;
  }

  public deleteCityById(cityId: string): boolean {
    const deleted = this.cities.delete(cityId);
    if (deleted) this.saveToDisk();
    return deleted;
  }

  public getLocalities(cityId?: string): Locality[] {
    const all = Array.from(this.localities.values());
    const filtered = cityId ? all.filter(l => l.city_id === cityId) : all;
    return filtered.map(l => ({ ...l, city: this.getCityById(l.city_id) }));
  }

  public saveLocality(loc: Locality): Locality {
    this.localities.set(loc.id, loc);
    this.saveToDisk();
    return loc;
  }

  public deleteLocalityById(localityId: string): boolean {
    const deleted = this.localities.delete(localityId);
    if (deleted) this.saveToDisk();
    return deleted;
  }

  private ensureDefaultGuides(): void {
    if (this.guidesInitialized || this.guides.size > 0) return;
    const now = new Date().toISOString();
    const defaults: HowItWorksGuide[] = [
      {
        id: '11111111-1111-4111-a111-100000000001',
        title: 'How Drivers Find, Hold & Enter Verified Parking in 60 Seconds',
        content_type: 'post',
        category: 'driver',
        summary: 'Step-by-step walkthrough from selecting your city and checking vehicle clearance to receiving your gate access pass.',
        body: [
          '1. Choose your city and destination corridor (or use Near Me GPS) to view only live, approved spaces.',
          '2. Select your arrival and departure times along with your vehicle type so incompatible bay dimensions or active bookings are automatically filtered out.',
          '3. Start checkout to lock a 10-minute concurrency hold on that bay—guaranteeing nobody else books the slot while you pay.',
          '4. After payment confirmation, open your digital Booking Pass to view exact gate directions, checkpoint notes, and your verified slot identifier.',
        ].join('\n\n'),
        video_url: null,
        thumbnail_url: null,
        duration_label: '2 min read',
        display_order: 1,
        is_published: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: '11111111-1111-4111-a111-100000000002',
        title: 'How Property Owners List a Spot, Pass KYC & Manage Availability',
        content_type: 'post',
        category: 'host',
        summary: 'Learn what documents are reviewed, how our team verifies listings, and how hosts control open/closed windows.',
        body: [
          '1. Register as a Parking Host and submit your society allotment letter, NOC, or commercial property ownership details.',
          '2. Add bay specifications including vehicle compatibility (Hatchback, Sedan, SUV, Two-Wheeler, or EV), hourly/daily pricing, and gate instructions.',
          '3. Once approved by ParkBnB Verification Operations, your space immediately goes live in your city discovery feed.',
          '4. Use the Host Calendar & Availability controls at any time to block maintenance hours or set recurring weekly open hours without affecting existing confirmed bookings.',
        ].join('\n\n'),
        video_url: null,
        thumbnail_url: null,
        duration_label: '3 min read',
        display_order: 2,
        is_published: true,
        created_at: now,
        updated_at: now,
      },
      {
        id: '11111111-1111-4111-a111-100000000003',
        title: 'Mutual Privacy Shield & Gate Clearance Explained',
        content_type: 'post',
        category: 'safety',
        summary: 'How ParkBnB protects personal phone numbers while giving security guards exact vehicle plate verification.',
        body: [
          'ParkBnB never exposes personal mobile numbers or email addresses between drivers and space owners.',
          'Gate guards and hosts see only your masked display name, unique Booking Privacy Reference (PBN-REF-XXXX), and verified vehicle license plate.',
          'If an access issue ever occurs at arrival, drivers can raise an immediate dispute within 30 minutes for priority resolution or a 100% refund.',
        ].join('\n\n'),
        video_url: null,
        thumbnail_url: null,
        duration_label: '2 min read',
        display_order: 3,
        is_published: true,
        created_at: now,
        updated_at: now,
      },
    ];
    for (const g of defaults) {
      this.guides.set(g.id, g);
    }
    this.guidesInitialized = true;
    this.saveToDisk();
  }

  public getGuides(publishedOnly = false): HowItWorksGuide[] {
    this.ensureDefaultGuides();
    const list = Array.from(this.guides.values()).sort((a, b) => {
      if (a.display_order !== b.display_order) return a.display_order - b.display_order;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
    return publishedOnly ? list.filter((g) => g.is_published) : list;
  }

  public upsertGuide(guide: HowItWorksGuide): HowItWorksGuide {
    this.ensureDefaultGuides();
    this.guidesInitialized = true;
    this.guides.set(guide.id, guide);
    this.saveToDisk();
    return guide;
  }

  public deleteGuide(id: string): boolean {
    this.ensureDefaultGuides();
    this.guidesInitialized = true;
    const deleted = this.guides.delete(id);
    if (deleted) this.saveToDisk();
    return deleted;
  }

  // =============================================================
  // LATE CHECKOUT, OVERSTAY & EXTENSION PERSISTENCE
  // =============================================================
  public updateBookingFields(bookingId: string, updates: Partial<Booking>): Booking | null {
    const existing = this.bookings.get(bookingId);
    if (!existing) return null;
    const updated: Booking = {
      ...existing,
      ...updates,
      updated_at: new Date().toISOString(),
    };
    this.bookings.set(bookingId, updated);
    this.saveToDisk();
    return this.hydrateBookingPublicIds(updated, true);
  }

  public saveBookingExtension(ext: BookingExtension, immediate = false): BookingExtension {
    this.bookingExtensions.set(ext.id, ext);
    this.saveToDisk(immediate);
    return ext;
  }

  public getBookingExtensionById(id: string): BookingExtension | undefined {
    return this.bookingExtensions.get(id);
  }

  public getBookingExtensionByIdempotencyKey(key: string): BookingExtension | undefined {
    for (const ext of this.bookingExtensions.values()) {
      if (ext.idempotency_key === key) return ext;
    }
    return undefined;
  }

  public getExtensionsByBooking(bookingId: string): BookingExtension[] {
    return Array.from(this.bookingExtensions.values())
      .filter((e) => e.booking_id === bookingId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public getAllExtensions(): BookingExtension[] {
    return Array.from(this.bookingExtensions.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  public recordCheckoutEvent(event: BookingCheckoutEvent): boolean {
    if (this.bookingCheckoutEvents.some((e) => e.event_key === event.event_key)) {
      return false;
    }
    this.bookingCheckoutEvents.unshift(event);
    if (this.bookingCheckoutEvents.length > 2000) this.bookingCheckoutEvents.length = 2000;
    this.saveToDisk();
    return true;
  }

  public getCheckoutEventsByBooking(bookingId: string): BookingCheckoutEvent[] {
    return this.bookingCheckoutEvents
      .filter((e) => e.booking_id === bookingId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public recordBookingStatusHistory(entry: BookingStatusHistoryEntry, immediate = false): void {
    const existingIdx = this.bookingStatusHistory.findIndex((h) => h.id === entry.id);
    if (existingIdx >= 0) {
      this.bookingStatusHistory[existingIdx] = entry;
    } else {
      this.bookingStatusHistory.unshift(entry);
    }
    if (this.bookingStatusHistory.length > 3000) this.bookingStatusHistory.length = 3000;
    this.saveToDisk(immediate);
  }

  public upsertBookingStatusHistory(entries: BookingStatusHistoryEntry[], persist = false): void {
    const map = new Map<string, BookingStatusHistoryEntry>();
    for (const item of this.bookingStatusHistory) {
      map.set(item.id, item);
    }
    for (const item of entries) {
      map.set(item.id, item);
    }
    this.bookingStatusHistory = Array.from(map.values())
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .slice(0, 3000);
    if (persist) {
      this.saveToDisk(false);
    }
  }

  public getBookingStatusHistory(bookingId: string): BookingStatusHistoryEntry[] {
    return this.bookingStatusHistory
      .filter((h) => h.booking_id === bookingId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public saveNotificationEvent(notif: NotificationEvent): { created: boolean; event: NotificationEvent } {
    for (const existing of this.notificationEvents.values()) {
      if (existing.idempotency_key === notif.idempotency_key) {
        return { created: false, event: existing };
      }
    }
    this.notificationEvents.set(notif.id, notif);
    // Mirror sent in_app alerts into user notification feed
    if (notif.channel === 'in_app') {
      this.notifications.set(notif.id, {
        id: notif.id,
        user_id: notif.recipient_id,
        title: notif.title,
        message: notif.message,
        type: 'reminder',
        link: notif.link || undefined,
        is_read: notif.is_read,
        created_at: notif.created_at,
      });
    }
    this.saveToDisk();
    return { created: true, event: notif };
  }

  public updateNotificationEvent(id: string, updates: Partial<NotificationEvent>): NotificationEvent | null {
    const existing = this.notificationEvents.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...updates };
    this.notificationEvents.set(id, updated);
    this.saveToDisk();
    return updated;
  }

  public getNotificationEventsForUser(userId: string): NotificationEvent[] {
    return Array.from(this.notificationEvents.values())
      .filter((n) => n.recipient_id === userId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public getNotificationEventsForBooking(bookingId: string): NotificationEvent[] {
    return Array.from(this.notificationEvents.values())
      .filter((n) => n.booking_id === bookingId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public getAllNotificationEvents(): NotificationEvent[] {
    return Array.from(this.notificationEvents.values()).sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  public recordOccupancyConfirmation(entry: OccupancyConfirmation): void {
    this.occupancyConfirmations.unshift(entry);
    if (this.occupancyConfirmations.length > 2000) this.occupancyConfirmations.length = 2000;
    this.saveToDisk();
  }

  public getOccupancyConfirmations(bookingId: string): OccupancyConfirmation[] {
    return this.occupancyConfirmations
      .filter((c) => c.booking_id === bookingId)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  // -------------------------------------------------------------
  // FCM PUSH + IN-APP NOTIFICATIONS & DURABLE SCHEDULED JOBS
  // -------------------------------------------------------------
  public saveNotificationRecord(rec: NotificationRecord): { created: boolean; record: NotificationRecord } {
    if (rec.idempotency_key) {
      const existing = Array.from(this.notificationRecords.values()).find(
        (n) => n.idempotency_key === rec.idempotency_key
      );
      if (existing) return { created: false, record: existing };
    }
    this.notificationRecords.set(rec.id, rec);
    this.saveToDisk();
    return { created: true, record: rec };
  }

  public getNotificationRecordsForUser(userId: string): NotificationRecord[] {
    const cutoffMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
    return Array.from(this.notificationRecords.values())
      .filter((n) => n.user_id === userId && new Date(n.created_at).getTime() >= cutoffMs)
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public purgeExpiredNotificationRecords(retentionDays = 7): number {
    const cutoffMs = Date.now() - Math.max(1, retentionDays) * 24 * 60 * 60 * 1000;
    let deleted = 0;
    for (const [id, rec] of this.notificationRecords.entries()) {
      if (new Date(rec.created_at).getTime() < cutoffMs) {
        this.notificationRecords.delete(id);
        deleted++;
      }
    }
    if (deleted > 0) this.saveToDisk();
    return deleted;
  }

  public markNotificationRecordRead(userId: string, notificationId: string): boolean {
    const rec = this.notificationRecords.get(notificationId);
    if (!rec || rec.user_id !== userId) return false;
    this.notificationRecords.set(notificationId, {
      ...rec,
      is_read: true,
      read_at: rec.read_at || new Date().toISOString(),
    });
    this.saveToDisk();
    return true;
  }

  public markAllNotificationRecordsRead(userId: string): number {
    let count = 0;
    const now = new Date().toISOString();
    for (const [id, rec] of this.notificationRecords.entries()) {
      if (rec.user_id === userId && !rec.is_read) {
        this.notificationRecords.set(id, { ...rec, is_read: true, read_at: now });
        count++;
      }
    }
    if (count > 0) this.saveToDisk();
    return count;
  }

  public upsertNotificationDevice(device: NotificationDevice): NotificationDevice {
    for (const [id, existing] of this.notificationDevices.entries()) {
      if (existing.fcm_token === device.fcm_token && id !== device.id) {
        this.notificationDevices.delete(id);
      }
    }
    this.notificationDevices.set(device.id, device);
    this.saveToDisk();
    return device;
  }

  public getNotificationDevicesForUser(userId: string, activeOnly = false): NotificationDevice[] {
    return Array.from(this.notificationDevices.values())
      .filter((d) => d.user_id === userId && (!activeOnly || d.is_active))
      .sort((a, b) => new Date(b.last_seen_at).getTime() - new Date(a.last_seen_at).getTime());
  }

  public deactivateNotificationDeviceByToken(fcmToken: string): void {
    const now = new Date().toISOString();
    for (const [id, d] of this.notificationDevices.entries()) {
      if (d.fcm_token === fcmToken) {
        this.notificationDevices.set(id, { ...d, is_active: false, revoked_at: now, updated_at: now });
      }
    }
    this.saveToDisk();
  }

  public deactivateNotificationDeviceForUser(userId: string, deviceIdOrToken: string): boolean {
    const now = new Date().toISOString();
    let changed = false;
    for (const [id, d] of this.notificationDevices.entries()) {
      if (d.user_id === userId && (d.id === deviceIdOrToken || d.fcm_token === deviceIdOrToken)) {
        this.notificationDevices.set(id, { ...d, is_active: false, revoked_at: now, updated_at: now });
        changed = true;
      }
    }
    if (changed) this.saveToDisk();
    return changed;
  }

  public getNotificationPreferences(userId: string): NotificationPreferencesRecord {
    const existing = this.notificationPreferencesMap.get(userId);
    if (existing) return existing;
    const now = new Date().toISOString();
    return {
      id: crypto.randomUUID(),
      user_id: userId,
      push_enabled: true,
      in_app_enabled: true,
      checkout_reminders_enabled: true,
      booking_alerts_enabled: true,
      overstay_alerts_enabled: true,
      admin_alerts_enabled: true,
      created_at: now,
      updated_at: now,
    };
  }

  public saveNotificationPreferences(prefs: NotificationPreferencesRecord): NotificationPreferencesRecord {
    this.notificationPreferencesMap.set(prefs.user_id, prefs);
    this.saveToDisk();
    return prefs;
  }

  public saveNotificationJob(job: NotificationJob): { created: boolean; job: NotificationJob } {
    const existing = Array.from(this.notificationJobs.values()).find(
      (j) => j.idempotency_key === job.idempotency_key
    );
    if (existing) {
      return { created: false, job: existing };
    }
    this.notificationJobs.set(job.id, job);
    this.saveToDisk();
    return { created: true, job };
  }

  public updateNotificationJob(id: string, updates: Partial<NotificationJob>): NotificationJob | null {
    const existing = this.notificationJobs.get(id);
    if (!existing) return null;
    const updated: NotificationJob = { ...existing, ...updates, updated_at: new Date().toISOString() };
    this.notificationJobs.set(id, updated);
    this.saveToDisk();
    return updated;
  }

  public getNotificationJobsByBooking(bookingId: string): NotificationJob[] {
    return Array.from(this.notificationJobs.values()).filter((j) => j.booking_id === bookingId);
  }

  public getAllNotificationJobs(): NotificationJob[] {
    return Array.from(this.notificationJobs.values()).sort(
      (a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime()
    );
  }

  public claimDueNotificationJobs(limit = 50, referenceNowIso = new Date().toISOString()): NotificationJob[] {
    const nowMs = new Date(referenceNowIso).getTime();
    const due = Array.from(this.notificationJobs.values())
      .filter(
        (j) =>
          j.status === 'pending' &&
          j.attempt_count < j.max_attempts &&
          new Date(j.scheduled_at).getTime() <= nowMs
      )
      .sort((a, b) => new Date(a.scheduled_at).getTime() - new Date(b.scheduled_at).getTime())
      .slice(0, limit);

    const claimed: NotificationJob[] = [];
    for (const j of due) {
      const updated: NotificationJob = {
        ...j,
        status: 'processing',
        attempt_count: (j.attempt_count || 0) + 1,
        updated_at: referenceNowIso,
      };
      this.notificationJobs.set(j.id, updated);
      claimed.push(updated);
    }
    if (claimed.length > 0) this.saveToDisk();
    return claimed;
  }

  public cancelPendingNotificationJobsForBooking(bookingId: string, reason = 'Cancelled'): number {
    let count = 0;
    const now = new Date().toISOString();
    for (const [id, job] of this.notificationJobs.entries()) {
      if (job.booking_id === bookingId && (job.status === 'pending' || job.status === 'processing')) {
        this.notificationJobs.set(id, {
          ...job,
          status: 'cancelled',
          last_error: reason,
          updated_at: now,
        });
        count++;
      }
    }
    if (count > 0) this.saveToDisk();
    return count;
  }

  public recordNotificationDelivery(entry: NotificationDelivery): void {
    this.notificationDeliveries.unshift(entry);
    if (this.notificationDeliveries.length > 5000) this.notificationDeliveries.length = 5000;
    this.saveToDisk();
  }

  public updateNotificationDelivery(id: string, updates: Partial<NotificationDelivery>): void {
    const idx = this.notificationDeliveries.findIndex((d) => d.id === id);
    if (idx !== -1) {
      this.notificationDeliveries[idx] = { ...this.notificationDeliveries[idx], ...updates };
      this.saveToDisk();
    }
  }

  public getAllNotificationDeliveries(): NotificationDelivery[] {
    return [...this.notificationDeliveries];
  }

  // -------------------------------------------------------------
  // DIRECT CUSTOMER <-> OWNER MESSAGING STORE
  // -------------------------------------------------------------
  public getBookingConversationByBookingId(bookingId: string): BookingConversation | undefined {
    return Array.from(this.bookingConversations.values()).find((c) => c.booking_id === bookingId);
  }

  public getBookingConversationById(id: string): BookingConversation | undefined {
    return this.bookingConversations.get(id);
  }

  public saveBookingConversation(conv: BookingConversation, persist = true): BookingConversation {
    this.bookingConversations.set(conv.id, conv);
    if (persist) this.saveToDisk();
    return conv;
  }

  public getUserBookingConversations(userId: string): BookingConversation[] {
    return Array.from(this.bookingConversations.values())
      .filter((c) => c.customer_id === userId || c.provider_id === userId)
      .sort(
        (a, b) =>
          new Date(b.last_message_at || b.updated_at).getTime() -
          new Date(a.last_message_at || a.updated_at).getTime()
      );
  }

  public getMessagesByConversationId(conversationId: string): BookingMessage[] {
    return [...(this.bookingMessages.get(conversationId) || [])].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
  }

  public appendBookingMessage(msg: BookingMessage, persist = true): BookingMessage {
    const existing = this.bookingMessages.get(msg.conversation_id) || [];
    if (!existing.some((m) => m.id === msg.id)) {
      this.bookingMessages.set(msg.conversation_id, [...existing, msg]);
    }
    if (persist) this.saveToDisk();
    return msg;
  }

  public setConversationMessages(conversationId: string, messages: BookingMessage[], persist = false): void {
    this.bookingMessages.set(conversationId, messages);
    if (persist) this.saveToDisk();
  }

  public markConversationMessagesRead(conversationId: string, readerUserId: string, persist = true): number {
    const existing = this.bookingMessages.get(conversationId) || [];
    const nowIso = new Date().toISOString();
    let changed = 0;
    const updatedList = existing.map((m) => {
      if (m.sender_id !== readerUserId && !m.is_read) {
        changed++;
        return { ...m, is_read: true, read_at: nowIso };
      }
      return m;
    });
    if (changed > 0) {
      this.bookingMessages.set(conversationId, updatedList);
    }
    const conv = this.bookingConversations.get(conversationId);
    if (conv) {
      const nextConv = { ...conv, updated_at: nowIso };
      if (conv.customer_id === readerUserId && conv.customer_unread_count > 0) {
        nextConv.customer_unread_count = 0;
        changed++;
      }
      if (conv.provider_id === readerUserId && conv.provider_unread_count > 0) {
        nextConv.provider_unread_count = 0;
        changed++;
      }
      if (changed > 0) {
        this.bookingConversations.set(conversationId, nextConv);
      }
    }
    if (changed > 0 && persist) this.saveToDisk();
    return changed;
  }
}

// Global Singleton for Node.js Lifecycle (auto-refreshes if Next.js HMR reloads class definition)
const globalForMarketplace = globalThis as unknown as { marketplaceStore?: MarketplaceStore };
export const getLocalStore = () => {
  if (
    !globalForMarketplace.marketplaceStore ||
    !(globalForMarketplace.marketplaceStore instanceof MarketplaceStore)
  ) {
    globalForMarketplace.marketplaceStore = new MarketplaceStore();
  }
  return globalForMarketplace.marketplaceStore;
};
