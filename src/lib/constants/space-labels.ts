import { ParkingSpace, ParkingSpacePhoto } from '@/types/database';

export const PROPERTY_TYPE_LABELS: Record<string, string> = {
  apartment_complex: 'Gated Residential Society',
  commercial_lot: 'Commercial IT Park / Mall',
  independent_house: 'Private Bungalow Driveway',
  open_plot: 'Gated Private Open Ground',
  residential: 'Residential Property',
};

export const PARKING_TYPE_LABELS: Record<string, string> = {
  covered: 'Covered / Stilt (Shade)',
  basement: 'Underground Basement',
  multi_level: 'Multi-Level / Podium',
  open: 'Open Surface (Gated)',
};

export const VEHICLE_TYPE_LABELS: Record<string, string> = {
  car_sedan: 'Sedans (City, Verna, Ciaz)',
  car_suv: 'SUVs (Creta, Fortuner)',
  car_hatchback: 'Hatchbacks (Swift, i20)',
  ev_four_wheeler: 'EV Cars (Nexon, ZS EV)',
  two_wheeler: 'Motorcycles & Scooters',
  ev_two_wheeler: 'Electric Scooters (Ola, Ather)',
};

export const SECURITY_FEATURE_LABELS: Record<string, string> = {
  cctv: '24/7 CCTV Surveillance',
  gated_security: 'Manned Security Guard',
  boom_barrier: 'Automated Boom Barrier',
  elevator: 'Elevator / Lift Access',
  lighting: 'Well-Lit at Night',
  valet: 'Valet Assistance',
  wide_slot: 'Wide Door Clearance',
  '24x7_access': '24/7 Unlimited Access',
};

export function formatSpaceEnumLabel(
  value: string | null | undefined,
  dictionary: Record<string, string>,
  fallback = 'Standard'
): string {
  if (!value) return fallback;
  return dictionary[value] || value.replace(/_/g, ' ');
}

export function sortSpacePhotos(photos?: ParkingSpacePhoto[] | null): ParkingSpacePhoto[] {
  if (!Array.isArray(photos) || photos.length === 0) return [];
  return [...photos].sort((a, b) => {
    if (a.is_primary && !b.is_primary) return -1;
    if (!a.is_primary && b.is_primary) return 1;
    return (a.display_order ?? 0) - (b.display_order ?? 0);
  });
}

export function resolveSpaceGoogleMapsUrl(space: ParkingSpace): string | null {
  const direct = space.google_maps_link || space.property?.google_maps_link;
  if (direct && direct.trim()) return direct.trim();
  const lat = space.property?.latitude;
  const lng = space.property?.longitude;
  if (lat !== undefined && lng !== undefined && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
    return `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }
  return null;
}

export function formatSpaceFullAddress(
  space: ParkingSpace,
  resolvedRegion?: { stateName?: string; countryName?: string }
): string {
  const parts = [
    space.property?.address_line1,
    space.property?.address_line2,
    space.property?.area,
    space.property?.city,
    resolvedRegion?.stateName,
    resolvedRegion?.countryName,
    space.property?.postal_code,
  ].filter(Boolean);
  return parts.join(', ') || 'Address not provided';
}
