import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { locationRepo } from '../src/lib/location/location-repository';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { reverseGeocodeCoordinates } from '../src/lib/location/geocoding';
import { ParkingSpace } from '../src/types/database';

describe('ParkBnB Advanced Location, City Selection & Cross-City Isolation Suite', () => {
  const store = getLocalStore();

  test('1. Admin State & City Management + Duplicate Prevention', async () => {
    const uniqueStateName = `TestState_${Date.now()}`;
    const uniqueStateCode = 'TS';

    // Create State
    const stRes = await locationRepo.createState({
      name: uniqueStateName,
      code: uniqueStateCode,
      isActive: true,
    });
    assert.ok(stRes.state, 'State creation should succeed');
    assert.strictEqual(stRes.state.name, uniqueStateName);

    // Prevent Duplicate State
    const dupStateRes = await locationRepo.createState({
      name: uniqueStateName,
      code: uniqueStateCode,
    });
    assert.ok(dupStateRes.error, 'Duplicate state name must be rejected');

    // Create City under State
    const cityRes = await locationRepo.createCity({
      stateId: stRes.state.id,
      name: `TestCity_${Date.now()}`,
      code: 'TST',
      latitude: 22.5,
      longitude: 71.5,
      isActive: true,
    });
    assert.ok(cityRes.city, 'City creation under active state should succeed');

    // Prevent Duplicate City in same State
    const dupCityRes = await locationRepo.createCity({
      stateId: stRes.state.id,
      name: cityRes.city.name,
    });
    assert.ok(dupCityRes.error, 'Duplicate city in same state must be rejected');

    // Safe Deletion when zero dependencies exist
    const delRes = await locationRepo.deleteCity(cityRes.city.id);
    assert.strictEqual(delRes.success, true, 'Empty city with zero dependencies can be deleted');
  });

  test('2. Owner Cascading Location Hierarchy Validation', async () => {
    const cities = await locationRepo.getCities({ activeOnly: true });
    const ahmedabad = cities.find((c) => c.name.toLowerCase() === 'ahmedabad');
    const surat = cities.find((c) => c.name.toLowerCase() === 'surat');
    assert.ok(ahmedabad, 'Ahmedabad must exist in active cities');
    assert.ok(surat, 'Surat must exist in active cities');

    const states = await locationRepo.getStates({ activeOnly: true });
    const maharashtra = states.find((s) => s.name.toLowerCase() === 'maharashtra');
    assert.ok(maharashtra, 'Maharashtra must exist in active states');

    // Valid relationship: Gujarat -> Ahmedabad
    const validCheck = await locationRepo.validateOwnerLocationHierarchy({
      stateId: ahmedabad.state_id,
      cityId: ahmedabad.id,
    });
    assert.strictEqual(validCheck.valid, true, 'Valid Gujarat -> Ahmedabad relationship must pass');

    // Invalid cross-state relationship: Maharashtra -> Ahmedabad
    const mismatchCheck = await locationRepo.validateOwnerLocationHierarchy({
      stateId: maharashtra.id,
      cityId: ahmedabad.id,
    });
    assert.strictEqual(mismatchCheck.valid, false, 'Mismatched state-city relationship must be rejected');

    // Unregistered arbitrary city name
    const unknownCityCheck = await locationRepo.validateOwnerLocationHierarchy({
      cityName: 'AtlantisFakeCity',
    });
    assert.strictEqual(unknownCityCheck.valid, false, 'Unregistered arbitrary city must be rejected');

    // Cross-city locality validation: Vesu (Surat locality) submitted under Ahmedabad
    const suratLocalities = await locationRepo.getLocalities({ cityId: surat.id });
    const vesu = suratLocalities.find((l) => l.name.toLowerCase() === 'vesu');
    if (vesu) {
      const crossLocCheck = await locationRepo.validateOwnerLocationHierarchy({
        cityId: ahmedabad.id,
        localityId: vesu.id,
      });
      assert.strictEqual(crossLocCheck.valid, false, 'Locality belonging to Surat must be rejected under Ahmedabad');
    }
  });

  test('3. Cross-City Isolation: Ahmedabad vs Surat vs City with Zero Listings', async () => {
    const cities = await locationRepo.getCities({ activeOnly: true });
    const ahmedabad = cities.find((c) => c.name.toLowerCase() === 'ahmedabad')!;
    const surat = cities.find((c) => c.name.toLowerCase() === 'surat')!;
    const vadodara = cities.find((c) => c.name.toLowerCase() === 'vadodara')!;

    // Create dedicated test spaces in Ahmedabad and Surat
    const ahmSpaceId = crypto.randomUUID();
    const ahmSpace: ParkingSpace = {
      id: ahmSpaceId,
      property_id: crypto.randomUUID(),
      provider_id: 'usr-host-ahmedabad-01',
      identifier: 'AHM-ISO-1',
      title: 'SG Highway Corporate Isolation Test Slot',
      parking_type: 'covered',
      hourly_rate: 60,
      min_duration_hours: 1,
      max_duration_hours: 24,
      security_features: ['cctv'],
      has_ev_charging: false,
      status: 'approved',
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      property: {
        id: crypto.randomUUID(),
        provider_id: 'usr-host-ahmedabad-01',
        country_id: ahmedabad.country_id,
        state_id: ahmedabad.state_id,
        city_id: ahmedabad.id,
        title: 'SG Highway Plaza',
        property_type: 'commercial_lot',
        address_line1: 'SG Highway, Bodakdev',
        area: 'SG Highway',
        city: 'Ahmedabad',
        postal_code: '380054',
        latitude: 23.0338,
        longitude: 72.515,
        created_at: new Date().toISOString(),
      },
    };
    store.createSpace(ahmSpace);

    const suratSpaceId = crypto.randomUUID();
    const suratSpace: ParkingSpace = {
      id: suratSpaceId,
      property_id: crypto.randomUUID(),
      provider_id: 'usr-host-ahmedabad-01',
      identifier: 'STV-ISO-1',
      title: 'Vesu VIP Road Surat Isolation Test Slot',
      parking_type: 'covered',
      hourly_rate: 45,
      min_duration_hours: 1,
      max_duration_hours: 24,
      security_features: ['cctv'],
      has_ev_charging: true,
      status: 'approved',
      is_active: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      property: {
        id: crypto.randomUUID(),
        provider_id: 'usr-host-ahmedabad-01',
        country_id: surat.country_id,
        state_id: surat.state_id,
        city_id: surat.id,
        title: 'Vesu Business Hub',
        property_type: 'commercial_lot',
        address_line1: 'VIP Road, Vesu',
        area: 'Vesu',
        city: 'Surat',
        postal_code: '395007',
        latitude: 21.1418,
        longitude: 72.7709,
        created_at: new Date().toISOString(),
      },
    };
    store.createSpace(suratSpace);

    // Search Ahmedabad -> MUST contain ahmSpace, MUST NOT contain suratSpace
    const ahmSearch = await locationRepo.searchApprovedSpacesStrict({ cityId: ahmedabad.id });
    assert.ok(ahmSearch.spaces.some((s) => s.id === ahmSpaceId), 'Ahmedabad search must include Ahmedabad test space');
    assert.strictEqual(
      ahmSearch.spaces.some((s) => s.property?.city.toLowerCase() !== 'ahmedabad'),
      false,
      'Ahmedabad search must NEVER return non-Ahmedabad listings'
    );

    // Search Surat -> MUST contain suratSpace, MUST NOT contain ahmSpace
    const suratSearch = await locationRepo.searchApprovedSpacesStrict({ cityId: surat.id });
    assert.ok(suratSearch.spaces.some((s) => s.id === suratSpaceId), 'Surat search must include Surat test space');
    assert.strictEqual(
      suratSearch.spaces.some((s) => s.property?.city.toLowerCase() !== 'surat'),
      false,
      'Surat search must NEVER return Ahmedabad or other city listings'
    );

    // Search Vadodara (zero listings) -> MUST return 0 spaces, NO fallback to Ahmedabad/Surat!
    const vadodaraSearch = await locationRepo.searchApprovedSpacesStrict({ cityId: vadodara.id });
    assert.strictEqual(vadodaraSearch.spaces.length, 0, 'City with zero listings must return empty list without fallback');
  });

  test('4. City Deactivation Impact & Integrity Protection', async () => {
    const cities = await locationRepo.getCities({ activeOnly: true });
    const surat = cities.find((c) => c.name.toLowerCase() === 'surat')!;

    // Attempt hard deletion on Surat (which has a space from test 3) -> MUST be blocked
    const delBlocked = await locationRepo.deleteCity(surat.id);
    assert.ok(delBlocked.error, 'Hard delete of a city with existing listings must be blocked');

    // Deactivate Surat
    const deactRes = await locationRepo.updateCity(surat.id, { is_active: false });
    assert.strictEqual(deactRes.city?.is_active, false);

    // Customer search in Surat must return 0 listings while inactive
    const inactiveSearch = await locationRepo.searchApprovedSpacesStrict({ cityId: surat.id });
    assert.strictEqual(inactiveSearch.spaces.length, 0, 'Deactivated city must expose zero spaces to customer discovery');

    // Owner attempting to create listing in deactivated Surat must be rejected
    const ownerCheck = await locationRepo.validateOwnerLocationHierarchy({ cityId: surat.id });
    assert.strictEqual(ownerCheck.valid, false, 'Owner cannot create listings in an inactive city');

    // Reactivate Surat to restore clean state
    await locationRepo.updateCity(surat.id, { is_active: true });
    const reactivatedSearch = await locationRepo.searchApprovedSpacesStrict({ cityId: surat.id });
    assert.ok(reactivatedSearch.spaces.length >= 1, 'Reactivated city restores listings immediately');
  });

  test('5. Near Me Coordinates Resolution & Boundary Enforcement', async () => {
    const activeCities = await locationRepo.getCities({ activeOnly: true });

    // Invalid coordinates fail safely
    const invalidRes = await reverseGeocodeCoordinates(NaN, NaN, activeCities);
    assert.strictEqual(invalidRes.success, false);

    // Coordinates near Surat (21.1418, 72.7709) resolve cleanly to Surat
    const suratGeo = await reverseGeocodeCoordinates(21.1418, 72.7709, activeCities);
    assert.strictEqual(suratGeo.success, true);
    assert.strictEqual(suratGeo.isSupportedCity, true);
    assert.strictEqual(suratGeo.matchedCity?.name, 'Surat');

    // Nearby query strictly inside Surat with coordinates returns sorted Surat spaces only
    const nearbySurat = await locationRepo.searchApprovedSpacesStrict({
      cityId: suratGeo.matchedCity!.id,
      lat: 21.1418,
      lng: 72.7709,
      radiusKm: 25,
    });
    assert.ok(nearbySurat.spaces.length >= 1);
    assert.ok(nearbySurat.spaces.every((s) => s.property?.city === 'Surat'));
    assert.ok(typeof nearbySurat.spaces[0].distanceKm === 'number');
  });
});
