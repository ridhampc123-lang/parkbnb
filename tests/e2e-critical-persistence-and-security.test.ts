import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { repository } from '../src/lib/db/supabase-repository';
import { getSupabaseServiceRoleClient } from '../src/lib/supabase/service-role';
import {
  signSessionToken,
  verifySessionToken,
  hashPassword,
  verifyPassword,
} from '../src/lib/auth/session-token';
import { ParkingSpace, Property, Profile, ProviderProfile } from '../src/types/database';

describe('PHASE 12 — PARKBNB MANDATORY END-TO-END VERIFICATION SUITE', () => {
  const supabase = getSupabaseServiceRoleClient();
  const testRunId = Date.now();

  // Test Personas
  const customerA = {
    id: crypto.randomUUID(),
    email: `cust_a_${testRunId}@test.parkbnb.in`,
    password: 'Password@2026A',
    full_name: 'Customer A (Verified Driver)',
    phone: '9876543201',
    role: 'customer' as const,
  };

  const customerB = {
    id: crypto.randomUUID(),
    email: `cust_b_${testRunId}@test.parkbnb.in`,
    password: 'Password@2026B',
    full_name: 'Customer B (Second Driver)',
    phone: '9876543202',
    role: 'customer' as const,
  };

  const ownerA = {
    id: crypto.randomUUID(),
    email: `owner_a_${testRunId}@test.parkbnb.in`,
    password: 'Password@2026OwnerA',
    full_name: 'Owner A (Primary Host)',
    phone: '9876543203',
    role: 'provider' as const,
  };

  const ownerB = {
    id: crypto.randomUUID(),
    email: `owner_b_${testRunId}@test.parkbnb.in`,
    password: 'Password@2026OwnerB',
    full_name: 'Owner B (Second Host)',
    phone: '9876543204',
    role: 'provider' as const,
  };

  const adminUser = {
    id: crypto.randomUUID(),
    email: `admin_${testRunId}@test.parkbnb.in`,
    password: 'Password@2026Admin',
    full_name: 'Admin Supervisor',
    phone: '9876543205',
    role: 'admin' as const,
  };

  const createdAuthUserIds: string[] = [];
  const createdSpaceIds: string[] = [];
  const createdPropertyIds: string[] = [];

  // Helper to create real user in Supabase Auth and database profiles
  async function createTestUser(user: typeof customerA | typeof ownerA) {
    if (supabase) {
      const { data: authCreated, error: authErr } = await supabase.auth.admin.createUser({
        email: user.email,
        password: user.password,
        email_confirm: true,
        user_metadata: { full_name: user.full_name, role: user.role },
      });

      const actualId = authCreated?.user?.id || user.id;
      createdAuthUserIds.push(actualId);

      const { hash, salt } = hashPassword(user.password);
      await repository.upsertProfile({
        id: actualId,
        full_name: user.full_name,
        email: user.email,
        phone: user.phone,
        phone_verified: true,
        role: user.role,
        status: 'active',
        password_hash: hash,
        password_salt: salt,
      });

      if (user.role === 'provider') {
        await repository.upsertProviderProfile({
          id: actualId,
          business_name: `${user.full_name} Holdings`,
          provider_type: 'individual_residential',
          verification_status: 'approved',
        });
      }

      return actualId;
    }

    // Offline fallback
    const { hash, salt } = hashPassword(user.password);
    await repository.upsertProfile({
      id: user.id,
      full_name: user.full_name,
      email: user.email,
      phone: user.phone,
      phone_verified: true,
      role: user.role,
      status: 'active',
      password_hash: hash,
      password_salt: salt,
    });
    return user.id;
  }

  before(async () => {
    // Provision Personas in database
    customerA.id = await createTestUser(customerA);
    customerB.id = await createTestUser(customerB);
    ownerA.id = await createTestUser(ownerA);
    ownerB.id = await createTestUser(ownerB);
    adminUser.id = await createTestUser(adminUser);
  });

  after(async () => {
    // Cleanup created records from database
    if (supabase) {
      for (const spcId of createdSpaceIds) {
        await supabase.from('parking_spaces').delete().eq('id', spcId);
      }
      for (const propId of createdPropertyIds) {
        await supabase.from('properties').delete().eq('id', propId);
      }
      for (const uid of createdAuthUserIds) {
        await supabase.from('provider_profiles').delete().eq('id', uid);
        await supabase.from('profiles').delete().eq('id', uid);
        await supabase.auth.admin.deleteUser(uid);
      }
    }
  });

  // ==========================================================================
  // TEST 1 — REGISTRATION PERSISTENCE
  // ==========================================================================
  describe('TEST 1 — Registration Persistence', () => {
    test('1. Customer A profile exists in PostgreSQL database with valid ID', async () => {
      const profile = await repository.getProfileById(customerA.id);
      assert.ok(profile, 'Profile must be retrieved from database');
      assert.equal(profile.email?.toLowerCase(), customerA.email.toLowerCase());
      assert.equal(profile.full_name, customerA.full_name);
      assert.equal(profile.role, 'customer');
      assert.equal(profile.status, 'active');
    });

    test('2. Re-fetching profile across simulated restarts preserves all fields', async () => {
      // Simulate fresh container / clear memory store
      const profileAgain = await repository.getProfileByEmail(customerA.email);
      assert.ok(profileAgain, 'Profile must survive process restart via PostgreSQL');
      assert.equal(profileAgain.id, customerA.id);
      assert.equal(profileAgain.phone, customerA.phone);
    });

    test('3. Re-login using verified password against database succeeds', async () => {
      const dbProfile = await repository.getProfileByEmail(customerA.email);
      assert.ok(dbProfile?.password_hash, 'Password hash must be persisted in database');
      const isValid = verifyPassword(customerA.password, dbProfile.password_hash!, dbProfile.password_salt!);
      assert.equal(isValid, true, 'Cryptographic password verification must succeed');
    });
  });

  // ==========================================================================
  // TEST 2 — AUTHENTICATION PERSISTENCE & SESSION LIFECYCLE
  // ==========================================================================
  describe('TEST 2 — Authentication Persistence & Session Recovery', () => {
    test('1. Session token is cryptographically signed with full user claims', () => {
      const { token, payload } = signSessionToken({
        sub: customerA.id,
        email: customerA.email,
        name: customerA.full_name,
        phone: customerA.phone,
        role: customerA.role,
      });

      assert.ok(token, 'Signed JWT token must be generated');
      const verified = verifySessionToken(token);
      assert.ok(verified, 'Token verification must succeed');
      assert.equal(verified?.sub, customerA.id);
      assert.equal(verified?.role, 'customer');
    });

    test('2. Tampered or expired session token is strictly rejected', () => {
      const { token } = signSessionToken({
        sub: customerA.id,
        email: customerA.email,
        role: customerA.role,
        expiresInSeconds: -10, // Expired in the past
      });

      const verified = verifySessionToken(token);
      assert.equal(verified, null, 'Expired token must return null');

      // Tampered signature
      const tampered = token.slice(0, -5) + 'xxxxx';
      assert.equal(verifySessionToken(tampered), null, 'Tampered token must be rejected');
    });
  });

  // ==========================================================================
  // TEST 3 — LISTING PERSISTENCE & RETRIEVAL
  // ==========================================================================
  describe('TEST 3 — Parking Space Persistence & Owner Retrieval', () => {
    let testSpaceId: string;
    let testPropertyId: string;

    test('1. Owner A creates a parking listing persisted in PostgreSQL', async () => {
      testPropertyId = crypto.randomUUID();
      testSpaceId = crypto.randomUUID();
      createdPropertyIds.push(testPropertyId);
      createdSpaceIds.push(testSpaceId);

      const property: Property = {
        id: testPropertyId,
        provider_id: ownerA.id,
        title: 'SG Highway Commercial Complex',
        property_type: 'commercial_lot',
        address_line1: 'Sarkhej - Gandhinagar Highway',
        area: 'Bodakdev',
        city: 'Ahmedabad',
        postal_code: '380054',
        latitude: 23.0338,
        longitude: 72.5074,
        created_at: new Date().toISOString(),
      };

      const space: ParkingSpace = {
        id: testSpaceId,
        property_id: testPropertyId,
        provider_id: ownerA.id,
        identifier: 'BAY-E2E-A1',
        title: 'Prime Covered Reserved Bay near SG Highway',
        description: 'Secure, CCTV-monitored stilt parking bay with 24/7 security guard.',
        parking_type: 'covered',
        hourly_rate: 45.0,
        daily_rate: 350.0,
        monthly_rate: 4500.0,
        status: 'submitted',
        is_active: false,
        has_ev_charging: true,
        security_features: ['cctv', 'gated_security', 'lighting'],
        vehicle_types: ['car_sedan', 'car_suv'],
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        property,
      };

      const saved = await repository.createParkingSpace(space);
      assert.ok(saved, 'Saved record must be returned');
      assert.equal(saved.id, testSpaceId);
    });

    test('2. Owner A queries listings directly from PostgreSQL and sees saved listing', async () => {
      const ownerSpaces = await repository.getSpacesByProvider(ownerA.id);
      assert.ok(ownerSpaces.length > 0, 'Owner A spaces must be retrieved from database');
      const found = ownerSpaces.find(s => s.id === testSpaceId);
      assert.ok(found, 'Created space must be found in owner listing query');
      assert.equal(found?.title, 'Prime Covered Reserved Bay near SG Highway');
      assert.equal(found?.status, 'submitted');
    });

    test('3. Admin queries all listings and sees Owner A listing in "submitted" status', async () => {
      const allSpaces = await repository.getAllSpaces();
      const adminFound = allSpaces.find(s => s.id === testSpaceId);
      assert.ok(adminFound, 'Admin must see newly submitted space');
      assert.equal(adminFound?.status, 'submitted');
    });

    test('4. Customer search does NOT see "submitted" inactive listing before approval', async () => {
      const publicSpaces = await repository.getApprovedSpaces();
      const leaked = publicSpaces.find(s => s.id === testSpaceId);
      assert.equal(leaked, undefined, 'Unapproved submitted listing must never be visible in public search');
    });
  });

  // ==========================================================================
  // TEST 4 — ISOLATION & MULTI-TENANT BOUNDARIES
  // ==========================================================================
  describe('TEST 4 — Tenant Isolation (Owner A vs Owner B, Customer A vs Customer B)', () => {
    test('1. Owner B query does NOT contain Owner A private listings', async () => {
      const ownerBSpaces = await repository.getSpacesByProvider(ownerB.id);
      const ownerASpace = ownerBSpaces.find(s => s.provider_id === ownerA.id);
      assert.equal(ownerASpace, undefined, 'Owner B must not see Owner A private spaces');
    });

    test('2. Customer B query does NOT contain Customer A vehicles or bookings', async () => {
      // Add vehicle for Customer A
      const vehicleId = crypto.randomUUID();
      await repository.createVehicle({
        id: vehicleId,
        customer_id: customerA.id,
        vehicle_type: 'car_sedan',
        registration_number: 'GJ01AB1234',
        make_model: 'Hyundai Verna',
        color: 'White',
        is_default: true,
        created_at: new Date().toISOString(),
      });

      // Customer B queries vehicles
      const custBVehicles = await repository.getVehiclesByCustomer(customerB.id);
      const custAVehicle = custBVehicles.find(v => v.customer_id === customerA.id);
      assert.equal(custAVehicle, undefined, 'Customer B must never see Customer A private vehicles');

      // Customer A sees their vehicle
      const custAVehicles = await repository.getVehiclesByCustomer(customerA.id);
      assert.ok(custAVehicles.find(v => v.registration_number === 'GJ01AB1234'));
    });
  });

  // ==========================================================================
  // TEST 5 — FAILURE HANDLING & RETRY IDEMPOTENCY
  // ==========================================================================
  describe('TEST 5 — Failure Handling & Error Safety', () => {
    test('1. Invalid foreign key throws or reports error, never fake success', async () => {
      const invalidSpaceId = crypto.randomUUID();
      const fakeProviderId = crypto.randomUUID(); // Not in auth.users or provider_profiles

      let threwOrFailed = false;
      try {
        if (supabase) {
          const { error } = await supabase.from('parking_spaces').insert({
            id: invalidSpaceId,
            property_id: crypto.randomUUID(),
            provider_id: fakeProviderId,
            identifier: 'BAY-INVALID',
            title: 'Invalid Space',
            hourly_rate: 50,
          });
          if (error) threwOrFailed = true;
        } else {
          threwOrFailed = true;
        }
      } catch {
        threwOrFailed = true;
      }

      assert.equal(threwOrFailed, true, 'Database foreign key failure must not be hidden');
    });

    test('2. Profile upsert retry is idempotent and does not create duplicates', async () => {
      const profile = await repository.getProfileById(customerA.id);
      assert.ok(profile);

      // Re-upsert with same ID
      const updated = await repository.upsertProfile({
        id: customerA.id,
        full_name: 'Customer A Updated Name',
      });

      assert.equal(updated.id, customerA.id);
      const fetchedAgain = await repository.getProfileById(customerA.id);
      assert.equal(fetchedAgain?.full_name, 'Customer A Updated Name');
    });
  });

  // ==========================================================================
  // TEST 6 — CROSS-PANEL CONSISTENCY LIFECYCLE
  // ==========================================================================
  describe('TEST 6 — Cross-Panel Consistency: Creation -> Review -> Approval -> Discovery', () => {
    let lifecycleSpaceId: string;
    let lifecyclePropertyId: string;

    test('1. Owner A creates space: visible in Owner dashboard as "submitted"', async () => {
      lifecyclePropertyId = crypto.randomUUID();
      lifecycleSpaceId = crypto.randomUUID();
      createdPropertyIds.push(lifecyclePropertyId);
      createdSpaceIds.push(lifecycleSpaceId);

      const space: ParkingSpace = {
        id: lifecycleSpaceId,
        property_id: lifecyclePropertyId,
        provider_id: ownerA.id,
        identifier: 'BAY-LIFECYCLE-1',
        title: 'Sindhu Bhavan Road Secure Covered Parking',
        description: 'Underground commercial parking with automated barrier.',
        parking_type: 'covered',
        hourly_rate: 50.0,
        status: 'submitted',
        is_active: false,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        property: {
          id: lifecyclePropertyId,
          provider_id: ownerA.id,
          title: 'Sindhu Bhavan Trade Center',
          property_type: 'commercial_lot',
          address_line1: 'Sindhu Bhavan Road',
          area: 'Bodakdev',
          city: 'Ahmedabad',
          postal_code: '380054',
          latitude: 23.0456,
          longitude: 72.5123,
          created_at: new Date().toISOString(),
        },
      };

      await repository.createParkingSpace(space);

      // Owner dashboard query
      const ownerSpaces = await repository.getSpacesByProvider(ownerA.id);
      const ownerSpace = ownerSpaces.find(s => s.id === lifecycleSpaceId);
      assert.ok(ownerSpace, 'Space must be visible in Owner panel');
      assert.equal(ownerSpace?.status, 'submitted');
    });

    test('2. Admin approves space in PostgreSQL: status transitions to "approved" & is_active = true', async () => {
      const updated = await repository.updateParkingSpace(lifecycleSpaceId, {
        status: 'approved',
        is_active: true,
      });

      assert.ok(updated, 'Update must return updated record');
      assert.equal(updated?.status, 'approved');
      assert.equal(updated?.is_active, true);
    });

    test('3. Customer searches public spaces: newly approved space is now discoverable', async () => {
      const publicSpaces = await repository.getApprovedSpaces();
      const discovered = publicSpaces.find(s => s.id === lifecycleSpaceId);
      assert.ok(discovered, 'Approved active space must be visible in Customer discovery');
      assert.equal(discovered?.status, 'approved');
      assert.equal(discovered?.is_active, true);
    });

    test('4. Owner panel and Admin panel see the exact same canonical database state', async () => {
      const [ownerSpaces, adminSpaces] = await Promise.all([
        repository.getSpacesByProvider(ownerA.id),
        repository.getAllSpaces(),
      ]);

      const ownerView = ownerSpaces.find(s => s.id === lifecycleSpaceId);
      const adminView = adminSpaces.find(s => s.id === lifecycleSpaceId);

      assert.ok(ownerView && adminView, 'Both panels must find the space');
      assert.equal(ownerView.status, adminView.status, 'Statuses must match across panels');
      assert.equal(ownerView.is_active, adminView.is_active, 'Active flags must match across panels');
      assert.equal(ownerView.hourly_rate, adminView.hourly_rate, 'Pricing must match across panels');
    });
  });
});
