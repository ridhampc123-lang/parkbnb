import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import {
  formatSpaceEnumLabel,
  formatSpaceFullAddress,
  PARKING_TYPE_LABELS,
  PROPERTY_TYPE_LABELS,
  resolveSpaceGoogleMapsUrl,
  SECURITY_FEATURE_LABELS,
  sortSpacePhotos,
  VEHICLE_TYPE_LABELS,
} from '../src/lib/constants/space-labels';
import { ParkingSpace } from '../src/types/database';

describe('Admin Space Verification & Full Details Rendering', () => {
  it('1. Sorts photos with cover (is_primary) first and respects display_order', () => {
    const sorted = sortSpacePhotos([
      { id: '2', space_id: 's1', storage_path: 'https://example.com/2.jpg', is_primary: false, display_order: 2, created_at: '' },
      { id: '1', space_id: 's1', storage_path: 'https://example.com/1.jpg', is_primary: false, display_order: 1, created_at: '' },
      { id: '3', space_id: 's1', storage_path: 'https://example.com/cover.jpg', is_primary: true, display_order: 5, created_at: '' },
    ]);

    assert.equal(sorted[0].id, '3');
    assert.equal(sorted[1].id, '1');
    assert.equal(sorted[2].id, '2');
  });

  it('2. Formats full address using actual city/state/country without hardcoding Ahmedabad', () => {
    const space = {
      id: 's1',
      property_id: 'p1',
      provider_id: 'u1',
      identifier: 'B-12',
      title: 'Covered Slot',
      parking_type: 'covered',
      hourly_rate: 60,
      min_duration_hours: 1,
      max_duration_hours: 24,
      security_features: ['cctv'],
      has_ev_charging: false,
      status: 'submitted',
      is_active: false,
      created_at: '',
      updated_at: '',
      property: {
        id: 'p1',
        provider_id: 'u1',
        title: 'Hiranandani Gardens',
        property_type: 'apartment_complex',
        address_line1: 'Tower A, Powai',
        area: 'Powai',
        city: 'Mumbai',
        postal_code: '400076',
        latitude: 19.1197,
        longitude: 72.9051,
        created_at: '',
      },
    } as ParkingSpace;

    const full = formatSpaceFullAddress(space, { stateName: 'Maharashtra', countryName: 'India' });
    assert.ok(full.includes('Mumbai'));
    assert.ok(full.includes('Maharashtra'));
    assert.ok(full.includes('400076'));
    assert.ok(!full.includes('Ahmedabad'));
  });

  it('3. Resolves Google Maps URL directly or falls back to lat/lng search URL', () => {
    const withLink = {
      google_maps_link: 'https://maps.app.goo.gl/test123',
      property: { latitude: 23.0, longitude: 72.5 },
    } as unknown as ParkingSpace;
    assert.equal(resolveSpaceGoogleMapsUrl(withLink), 'https://maps.app.goo.gl/test123');

    const withoutLink = {
      property: { latitude: 19.1197, longitude: 72.9051 },
    } as unknown as ParkingSpace;
    assert.equal(
      resolveSpaceGoogleMapsUrl(withoutLink),
      'https://www.google.com/maps/search/?api=1&query=19.1197,72.9051'
    );
  });

  it('4. Maps property, parking, vehicle, and security enums to human-readable labels', () => {
    assert.equal(formatSpaceEnumLabel('apartment_complex', PROPERTY_TYPE_LABELS), 'Gated Residential Society');
    assert.equal(formatSpaceEnumLabel('basement', PARKING_TYPE_LABELS), 'Underground Basement');
    assert.equal(formatSpaceEnumLabel('ev_four_wheeler', VEHICLE_TYPE_LABELS), 'EV Cars (Nexon, ZS EV)');
    assert.equal(formatSpaceEnumLabel('boom_barrier', SECURITY_FEATURE_LABELS), 'Automated Boom Barrier');
  });

  it('5. Admin verifications & layout include full details and pending listings badge', () => {
    const verificationsClientSrc = fs.readFileSync('src/app/(admin)/admin/verifications/verifications-client.tsx', 'utf8');
    const adminLayoutSrc = fs.readFileSync('src/app/(admin)/admin/layout.tsx', 'utf8');
    const fullPanelSrc = fs.readFileSync('src/components/admin/space-full-details-panel.tsx', 'utf8');

    assert.ok(!verificationsClientSrc.includes(', Ahmedabad ('), 'Should not hardcode Ahmedabad in verifications UI');
    assert.ok(adminLayoutSrc.includes('metrics.pendingVerifications'), 'Admin sidebar should count pending space verifications');
    assert.ok(fullPanelSrc.includes('Submitted Payout Destination'), 'Full details panel should show host payout details');
    assert.ok(fullPanelSrc.includes('Gate Entry Procedures'), 'Full details panel should show gate entry instructions');
    assert.ok(fullPanelSrc.includes('Security &amp; Facility Amenities'), 'Full details panel should show security features');
    assert.ok(fullPanelSrc.includes('Permitted Vehicle Classes'), 'Full details panel should show vehicle types');
  });
});
