import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCompact,
  normalizeTokens,
  matchesToken,
  matchesSpaceSearch,
} from '../src/lib/search/search-normalizer';
import { ParkingSpace } from '../src/types/database';

describe('Search Normalizer & Fuzzy Acronym Matcher', () => {
  test('1. normalizes compact strings by removing whitespace, punctuation and case', () => {
    assert.strictEqual(normalizeCompact('I I M'), 'iim');
    assert.strictEqual(normalizeCompact('I.I.M.'), 'iim');
    assert.strictEqual(normalizeCompact('I-I-M'), 'iim');
    assert.strictEqual(normalizeCompact('S.G. Highway'), 'sghighway');
    assert.strictEqual(normalizeCompact('Times Square Commercial Precinct LLP'), 'timessquarecommercialprecinctllp');
    assert.strictEqual(normalizeCompact('Sector-62, Noida'), 'sector62noida');
    assert.strictEqual(normalizeCompact('B.K.C.'), 'bkc');
  });

  test('2. normalizes tokens into clean lowercase words', () => {
    assert.deepStrictEqual(normalizeTokens('I I M Ahmedabad'), ['i', 'i', 'm', 'ahmedabad']);
    assert.deepStrictEqual(normalizeTokens('Covered Slot near S.G. Highway!'), ['covered', 'slot', 'near', 's', 'g', 'highway']);
  });

  test('3. matches tokens with acronyms and compact forms', () => {
    assert.strictEqual(matchesToken('I I M', 'iim'), true);
    assert.strictEqual(matchesToken('I.I.M. Campus', 'iim'), true);
    assert.strictEqual(matchesToken('IIM Ahmedabad', 'i i m'), true);
    assert.strictEqual(matchesToken('S.G. Highway', 'sg highway'), true);
    assert.strictEqual(matchesToken('Bandra Kurla Complex', 'bkc'), true);
    assert.strictEqual(matchesToken('BKC Financial Center', 'b k c'), true);
  });

  const mockSpace: ParkingSpace = {
    id: 'space-test-1',
    property_id: 'prop-test-1',
    provider_id: 'owner-test-1',
    space_public_id: 'PBN-S-TEST01',
    identifier: 'SLOT-IIM-01',
    title: 'Covered Parking Slot near I I M',
    description: 'Safe gated parking space opposite IIM New Campus with 24/7 security guard.',
    parking_type: 'covered',
    vehicle_types: ['sedan', 'suv'],
    hourly_rate: 60,
    daily_rate: 450,
    monthly_rate: 6000,
    min_duration_hours: 1,
    max_duration_hours: 24,
    status: 'approved',
    is_active: true,
    has_ev_charging: true,
    security_features: ['CCTV Surveillance', '24/7 Guard', 'Gated Community'],
    property: {
      id: 'prop-test-1',
      provider_id: 'owner-test-1',
      property_type: 'residential',
      title: 'Shivalik Heights Parking Allotment',
      address_line1: 'Block B, Vastrapur Lake Road',
      address_line2: 'Near Vastrapur Lake',
      area: 'Vastrapur',
      city: 'Ahmedabad',
      postal_code: '380015',
      landmark: 'Opposite I.I.M. New Gate',
      latitude: 23.0304,
      longitude: 72.5298,
      created_at: new Date().toISOString(),
    },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  test('4. matches when owner writes "I I M" and user searches "iim"', () => {
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'iim'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'IIM'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'i.i.m.'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'i i m'), true);
  });

  test('5. matches multi-token cross-field queries (e.g. "iim ahmedabad")', () => {
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'iim ahmedabad'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'shivalik iim'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'vastrapur iim'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'covered iim 380015'), true);
  });

  test('6. matches landmarks, addresses and public IDs', () => {
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'Vastrapur Lake'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'New Gate'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'Shivalik'), true);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'PBN-S-TEST01'), true);
  });

  test('7. correctly rejects non-matching queries', () => {
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'Bangalore Koramangala'), false);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'Hinjewadi Pune'), false);
    assert.strictEqual(matchesSpaceSearch(mockSpace, 'DLF Cyber City'), false);
  });

  test('8. handles reverse acronym: space has "IIM" and user searches "I I M"', () => {
    const compactTitleSpace: ParkingSpace = {
      ...mockSpace,
      title: 'IIM Road Stilt Parking Space',
      property: {
        ...mockSpace.property!,
        landmark: 'Near IIM Campus',
      },
    };

    assert.strictEqual(matchesSpaceSearch(compactTitleSpace, 'I I M'), true);
    assert.strictEqual(matchesSpaceSearch(compactTitleSpace, 'i i m'), true);
    assert.strictEqual(matchesSpaceSearch(compactTitleSpace, 'i.i.m.'), true);
    assert.strictEqual(matchesSpaceSearch(compactTitleSpace, 'iim'), true);
  });

  test('9. matches highway variations like "S.G. Highway" vs "sg highway"', () => {
    const sgHighwaySpace: ParkingSpace = {
      ...mockSpace,
      title: 'Times Square Commercial Precinct LLP',
      property: {
        ...mockSpace.property!,
        area: 'S.G. Highway',
        landmark: 'Near Thaltej Cross Road',
      },
    };

    assert.strictEqual(matchesSpaceSearch(sgHighwaySpace, 'sg highway'), true);
    assert.strictEqual(matchesSpaceSearch(sgHighwaySpace, 'sghighway'), true);
    assert.strictEqual(matchesSpaceSearch(sgHighwaySpace, 'S G Highway'), true);
    assert.strictEqual(matchesSpaceSearch(sgHighwaySpace, 's.g. highway'), true);
    assert.strictEqual(matchesSpaceSearch(sgHighwaySpace, 'thaltej'), true);
  });
});
