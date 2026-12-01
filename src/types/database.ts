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
export type PaymentStatus = 'created' | 'authorized' | 'captured' | 'refunded' | 'partially_refunded' | 'failed';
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
    sms: boolean;
    whatsapp: boolean;
    email: boolean;
  };
  risk_score?: number;
  privacy_settings?: {
    marketing_emails?: boolean;
    in_app_notifications?: boolean;
    data_retention_days?: number;
  };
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
  is_active: boolean;
  availability_status?: 'open' | 'closed';
  availability_schedule_mode?: 'every_day' | 'custom_weekly';
  availability_timezone?: string;
  availability_updated_at?: string | null;
  availability_updated_by?: string | null;
  admin_availability_override?: 'force_closed' | null;
  min_lead_time_minutes?: number;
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
  start_time: string;
  end_time: string;
  expires_at: string;
  is_active: boolean;
  created_at: string;
}

export interface Booking {
  id: string;
  booking_reference: string;
  booking_customer_reference?: string; // e.g. PBN-REF-8M2Q4K9X
  customer_display_name?: string; // e.g. "Rahul S." (Masked for privacy)
  owner_public_id?: string | null; // e.g. PBN-O-7K9X4M2Q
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
  overstay_minutes?: number | null;
  overstay_amount?: number | null;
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
  ownerPayableBalance: number;
  pendingPayouts: number;
  pendingHostPayouts?: number;
  refundRequests: number;
  supportTickets: number;
  openDisputes: number;
  maintenanceMode: boolean;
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
