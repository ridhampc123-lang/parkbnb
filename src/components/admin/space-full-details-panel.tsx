import Link from 'next/link';
import {
  Building2,
  Car,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  IndianRupee,
  Lock,
  MapPin,
  Navigation,
  Shield,
  ShieldCheck,
  Sparkles,
  User,
  Zap,
  Calendar,
} from 'lucide-react';
import {
  ParkingSpace,
  Profile,
  ProviderProfile,
  WeeklyScheduleRule,
} from '@/types/database';
import {
  formatSpaceEnumLabel,
  formatSpaceFullAddress,
  PARKING_TYPE_LABELS,
  PROPERTY_TYPE_LABELS,
  resolveSpaceGoogleMapsUrl,
  SECURITY_FEATURE_LABELS,
  VEHICLE_TYPE_LABELS,
} from '@/lib/constants/space-labels';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export interface SpaceOwnerDetailsBundle {
  profile: Profile | null;
  provider: ProviderProfile | null;
  legalAcceptedAt?: string | null;
}

export function SpaceFullDetailsPanel({
  space,
  owner,
  resolvedRegion,
  weeklyRules = [],
  defaultCommissionRate = 0.15,
  showOwnerCard = true,
}: {
  space: ParkingSpace;
  owner?: SpaceOwnerDetailsBundle | null;
  resolvedRegion?: { stateName?: string; countryName?: string };
  weeklyRules?: WeeklyScheduleRule[];
  defaultCommissionRate?: number;
  showOwnerCard?: boolean;
}) {
  const mapsUrl = resolveSpaceGoogleMapsUrl(space);
  const fullAddress = formatSpaceFullAddress(space, resolvedRegion);
  const landmarkText = space.landmark || space.property?.landmark;
  const securityFeatures = Array.isArray(space.security_features) ? space.security_features : [];
  const vehicleTypes = Array.isArray(space.vehicle_types) ? space.vehicle_types : [];
  const ownerProfile = owner?.profile || null;
  const ownerProvider = owner?.provider || null;
  const effectiveCommPct = Math.round(((ownerProvider?.commission_rate ?? defaultCommissionRate) * 100) * 10) / 10;

  return (
    <div className="space-y-4 text-xs">
      {/* 1. Location, Property & Navigation */}
      <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
          <h4 className="font-bold text-slate-200 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
            <MapPin className="w-3.5 h-3.5 text-cyan-400" />
            <span>Property, Location &amp; GPS Navigation</span>
          </h4>
          {mapsUrl && (
            <a
              href={mapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 border border-blue-500/30 text-[11px] font-semibold w-fit transition-colors"
            >
              <Navigation className="w-3 h-3" />
              <span>Verify Pin on Google Maps</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div>
            <span className="text-[10px] text-slate-500 uppercase font-semibold block">
              Building / Society / Complex
            </span>
            <span className="font-bold text-white">
              {space.property?.title || 'Not specified'}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 uppercase font-semibold block">
              Property Classification
            </span>
            <span className="font-semibold text-slate-200">
              {formatSpaceEnumLabel(space.property?.property_type, PROPERTY_TYPE_LABELS, 'Commercial')}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 uppercase font-semibold block">
              Locality / City / State
            </span>
            <span className="font-semibold text-slate-200">
              {[space.property?.area, space.property?.city, resolvedRegion?.stateName, resolvedRegion?.countryName]
                .filter(Boolean)
                .join(', ') || 'Not specified'}
            </span>
          </div>
          <div>
            <span className="text-[10px] text-slate-500 uppercase font-semibold block">
              PIN Code &amp; Coordinates
            </span>
            <span className="font-mono text-slate-200">
              {space.property?.postal_code || 'N/A'} •{' '}
              {space.property?.latitude ? `${Number(space.property.latitude).toFixed(4)}°N, ${Number(space.property.longitude).toFixed(4)}°E` : 'No GPS'}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
          <div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800/80">
            <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-0.5">
              Full Street Address
            </span>
            <p className="text-slate-200 leading-relaxed">{fullAddress}</p>
          </div>
          <div className="p-2.5 rounded-lg bg-amber-950/20 border border-amber-500/20">
            <span className="text-[10px] text-amber-300 uppercase font-semibold flex items-center gap-1 mb-0.5">
              <Sparkles className="w-3 h-3" />
              <span>Nearby Landmark / Visual Cue</span>
            </span>
            <p className="text-amber-100 font-medium">
              {landmarkText || 'No landmark provided'}
            </p>
          </div>
        </div>
      </div>

      {/* 2. Spot Architecture, Pricing, Vehicles & Security */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3">
          <h4 className="font-bold text-slate-200 uppercase tracking-wider text-[11px] flex items-center gap-1.5 border-b border-slate-800/80 pb-2">
            <Car className="w-3.5 h-3.5 text-purple-400" />
            <span>Spot Specs, Dimensions &amp; Vehicles</span>
          </h4>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Slot Identifier</span>
              <span className="font-mono font-bold text-white">{space.identifier}</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Structure Type</span>
              <span className="text-slate-200 font-semibold">
                {formatSpaceEnumLabel(space.parking_type, PARKING_TYPE_LABELS, 'Covered')}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Max Height Limit</span>
              <span className="font-mono text-slate-200">
                {space.height_limit_meters ? `${space.height_limit_meters} m` : 'No limit'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">EV Charging</span>
              <span className={`font-semibold inline-flex items-center gap-1 ${space.has_ev_charging ? 'text-emerald-300' : 'text-slate-400'}`}>
                <Zap className="w-3 h-3" />
                {space.has_ev_charging ? 'Available' : 'None'}
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Capacity</span>
              <span className="font-mono text-slate-200">{space.total_capacity || 1} bay(s)</span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Submitted At</span>
              <span className="text-slate-300">
                {space.created_at ? new Date(space.created_at).toLocaleString('en-IN') : 'N/A'}
              </span>
            </div>
          </div>

          <div>
            <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-1.5">
              Permitted Vehicle Classes ({vehicleTypes.length})
            </span>
            {vehicleTypes.length === 0 ? (
              <span className="text-slate-400">Standard cars (default)</span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {vehicleTypes.map((vt) => (
                  <span
                    key={vt}
                    className="px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-200 border border-purple-500/30 text-[10px] font-semibold"
                  >
                    {formatSpaceEnumLabel(vt, VEHICLE_TYPE_LABELS)}
                  </span>
                ))}
              </div>
            )}
          </div>

          <div>
            <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-1.5">
              Security &amp; Facility Amenities ({securityFeatures.length})
            </span>
            {securityFeatures.length === 0 ? (
              <span className="text-slate-400">No amenities listed</span>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {securityFeatures.map((feat) => (
                  <span
                    key={feat}
                    className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 text-[10px] font-semibold"
                  >
                    {formatSpaceEnumLabel(feat, SECURITY_FEATURE_LABELS)}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 3. Tariff, Schedule & Gate Access */}
        <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3">
          <h4 className="font-bold text-slate-200 uppercase tracking-wider text-[11px] flex items-center gap-1.5 border-b border-slate-800/80 pb-2">
            <IndianRupee className="w-3.5 h-3.5 text-emerald-400" />
            <span>Tariff Rates, Duration &amp; Availability</span>
          </h4>

          <div className="grid grid-cols-3 gap-2.5">
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-500 uppercase block">Hourly Rate</span>
              <span className="font-mono text-sm font-black text-white">₹{space.hourly_rate}</span>
              <span className="text-[10px] text-slate-400">/hr</span>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-500 uppercase block">Daily Cap (24h)</span>
              <span className="font-mono text-sm font-bold text-slate-200">
                {space.daily_rate ? `₹${space.daily_rate}` : 'N/A'}
              </span>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900 border border-slate-800">
              <span className="text-[10px] text-slate-500 uppercase block">Monthly Pass</span>
              <span className="font-mono text-sm font-bold text-slate-200">
                {space.monthly_rate ? `₹${space.monthly_rate}` : 'N/A'}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-[11px]">
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Min / Max Duration</span>
              <span className="font-mono text-slate-200">
                {space.min_duration_hours || 1}h – {space.max_duration_hours || 720}h
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Availability Mode</span>
              <span className="text-cyan-300 font-semibold">
                {space.availability_schedule_mode === 'custom_weekly' ? 'Custom Weekly' : 'Every Day'} ({space.availability_status || 'open'})
              </span>
            </div>
            <div>
              <span className="text-[10px] text-slate-500 uppercase font-semibold block">Timezone &amp; Lead</span>
              <span className="text-slate-300">
                {space.availability_timezone || 'Asia/Kolkata'} • {space.min_lead_time_minutes ?? 0}m lead
              </span>
            </div>
          </div>

          {weeklyRules.length > 0 && (
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1">
              <span className="text-[10px] text-slate-400 uppercase font-semibold flex items-center gap-1">
                <Calendar className="w-3 h-3 text-purple-400" />
                <span>Weekly Schedule Rules</span>
              </span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 font-mono text-[10px] text-slate-300">
                {weeklyRules.map((r) => (
                  <div key={r.id} className="flex items-center justify-between bg-slate-950 px-2 py-1 rounded border border-slate-800">
                    <span>{DAY_NAMES[r.day_of_week] || r.day_of_week}</span>
                    <span>{r.is_enabled ? `${r.start_time.slice(0, 5)}–${r.end_time.slice(0, 5)}` : 'OFF'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {space.description && (
            <div className="p-2.5 rounded-lg bg-slate-900/80 border border-slate-800">
              <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-0.5">
                Listing Description &amp; EV Notes
              </span>
              <p className="text-slate-300 leading-relaxed whitespace-pre-wrap">{space.description}</p>
            </div>
          )}

          <div className="p-3 rounded-lg bg-purple-950/20 border border-purple-500/30">
            <span className="font-bold text-purple-300 flex items-center gap-1.5 mb-1 uppercase text-[10px] tracking-wider">
              <Lock className="w-3 h-3" />
              <span>Gate Entry Procedures &amp; Access Instructions</span>
            </span>
            <p className="text-slate-200 whitespace-pre-wrap leading-relaxed">
              {space.access_instructions || 'No gate access instructions provided.'}
            </p>
          </div>
        </div>
      </div>

      {/* 4. Owner Identity, KYC, Banking / Payout & Legal Declaration */}
      {showOwnerCard && (
        <div className="p-4 rounded-xl bg-slate-950/90 border border-slate-800 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
            <h4 className="font-bold text-slate-200 uppercase tracking-wider text-[11px] flex items-center gap-1.5">
              <Building2 className="w-3.5 h-3.5 text-emerald-400" />
              <span>Host / Owner Unmasked Identity, KYC &amp; Payout Details</span>
            </h4>
            <div className="flex items-center gap-3">
              {owner?.legalAcceptedAt && (
                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  <ShieldCheck className="w-3 h-3" />
                  Ownership Declaration Signed ({new Date(owner.legalAcceptedAt).toLocaleDateString('en-IN')})
                </span>
              )}
              {ownerProfile && (
                <Link
                  href={`/admin/hosts/${ownerProfile.id}`}
                  className="text-emerald-400 font-bold hover:underline inline-flex items-center gap-1 text-[11px]"
                >
                  <User className="w-3 h-3" />
                  <span>Open Owner File →</span>
                </Link>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Identity & KYC */}
            <div className="grid grid-cols-2 gap-2.5 bg-slate-900/70 p-3 rounded-lg border border-slate-800/80">
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Owner Name</span>
                <span className="font-bold text-white">{ownerProfile?.full_name || 'Unknown Owner'}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Business / Entity</span>
                <span className="font-semibold text-emerald-300">
                  {ownerProvider?.business_name || 'Individual Host'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Owner Public ID</span>
                <span className="font-mono text-slate-200">
                  {ownerProvider?.owner_public_id || space.owner_public_id || space.provider_id}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Provider Type &amp; KYC</span>
                <span className="text-slate-200 capitalize">
                  {(ownerProvider?.provider_type || 'individual_residential').replace(/_/g, ' ')} •{' '}
                  <strong className="text-emerald-300 uppercase">
                    {ownerProvider?.verification_status || 'unknown'}
                  </strong>
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Email</span>
                <span className="font-mono text-slate-200 break-all">{ownerProfile?.email || 'None'}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Mobile Phone</span>
                <span className="font-mono text-slate-200">
                  {ownerProfile?.phone || 'None'}{' '}
                  {ownerProfile?.phone_verified && (
                    <span className="text-emerald-400 text-[10px]">(Verified)</span>
                  )}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">PAN / GSTIN</span>
                <span className="font-mono text-slate-300">
                  {ownerProvider?.pan_number || 'N/A'} / {ownerProvider?.gstin || 'N/A'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Admin Commission</span>
                <span className="font-mono font-bold text-purple-300">{effectiveCommPct}%</span>
              </div>
            </div>

            {/* Payout / Bank Details */}
            <div className="grid grid-cols-2 gap-2.5 bg-slate-900/70 p-3 rounded-lg border border-slate-800/80">
              <div className="col-span-2 flex items-center justify-between border-b border-slate-800 pb-1.5">
                <span className="text-[10px] text-slate-400 uppercase font-bold flex items-center gap-1">
                  <CreditCard className="w-3 h-3 text-cyan-400" />
                  <span>Submitted Payout Destination</span>
                </span>
                <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-cyan-500/10 text-cyan-300 border border-cyan-500/20">
                  {ownerProvider?.payout_preference === 'upi' ? 'UPI Preferred' : 'Bank NEFT/IMPS'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Account Holder</span>
                <span className="font-semibold text-white">
                  {ownerProvider?.bank_account_holder || 'Not provided'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Bank Name</span>
                <span className="text-slate-200">{ownerProvider?.bank_name || 'Not provided'}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">Account Number (Full)</span>
                <span className="font-mono font-bold text-cyan-300">
                  {ownerProvider?.bank_account_number || 'Not provided'}
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-500 uppercase block">IFSC Code</span>
                <span className="font-mono text-slate-200">
                  {ownerProvider?.bank_ifsc_code || 'Not provided'}
                </span>
              </div>
              <div className="col-span-2">
                <span className="text-[10px] text-slate-500 uppercase block">UPI ID (VPA)</span>
                <span className="font-mono text-emerald-400">
                  {ownerProvider?.upi_id || 'Not provided'}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
