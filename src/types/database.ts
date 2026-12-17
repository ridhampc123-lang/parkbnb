export type UserRole =
  | 'visitor'
  | 'customer'
  | 'provider'
  | 'support_agent'
  | 'operations_manager'
  | 'finance_manager'
  | 'verification_manager'
  | 'admin'
  | 'super_admin';

export type ProviderType = 'individual_residential' | 'commercial_operator' | 'authorized_agent';
export type VehicleType = 'car_sedan' | 'car_suv' | 'car_hatchback' | 'two_wheeler' | 'ev_four_wheeler' | 'ev_two_wheeler';
export type VerificationStatus = 'draft' | 'submitted' | 'under_review' | 'more_info_needed' | 'approved' | 'rejected' | 'suspended';
export type BookingStatus =
  | 'hold_pending'
  | 'confirmed'
  | 'active'
  | 'completed'
  | 'cancelled_by_customer'
  | 'cancelled_by_provider'
  | 'cancelled_by_admin'
  | 'expired'
  | 'payment_failed'
  | 'disputed';
export type BookingState =
  | 'pending_payment'
  | 'confirmed'
  | 'cancellation_requested'
  | 'cancellation_under_review'
  | 'cancelled'
  | 'completed'
  | 'overdue';
export type PaymentStatus = 'created' | 'authorized' | 'captured' | 'refunded' | 'partially_refunded' | 'failed';
export type DistinctPaymentStatus =
  | 'pending'
  | 'authorized'
  | 'captured'
  | 'failed'
  | 'partially_refunded'
  | 'refunded';
export type CancellationRequestType =
  | 'customer_request'
  | 'owner_unavailable'
  | 'platform_failure'
  | 'safety_issue'
  | 'admin_initiated';
export type CancellationStatus =
  | 'submitted'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'cancelled_by_customer'
  | 'completed';
export type RefundStatus =
  | 'not_applicable'
  | 'pending'
  | 'approved'
  | 'processing'
  | 'completed'
  | 'failed'
  | 'retry_pending'
  | 'manual_review';
export type OwnerRestrictionStatus = 'none' | 'warned' | 'restricted' | 'suspended';
export type LedgerEntryType =
  | 'CUSTOMER_PAYMENT'
  | 'PLATFORM_COMMISSION'
  | 'PROVIDER_PAYABLE'
  | 'REFUND_CUSTOMER'
  | 'COMMISSION_REVERSAL'
  | 'PROVIDER_PAYOUT'
  | 'ADJUSTMENT';

export interface Profile {
  id: string;
  customer_public_id?: string | null; // e.g. PBN-C-7K9X4M2Q
  full_name: string;
  email?: string | null;
  phone?: string | null;
  phone_verified: boolean;
  phone_verified_at?: string | null;
  last_active_at?: string | null;
  role: UserRole;
  avatar_url?: string | null;
  status?: 'active' | 'suspended' | 'deleted';
  password_hash?: string | null;
  password_salt?: string | null;
  preferred_vehicle_id?: string | null;
  preferred_city_id?: string | null;
  preferred_city?: string | null;
  notification_preferences?: {
    push_enabled?: boolean;
    in_app_enabled?: boolean;
  };
  risk_score?: number;
  privacy_settings?: {
    in_app_notifications?: boolean;
    data_retention_days?: number;
  };
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProviderProfile {
  id: string;
  owner_public_id?: string | null; // e.g. PBN-O-7K9X4M2Q
  provider_type: ProviderType;
  business_name?: string | null;
  pan_number?: string | null;
  gstin?: string | null;
  verification_status: VerificationStatus;
  rejection_reason?: string | null;
  verified_at?: string | null;
  verified_by?: string | null;
  bank_name?: string | null;
  bank_account_number?: string | null;
  bank_ifsc_code?: string | null;
  bank_account_holder?: string | null;
  upi_id?: string | null;
  payout_preference?: 'bank_transfer' | 'upi';
  commission_rate?: number | null; // e.g. 0.15 default
  overstay_grace_minutes?: number;
  overstay_hourly_multiplier?: number;
  allow_extensions?: boolean;
  immediate_overstay_alerts?: boolean;
  allow_new_booking_on_unconfirmed_departure?: boolean;
  overstay_policy_acknowledged_at?: string | null;
  owner_cancellation_count?: number;
  booking_restriction_status?: OwnerRestrictionStatus;
  restriction_reason?: string | null;
  restricted_at?: string | null;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface Property {
  id: string;
  provider_id: string;
  title: string;
  property_type: string;
  address_line1: string;
  address_line2?: string | null;
  landmark?: string | null;
  area: string;
  city: string;
  postal_code: string;
  latitude: number;
  longitude: number;
  google_maps_link?: string | null;
  country_id?: string | null;
  state_id?: string | null;
  city_id?: string | null;
  locality_id?: string | null;
  created_at: string;
}

export interface ParkingSpace {
  id: string;
  space_public_id?: string | null; // e.g. PBN-S-3T7W5R9Y
  property_id: string;
  provider_id: string;
  owner_public_id?: string | null; // e.g. PBN-O-7K9X4M2Q
  identifier: string;
  title: string;
  description?: string | null;
  google_maps_link?: string | null;
  landmark?: string | null;
  parking_type: 'covered' | 'open' | 'basement' | 'multi_level';
  hourly_rate: number;
  daily_rate?: number | null;
  monthly_rate?: number | null;
  min_duration_hours: number;
  max_duration_hours: number;
  access_instructions?: string | null;
  security_features: string[];
  has_ev_charging: boolean;
  height_limit_meters?: number | null;
  status: VerificationStatus;
  rejection_reason?: string | null;
  is_active: boolean;
  availability_status?: 'open' | 'closed';
  availability_schedule_mode?: 'every_day' | 'custom_weekly';
  availability_timezone?: string;
  availability_updated_at?: string | null;
  availability_updated_by?: string | null;
  admin_availability_override?: 'force_closed' | null;
  min_lead_time_minutes?: number;
  total_capacity?: number;
  quick_book_settings?: QuickBookingSettings | null;
  created_at: string;
  updated_at: string;
  property?: Property;
  photos?: ParkingSpacePhoto[];
  vehicle_types?: VehicleType[];
}

export interface ParkingSpacePhoto {
  id: string;
  space_id: string;
  storage_path: string;
  is_primary: boolean;
  display_order: number;
  created_at: string;
}

export interface CustomerVehicle {
  id: string;
  customer_id: string;
  vehicle_type: VehicleType;
  registration_number: string;
  make_model?: string | null;
  color?: string | null;
  is_default: boolean;
  created_at: string;
}

export interface BookingHold {
  id: string;
  space_id: string;
  customer_id: string;
  vehicle_id?: string | null;
  start_time: string;
  end_time: string;
  expires_at: string;
  is_active: boolean;
  status?: HoldStatus;
  booking_type?: BookingType;
  source?: BookingSource;
  idempotency_key?: string | null;
  booking_id?: string | null;
  payment_reference?: string | null;
  quoted_pricing_json?: Record<string, unknown> | null;
  created_at: string;
  updated_at?: string;
}

export interface QuickBookingSettings {
  id: string;
  listing_id: string;
  is_enabled: boolean;
  admin_disabled?: boolean;
  minimum_duration_minutes: number;
  maximum_duration_minutes: number;
  duration_increment_minutes: number;
  minimum_notice_minutes: number;
  buffer_minutes: number;
  max_advance_days?: number;
  operating_hours_start?: string | null;
  operating_hours_end?: string | null;
  available_days?: number[];
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookingPriceQuote {
  id: string;
  customer_id: string;
  listing_id: string;
  start_at: string;
  end_at: string;
  duration_minutes: number;
  pricing_breakdown: {
    durationMinutes: number;
    totalHours: number;
    baseAmount: number;
    platformFee: number;
    taxAmount: number;
    totalAmount: number;
    providerPayoutAmount: number;
    commissionRateUsed: number;
    commissionSourceUsed?: string;
    gstRateUsed: number;
    currency: string;
  };
  total_amount: number;
  currency: string;
  expires_at: string;
  created_at: string;
}

export interface Booking {
  id: string;
  booking_reference: string;
  booking_customer_reference?: string; // e.g. PBN-REF-8M2Q4K9X
  customer_display_name?: string; // e.g. "Rahul S." (Masked for privacy)
  customer_public_id?: string | null; // e.g. PBN-C-7K9X4M2Q (Driver permanent unique ID)
  owner_public_id?: string | null; // e.g. PBN-O-7K9X4M2Q (Owner permanent unique ID)
  space_public_id?: string | null; // e.g. PBN-S-3T7W5R9Y
  space_id: string;
  customer_id: string;
  provider_id: string;
  vehicle_id: string;
  vehicle_number?: string | null;
  start_time: string;
  end_time: string;
  status: BookingStatus;
  total_hours: number;
  base_amount: number;
  platform_fee: number;
  tax_amount: number;
  total_amount: number;
  provider_payout_amount: number;
  cancellation_reason?: string | null;
  cancelled_at?: string | null;
  check_in_at?: string | null;
  check_out_at?: string | null;
  gate_status?: 'booked' | 'checked_in' | 'checked_out' | 'overstay';
  checkout_status?: CheckoutLifecycleStatus;
  occupancy_status?: OccupancyStatus;
  scheduled_start_at?: string | null;
  scheduled_end_at?: string | null;
  customer_response_status?: 'none' | 'leaving' | 'extended' | 'left';
  customer_response_at?: string | null;
  checkout_reminder_sent_at?: string | null;
  checkout_due_notice_sent_at?: string | null;
  grace_period_ends_at?: string | null;
  overstay_started_at?: string | null;
  departure_declared_at?: string | null;
  departure_confirmed_at?: string | null;
  departure_confirmed_by?: string | null;
  extension_requested_at?: string | null;
  extension_approved_at?: string | null;
  extension_count?: number;
  schedule_version?: number;
  overstay_fee_settled?: boolean;
  overstay_minutes?: number | null;
  overstay_amount?: number | null;
  booking_state?: BookingState;
  payment_status?: DistinctPaymentStatus;
  cancellation_status?: CancellationStatus | null;
  refund_status?: RefundStatus;
  captured_amount?: number;
  refunded_amount?: number;
  accepted_policy_id?: string | null;
  accepted_policy_version?: string | null;
  policy_accepted_at?: string | null;
  booking_type?: BookingType;
  source?: BookingSource;
  hold_id?: string | null;
  quote_id?: string | null;
  duration_minutes?: number | null;
  assigned_slot_number?: number;
  pricing_snapshot_json?: Record<string, unknown> | null;
  gross_amount_paise?: number | null;
  commission_percentage?: number | null;
  commission_rate?: number | null;
  platform_commission_paise?: number | null;
  owner_share_paise?: number | null;
  commission_source?: 'global_default' | 'owner_override' | null;
  commission_snapshot_at?: string | null;
  commission_locked_at?: string | null;
  completed_verified_by?: string | null;
  completed_verified_at?: string | null;
  created_at: string;
  updated_at: string;
  space?: ParkingSpace;
  vehicle?: CustomerVehicle;
  customer?: Profile;
}

export interface FinancialLedgerEntry {
  id: string;
  booking_id?: string | null;
  entry_type: LedgerEntryType;
  debit_account: string;
  credit_account: string;
  amount: number;
  currency: string;
  description: string;
  reference_id?: string | null;
  created_at: string;
}

export interface Review {
  id: string;
  booking_id: string;
  space_id: string;
  customer_id: string;
  rating: number;
  comment?: string | null;
  is_approved: boolean;
  is_reported?: boolean;
  report_reason?: string | null;
  response?: ReviewResponse | null;
  created_at: string;
  customer?: Profile;
  space?: ParkingSpace;
}

export interface ReviewResponse {
  id: string;
  review_id: string;
  provider_id: string;
  response_text: string;
  created_at: string;
}

export interface InAppNotification {
  id: string;
  user_id: string;
  title: string;
  message: string;
  type: 'booking' | 'reminder' | 'payment' | 'support' | 'security' | 'system';
  link?: string;
  is_read: boolean;
  created_at: string;
}

export type AvailabilityScheduleMode = 'every_day' | 'custom_weekly';
export type AvailabilityBlockType = 'full_day' | 'time_range' | 'multi_day' | 'recurring_closure';

export type CheckoutLifecycleStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'CHECKED_IN'
  | 'CHECKOUT_REMINDER_SENT'
  | 'CHECKOUT_EXPECTED'
  | 'EXTENSION_REQUESTED'
  | 'EXTENSION_PAYMENT_PENDING'
  | 'EXTENDED'
  | 'BOOKING_TIME_COMPLETED'
  | 'OVERDUE_UNCONFIRMED'
  | 'OVERSTAY_CONFIRMED'
  | 'DEPARTURE_DECLARED'
  | 'CHECKOUT_COMPLETED'
  | 'CANCELLED'
  | 'DISPUTED';

export type OccupancyStatus =
  | 'reserved'
  | 'occupied'
  | 'departure_declared'
  | 'departure_unconfirmed'
  | 'overstay_confirmed'
  | 'vacant_confirmed';

export interface BookingExtension {
  id: string;
  booking_id: string;
  space_id: string;
  customer_id: string;
  additional_minutes: number;
  previous_end_time: string;
  requested_end_time: string;
  base_amount: number;
  platform_fee: number;
  tax_amount: number;
  total_amount: number;
  provider_payout_amount: number;
  status: 'requested' | 'payment_pending' | 'approved' | 'rejected' | 'payment_failed';
  razorpay_order_id?: string | null;
  razorpay_payment_id?: string | null;
  razorpay_signature?: string | null;
  idempotency_key: string;
  rejection_reason?: string | null;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookingCheckoutEvent {
  id: string;
  booking_id: string;
  event_type: string;
  event_key: string;
  actor_id?: string | null;
  actor_role: string;
  payload?: Record<string, unknown> | null;
  created_at: string;
}

export interface BookingStatusHistoryEntry {
  id: string;
  booking_id: string;
  previous_status?: string | null;
  new_status?: string | null;
  previous_checkout_status?: string | null;
  new_checkout_status?: string | null;
  previous_occupancy_status?: string | null;
  new_occupancy_status?: string | null;
  actor_id?: string | null;
  actor_role: string;
  reason?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
}

export interface NotificationEvent {
  id: string;
  booking_id?: string | null;
  recipient_id: string;
  recipient_role: string;
  channel: 'in_app' | 'email' | 'push';
  event_type: string;
  title: string;
  message: string;
  link?: string | null;
  actions_json?: Array<{ label: string; action: string }> | null;
  delivery_status: 'pending' | 'sent' | 'failed' | 'retrying';
  attempts: number;
  last_error?: string | null;
  idempotency_key: string;
  is_read: boolean;
  read_at?: string | null;
  delivered_at?: string | null;
  created_at: string;
}

export interface OccupancyConfirmation {
  id: string;
  booking_id: string;
  space_id: string;
  signal_source: 'customer_declaration' | 'owner_remote' | 'admin_override' | 'smart_sensor' | 'gate_barrier';
  signal_state: 'vacant' | 'occupied' | 'uncertain' | 'overstay';
  actor_id?: string | null;
  actor_role: string;
  notes?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
}

export interface OwnerOverstayPolicy {
  overstay_grace_minutes: number;
  overstay_hourly_multiplier: number;
  allow_extensions: boolean;
  immediate_overstay_alerts: boolean;
  allow_new_booking_on_unconfirmed_departure: boolean;
  overstay_policy_acknowledged_at?: string | null;
}

export interface WeeklyScheduleRule {
  id: string;
  space_id: string;
  day_of_week: number; // 0 = Sunday ... 6 = Saturday
  start_time: string; // 'HH:MM' or 'HH:MM:SS'
  end_time: string;   // 'HH:MM' or 'HH:MM:SS'
  is_enabled: boolean;
  is_recurring: boolean;
  updated_at?: string;
}

export interface AvailabilityBlock {
  id: string;
  space_id: string;
  provider_id: string;
  block_type?: AvailabilityBlockType;
  start_time: string;
  end_time: string;
  reason: string;
  private_note?: string | null;
  is_active?: boolean;
  created_by?: string | null;
  created_at: string;
  updated_at?: string;
}

export interface AvailabilityAuditLog {
  id: string;
  space_id: string;
  actor_id?: string | null;
  actor_role: string;
  action_type: string;
  previous_state?: Record<string, unknown> | null;
  new_state?: Record<string, unknown> | null;
  reason?: string | null;
  reference_id?: string | null;
  created_at: string;
}

export interface RefundRecord {
  id: string;
  booking_id: string;
  booking_reference: string;
  customer_id: string;
  amount: number;
  reason: string;
  status: 'requested' | 'processing' | 'completed' | 'rejected';
  transaction_reference?: string;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SupportTicket {
  id: string;
  ticket_number: string;
  user_id: string;
  booking_id?: string | null;
  subject: string;
  category: string;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  internal_notes?: string | null;
  assigned_to?: string | null;
  messages?: any[];
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  operator_email: string;
  action: string;
  category: 'auth' | 'verification' | 'user' | 'host' | 'space' | 'booking' | 'payout' | 'dispute' | 'support' | 'settings' | 'privacy_lookup' | 'privacy' | 'financial' | 'system';
  target_id?: string;
  target_name?: string;
  details: string;
}

export interface CustomerDataAccessLog {
  id: string;
  staff_id: string;
  staff_role: UserRole;
  customer_id: string;
  booking_reference?: string | null;
  reason: string;
  fields_accessed: string[];
  approval_details?: string | null;
  outcome?: string | null;
  created_at: string;
}

export interface PlatformSettings {
  platformCommissionRate: number; // e.g. 0.15 for 15%
  gstRate: number; // e.g. 0.18 for 18%
  temporaryHoldMinutes: number; // e.g. 10
  cancellationWindowHours: number; // e.g. 2
  emergencyMaintenanceMode: boolean;
  instantPayoutsEnabled: boolean;
  supportHotline: string;
  supportEmail: string;
  activeZones: string[];
  listingTitleOptions?: string[];
  quickBookEnabled?: boolean;
  quickBookHoldMinutes?: number;
  quickBookMinDurationMinutes?: number;
  quickBookMaxDurationMinutes?: number;
  quickBookAllowedDurations?: number[];
  quickBookRadiusStepsKm?: number[];
}

export interface DashboardMetrics {
  totalCustomers: number;
  activeCustomers: number;
  suspendedCustomers: number;
  totalProviders?: number;
  totalParkingOwners: number;
  verifiedOwners: number;
  pendingOwnerVerification: number;
  pendingVerifications?: number;
  rejectedOwners: number;
  totalListings: number;
  activeListings: number;
  pendingListings: number;
  rejectedListings: number;
  availableParkingSpaces: number;
  totalBookings: number;
  upcomingBookings: number;
  activeBookings: number;
  completedBookings: number;
  cancelledBookings: number;
  confirmedBookings?: number;
  disputedBookings?: number;
  paymentTotals: number;
  grossTransactionVolume?: number;
  gmv?: number;
  platformRevenue: number;
  adminCommissionFee?: number;
  adminTaxCollected?: number;
  adminCommissionReversed?: number;
  adminAccountSettled?: number;
  adminAccountBalance?: number;
  totalRefunded?: number;
  platformCommissionRate?: number;
  gstRate?: number;
  overdueBookingsCount?: number;
  ownerPayableBalance: number;
  pendingPayouts: number;
  pendingHostPayouts?: number;
  refundRequests: number;
  supportTickets: number;
  openDisputes: number;
  maintenanceMode: boolean;
}

export interface AdminCommissionSummary {
  defaultCommissionRate: number;
  gstRate: number;
  grossCollections: number;
  grossCommissionAndTaxEarned: number;
  commissionFeeOnly: number;
  taxCollectedOnly: number;
  commissionReversed: number;
  netCommissionEarned: number;
  adminAccountSettled: number;
  adminAccountBalance: number;
  providerEscrowPayable: number;
  providerPayoutsDisbursed: number;
  pendingHostPayouts: number;
  totalRefundsDisbursed: number;
  maxCommissionPercentage?: number;
  totalGatewayChargesPaise?: number;
  totalRouteFeesPaise?: number;
  pendingOwnerSettlementsPaise?: number;
  onHoldTransfersPaise?: number;
  processingTransfersPaise?: number;
  completedSettlementsPaise?: number;
  failedTransfersPaise?: number;
  failedTransfersCount?: number;
  reversedTransfersPaise?: number;
  reversedTransfersCount?: number;
  openDiscrepanciesCount?: number;
}

export interface Country {
  id: string;
  name: string;
  iso_code: string;
  currency: string;
  phone_code: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface State {
  id: string;
  country_id: string;
  name: string;
  code: string;
  is_active: boolean;
  country?: Country;
  created_at?: string;
  updated_at?: string;
}

export interface City {
  id: string;
  name: string;
  state_id: string;
  country_id: string;
  code?: string | null;
  latitude: number;
  longitude: number;
  timezone?: string;
  is_active: boolean;
  state?: State;
  country?: Country;
  created_at?: string;
  updated_at?: string;
}

export interface Locality {
  id: string;
  city_id: string;
  name: string;
  postal_code?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  is_active: boolean;
  city?: City;
  created_at?: string;
  updated_at?: string;
}

export type GuideContentType = 'video' | 'post';
export type GuideAudienceCategory = 'driver' | 'host' | 'safety' | 'general';

export interface HowItWorksGuide {
  id: string;
  title: string;
  content_type: GuideContentType;
  category: GuideAudienceCategory;
  summary: string;
  body: string;
  video_url?: string | null;
  thumbnail_url?: string | null;
  duration_label?: string | null;
  display_order: number;
  is_published: boolean;
  created_by?: string | null;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export type HoldStatus = 'active' | 'converted' | 'expired' | 'released' | 'cancelled';

export type BookingType = 'instant' | 'scheduled';

export type BookingSource = 'quick_book' | 'scheduled';

export type NotificationPlatform = 'web' | 'android' | 'ios';
export type NotificationJobStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'cancelled';
export type NotificationDeliveryStatus = 'pending' | 'sent' | 'failed' | 'skipped';

export interface NotificationRecord {
  id: string;
  user_id: string;
  booking_id?: string | null;
  recipient_role: 'customer' | 'provider' | 'admin';
  title: string;
  message: string;
  notification_type: string;
  data?: Record<string, unknown> | null;
  link?: string | null;
  actions_json?: Array<{ label: string; action: string }> | null;
  idempotency_key?: string | null;
  is_read: boolean;
  read_at?: string | null;
  created_at: string;
}

export interface NotificationDevice {
  id: string;
  user_id: string;
  fcm_token: string;
  platform: NotificationPlatform;
  device_name?: string | null;
  user_agent?: string | null;
  is_active: boolean;
  last_seen_at: string;
  revoked_at?: string | null;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotificationPreferencesRecord {
  id: string;
  user_id: string;
  push_enabled: boolean;
  in_app_enabled: boolean;
  checkout_reminders_enabled: boolean;
  booking_alerts_enabled: boolean;
  overstay_alerts_enabled: boolean;
  admin_alerts_enabled: boolean;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotificationJob {
  id: string;
  booking_id?: string | null;
  user_id: string;
  recipient_role: 'customer' | 'provider' | 'admin';
  job_type: string;
  event_type: string;
  scheduled_at: string;
  status: NotificationJobStatus;
  attempt_count: number;
  max_attempts: number;
  idempotency_key: string;
  booking_schedule_version: number;
  payload: Record<string, unknown>;
  last_error?: string | null;
  processed_at?: string | null;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface NotificationDelivery {
  id: string;
  notification_id?: string | null;
  job_id?: string | null;
  user_id: string;
  device_id?: string | null;
  channel: 'push' | 'in_app';
  status: NotificationDeliveryStatus;
  provider_message_id?: string | null;
  provider_response?: Record<string, unknown> | null;
  error_code?: string | null;
  error_message?: string | null;
  attempt_count: number;
  sent_at?: string | null;
  created_at: string;
}

export interface CancellationPolicy {
  id: string;
  name: string;
  description: string;
  policy_content: string;
  policy_version: string;
  context: string;
  is_active: boolean;
  effective_from: string;
  created_by?: string | null;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookingPolicyAcceptance {
  id: string;
  booking_id: string;
  checkout_session_ref?: string | null;
  user_id: string;
  policy_id: string;
  policy_version: string;
  accepted: boolean;
  accepted_at: string;
  ip_address?: string | null;
  user_agent?: string | null;
  booking_snapshot?: Record<string, unknown>;
  created_at: string;
}

export interface CancellationRequest {
  id: string;
  booking_id: string;
  requested_by: string;
  requester_role: 'customer' | 'provider' | 'admin' | 'system';
  request_type: CancellationRequestType;
  reason: string;
  description?: string | null;
  status: CancellationStatus;
  admin_reviewed_by?: string | null;
  admin_reviewed_at?: string | null;
  admin_decision_reason?: string | null;
  internal_notes?: string | null;
  escalated: boolean;
  escalated_at?: string | null;
  created_at: string;
  updated_at: string;
  booking?: Booking;
  requester?: Profile;
}

export interface PaymentOrderRecord {
  id: string;
  booking_id: string;
  razorpay_order_id: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  receipt_number: string;
  created_at: string;
}

export interface PaymentTransactionRecord {
  id: string;
  order_id: string;
  booking_id: string;
  razorpay_payment_id: string;
  razorpay_order_id?: string | null;
  razorpay_signature: string;
  amount: number;
  currency?: string;
  refunded_amount?: number;
  is_duplicate?: boolean;
  method?: string | null;
  status: PaymentStatus;
  captured_at: string;
}

export interface RefundEntity {
  id: string;
  booking_id: string;
  cancellation_request_id?: string | null;
  payment_id?: string | null;
  razorpay_payment_id?: string | null;
  requested_amount: number;
  approved_amount?: number | null;
  currency: string;
  reason: string;
  refund_type: 'full' | 'partial' | 'duplicate_payment' | 'payment_failure';
  status: RefundStatus;
  payment_provider: string;
  provider_refund_id?: string | null;
  idempotency_key: string;
  failure_reason?: string | null;
  retry_count: number;
  approved_by?: string | null;
  initiated_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
  booking?: Booking;
}

export interface CancellationAuditLog {
  id: string;
  booking_id: string;
  cancellation_request_id?: string | null;
  actor_user_id?: string | null;
  actor_role: string;
  action: string;
  previous_status?: string | null;
  new_status?: string | null;
  reason?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

// ============================================================================
// RAZORPAY ROUTE MARKETPLACE, COMMISSION GOVERNANCE & RECONCILIATION TYPES
// ============================================================================

export type RouteOnboardingStatus =
  | 'NOT_STARTED'
  | 'PENDING'
  | 'UNDER_REVIEW'
  | 'NEEDS_INFORMATION'
  | 'ACTIVE'
  | 'REJECTED'
  | 'SUSPENDED';

export type RouteTransferStatus =
  | 'pending_account'
  | 'pending_route_approval'
  | 'created'
  | 'pending'
  | 'processed'
  | 'failed'
  | 'reversed'
  | 'partially_reversed';

export type RouteSettlementStatus =
  | 'pending'
  | 'on_hold'
  | 'processing'
  | 'settled'
  | 'failed'
  | 'reversed';

export interface PlatformCommissionSettings {
  id: string;
  settings_key: string;
  default_commission_percentage: number;
  max_commission_percentage: number;
  require_owner_consent_on_increase: boolean;
  effective_from: string;
  updated_by?: string | null;
  updated_at: string;
}

export interface OwnerCommissionOverride {
  id: string;
  owner_id: string;
  commission_percentage: number;
  pending_commission_percentage?: number | null;
  is_active: boolean;
  consent_status: 'not_required' | 'pending_owner_consent' | 'accepted' | 'declined';
  consent_requested_at?: string | null;
  consent_responded_at?: string | null;
  effective_from: string;
  reason: string;
  created_by?: string | null;
  updated_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CommissionHistoryEntry {
  id: string;
  old_percentage?: number | null;
  new_percentage: number;
  scope:
    | 'global_default'
    | 'owner_override'
    | 'owner_override_activated'
    | 'owner_override_deactivated'
    | 'owner_consent_requested'
    | 'owner_consent_accepted'
    | 'owner_consent_declined'
    | 'max_policy';
  owner_id?: string | null;
  reason: string;
  effective_from: string;
  changed_by?: string | null;
  changed_by_email?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface OwnerRouteAccount {
  id: string;
  owner_id: string;
  razorpay_linked_account_id?: string | null;
  razorpay_product_id?: string | null;
  onboarding_status: RouteOnboardingStatus;
  activation_status: RouteOnboardingStatus;
  razorpay_raw_status?: string | null;
  reference_id?: string | null;
  business_type?: string | null;
  tnc_accepted: boolean;
  tnc_accepted_at?: string | null;
  requirements_pending?: Array<Record<string, unknown>>;
  last_error?: string | null;
  last_synced_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentLedgerRecord {
  id: string;
  booking_id: string;
  extension_id?: string | null;
  customer_id: string;
  owner_id: string;
  razorpay_order_id: string;
  razorpay_payment_id: string;
  gross_amount_paise: number;
  commission_percentage: number;
  platform_commission_paise: number;
  owner_share_paise: number;
  gateway_fee_paise?: number | null;
  gateway_tax_paise?: number | null;
  route_fee_paise?: number | null;
  route_tax_paise?: number | null;
  payment_status: PaymentStatus;
  entry_kind: 'payment' | 'extension_payment' | 'adjustment';
  notes?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface OwnerTransferRecord {
  id: string;
  booking_id: string;
  extension_id?: string | null;
  payment_ledger_id?: string | null;
  owner_id: string;
  razorpay_payment_id?: string | null;
  razorpay_linked_account_id?: string | null;
  razorpay_transfer_id?: string | null;
  idempotency_key: string;
  amount_paise: number;
  reversed_amount_paise: number;
  transfer_status: RouteTransferStatus;
  settlement_status: RouteSettlementStatus;
  on_hold: boolean;
  on_hold_until?: string | null;
  razorpay_settlement_id?: string | null;
  route_fee_paise?: number | null;
  route_tax_paise?: number | null;
  released_at?: string | null;
  released_by?: string | null;
  settled_at?: string | null;
  failure_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface TransferReversalRecord {
  id: string;
  transfer_record_id: string;
  refund_id?: string | null;
  booking_id: string;
  razorpay_transfer_id: string;
  razorpay_reversal_id?: string | null;
  amount_paise: number;
  status: 'pending' | 'processed' | 'failed';
  idempotency_key: string;
  failure_reason?: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookEventInboxRecord {
  id: string;
  razorpay_event_id: string;
  event_type: string;
  entity_id?: string | null;
  payload: Record<string, unknown>;
  signature_verified: boolean;
  processing_status: 'received' | 'processing' | 'processed' | 'failed' | 'ignored';
  processing_attempts: number;
  last_error?: string | null;
  received_at: string;
  processed_at?: string | null;
}

export interface FinancialAuditLogRecord {
  id: string;
  actor_id?: string | null;
  actor_role?: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  previous_values?: Record<string, unknown> | null;
  new_values?: Record<string, unknown> | null;
  reason?: string | null;
  created_at: string;
}

export interface ReconciliationRunRecord {
  id: string;
  run_by?: string | null;
  status: 'running' | 'completed' | 'failed';
  checked_payments: number;
  checked_transfers: number;
  discrepancy_count: number;
  summary: Record<string, unknown>;
  created_at: string;
}

export interface ReconciliationDiscrepancyRecord {
  id: string;
  run_id?: string | null;
  discrepancy_type: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  booking_id?: string | null;
  razorpay_payment_id?: string | null;
  razorpay_transfer_id?: string | null;
  expected_paise?: number | null;
  actual_paise?: number | null;
  details: string;
  status: 'open' | 'acknowledged' | 'resolved';
  resolution_note?: string | null;
  resolved_by?: string | null;
  resolved_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface RefundAuditLog {
  id: string;
  refund_id: string;
  actor_user_id?: string | null;
  actor_role: string;
  action: string;
  previous_status?: string | null;
  new_status?: string | null;
  provider_reference?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface CancellationDashboardMetrics {
  totalRequests: number;
  pendingCustomerRequests: number;
  pendingOwnerRequests: number;
  approvedCancellations: number;
  rejectedRequests: number;
  refundsPending: number;
  refundsProcessing: number;
  refundsCompleted: number;
  failedRefunds: number;
  ownerCancellationRate: number;
}

export interface BookingConversation {
  id: string;
  booking_id: string;
  space_id: string;
  customer_id: string;
  provider_id: string;
  status: 'active' | 'closed' | 'archived';
  last_message_at?: string | null;
  last_message_preview?: string | null;
  customer_unread_count: number;
  provider_unread_count: number;
  deleted_at?: string | null;
  anonymized_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface BookingMessage {
  id: string;
  conversation_id: string;
  booking_id: string;
  sender_id: string;
  sender_role: 'customer' | 'provider' | 'admin' | 'system';
  body: string;
  is_read: boolean;
  read_at?: string | null;
  created_at: string;
}

export interface MessagingConversationView {
  conversation: BookingConversation;
  booking_id: string;
  booking_reference: string;
  booking_customer_reference?: string | null;
  booking_status: BookingStatus;
  start_time: string;
  end_time: string;
  space_id: string;
  space_title: string;
  space_identifier: string;
  space_public_id?: string | null;
  counterpart_name: string;
  counterpart_public_id?: string | null;
  counterpart_role: 'customer' | 'provider';
  unread_count: number;
  can_send: boolean;
}

// ============================================================================
// LEGAL, POLICY VERSIONING, CONSENT & DATA DELETION TYPES
// ============================================================================

export type LegalDocumentType =
  | 'privacy_policy'
  | 'terms_and_conditions'
  | 'cancellation_refund'
  | 'data_deletion'
  | 'contact'
  | 'about';

export type LegalDocumentStatus = 'draft' | 'published' | 'archived';

export type LegalAcceptanceType =
  | 'privacy_policy'
  | 'terms_and_conditions'
  | 'cancellation_refund'
  | 'data_deletion'
  | 'owner_responsibilities'
  | 'marketing_communications';

export type LegalAcceptanceContext =
  | 'registration'
  | 'checkout'
  | 'owner_listing'
  | 'policy_update';

export type DeletionRequestStatus =
  | 'pending'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'processing'
  | 'completed';

export type ContactCategory =
  | 'booking_support'
  | 'owner_support'
  | 'payment_refund'
  | 'privacy_deletion'
  | 'complaint_grievance'
  | 'general';

export interface LegalBusinessSettings {
  id: string;
  brand_name: string;
  legal_entity_name?: string | null;
  company_registration_cin?: string | null;
  gstin?: string | null;
  registered_address?: string | null;
  support_email?: string | null;
  support_phone?: string | null;
  privacy_email?: string | null;
  grievance_officer_name?: string | null;
  grievance_officer_designation?: string | null;
  grievance_officer_email?: string | null;
  grievance_officer_phone?: string | null;
  grievance_officer_address?: string | null;
  governing_jurisdiction: string;
  updated_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LegalDocument {
  id: string;
  document_type: LegalDocumentType;
  title: string;
  slug: string;
  version: string;
  summary?: string | null;
  content: string;
  status: LegalDocumentStatus;
  requires_reconsent: boolean;
  effective_at?: string | null;
  published_at?: string | null;
  created_by?: string | null;
  updated_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LegalAcceptance {
  id: string;
  user_id?: string | null;
  user_public_ref?: string | null;
  document_id?: string | null;
  document_type: LegalAcceptanceType;
  document_version: string;
  accepted: boolean;
  accepted_at: string;
  acceptance_context: LegalAcceptanceContext;
  related_booking_id?: string | null;
  marketing_consent: boolean;
  ip_address?: string | null;
  user_agent?: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface AccountDeletionObligationsSnapshot {
  checkedAt: string;
  userRole: string;
  activeBookingsCount: number;
  upcomingBookingsCount: number;
  overdueBookingsCount: number;
  unresolvedCancellationsCount: number;
  openDisputesCount: number;
  activeListingsCount: number;
  outstandingOwnerPayoutInr: number;
  historicalBookingsCount: number;
  historicalPaymentsCount: number;
  hasBlockingObligations: boolean;
  blockingReasons: string[];
  retentionRequired: boolean;
  retentionReasons: string[];
}

export interface AccountDeletionRequest {
  id: string;
  request_reference: string;
  user_id?: string | null;
  user_public_ref?: string | null;
  user_role: string;
  reason: string;
  status: DeletionRequestStatus;
  reauthenticated_at?: string | null;
  requested_at: string;
  reviewed_at?: string | null;
  reviewed_by?: string | null;
  completed_at?: string | null;
  rejection_reason?: string | null;
  retention_reason?: string | null;
  retention_review_date?: string | null;
  obligations_snapshot?: AccountDeletionObligationsSnapshot | Record<string, unknown>;
  processing_summary?: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  user_summary?: {
    public_id?: string | null;
    role: string;
    status?: string;
    masked_name?: string;
  };
}

export interface AccountDeletionAdminNote {
  id: string;
  deletion_request_id: string;
  author_id?: string | null;
  author_role: string;
  note: string;
  created_at: string;
}

export interface DataRetentionRecord {
  id: string;
  deletion_request_id?: string | null;
  subject_ref: string;
  data_category:
    | 'payment_transactions'
    | 'tax_accounting'
    | 'booking_records'
    | 'consent_evidence'
    | 'dispute_fraud';
  legal_basis: string;
  retention_review_date: string;
  status: 'retained' | 'reviewed' | 'purged';
  notes?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ContactSubmission {
  id: string;
  reference_number: string;
  user_id?: string | null;
  name: string;
  email: string;
  phone?: string | null;
  category: ContactCategory;
  booking_reference?: string | null;
  subject: string;
  message: string;
  status: 'new' | 'in_progress' | 'resolved' | 'closed';
  ip_hash?: string | null;
  created_at: string;
  updated_at: string;
}

export interface LegalAuditLog {
  id: string;
  actor_id?: string | null;
  actor_role: string;
  action: string;
  entity_type:
    | 'legal_document'
    | 'legal_acceptance'
    | 'deletion_request'
    | 'business_settings'
    | 'contact_submission'
    | 'data_retention';
  entity_id: string;
  target_user_id?: string | null;
  details: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}
