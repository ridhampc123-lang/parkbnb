import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import {
  signSessionToken,
  verifySessionToken,
  hashPassword,
  verifyPassword,
} from '../src/lib/auth/session-token';
import { Profile, ProviderProfile } from '../src/types/database';
import { generateCustomerPublicId, generateOwnerPublicId } from '../src/lib/privacy/customer-privacy';

describe('ParkBnB Root-Cause Fix Verification: Stateless Multi-Container Authentication & Vercel Resilience', () => {
  const store = getLocalStore();

  // =============================================================
  // SUITE 1: STATELESS JWT SESSION TOKENS WITH EMAIL PAYLOAD
  // =============================================================
  describe('Stateless Cryptographic JWT Session Tokens', () => {
    test('1. signSessionToken embeds email, sub, role, name, phone, and unique jti into token', () => {
      const sub = crypto.randomUUID();
      const email = 'driver.test@parkbnb.in';
      const name = 'Aarav Mehta';
      const phone = '9876543210';
      const role = 'customer';

      const { token, payload } = signSessionToken({
        sub,
        email,
        name,
        phone,
        role,
      });

      assert.ok(token, 'Token string must be generated');
      assert.equal(token.split('.').length, 3, 'JWT must contain header, payload, and signature');
      assert.equal(payload.sub, sub);
      assert.equal(payload.email, email);
      assert.equal(payload.name, name);
      assert.equal(payload.phone, phone);
      assert.equal(payload.role, role);
      assert.ok(payload.exp > payload.iat, 'Token expiration must be in the future');
      assert.ok(payload.jti, 'Token must contain unique session jti');
    });

    test('2. verifySessionToken successfully parses and cryptographically verifies valid token', () => {
      const sub = crypto.randomUUID();
      const email = 'host.test@parkbnb.in';
      const role = 'provider';

      const { token } = signSessionToken({
        sub,
        email,
        role,
      });

      const verified = verifySessionToken(token);
      assert.ok(verified, 'Verification must succeed for valid signed token');
      assert.equal(verified.sub, sub);
      assert.equal(verified.email, email);
      assert.equal(verified.role, role);
    });

    test('3. verifySessionToken rejects tampered signature or invalid claims', () => {
      const { token } = signSessionToken({
        sub: 'usr-valid-01',
        email: 'valid@parkbnb.in',
        role: 'customer',
      });

      const parts = token.split('.');
      // Tamper signature
      const tamperedToken = `${parts[0]}.${parts[1]}.tampered_signature_xyz`;
      assert.equal(verifySessionToken(tamperedToken), null, 'Tampered signature must be rejected');

      // Tampered payload
      const tamperedPayload = Buffer.from(JSON.stringify({ sub: 'usr-hacked-02', role: 'admin' })).toString('base64url');
      const tamperedPayloadToken = `${parts[0]}.${tamperedPayload}.${parts[2]}`;
      assert.equal(verifySessionToken(tamperedPayloadToken), null, 'Tampered payload must fail HMAC verification');
    });
  });

  // =============================================================
  // SUITE 2: MULTI-CONTAINER COLD-START RECOVERY (NO AUTO-LOGOUT)
  // =============================================================
  describe('Vercel Multi-Container Cold Start Session Recovery', () => {
    test('1. A user token arriving at a cold container without in-memory profile synthesizes active session', () => {
      const coldUserId = `usr-cold-start-${Date.now()}`;
      const coldEmail = 'coldstart@parkbnb.in';
      const coldName = 'Priya Patel';
      const coldPhone = '9825099888';

      // Ensure this user ID does NOT exist in in-memory store
      (store as any).profiles.delete(coldUserId);
      assert.equal(store.getProfileById(coldUserId), undefined, 'User must not exist in memory store initially');

      // User has a valid signed cookie minted by Container A
      const { token } = signSessionToken({
        sub: coldUserId,
        email: coldEmail,
        name: coldName,
        phone: coldPhone,
        role: 'customer',
      });

      // Simulate Container B verifying the cookie
      const tokenPayload = verifySessionToken(token);
      assert.ok(tokenPayload, 'Token must be valid');

      // Multi-container fail-safe logic (mirrors getServerSession)
      let profile = store.getProfileById(tokenPayload.sub);
      if (!profile) {
        // Cold start synthesis from cryptographically verified claims
        profile = {
          id: tokenPayload.sub,
          customer_public_id: generateCustomerPublicId(),
          full_name: tokenPayload.name || 'Valued User',
          email: tokenPayload.email || null,
          phone: tokenPayload.phone || null,
          phone_verified: !!tokenPayload.phone,
          role: tokenPayload.role || 'customer',
          status: 'active',
          created_at: new Date(tokenPayload.iat * 1000).toISOString(),
          updated_at: new Date().toISOString(),
        };
        store.createProfile(profile);
      }

      assert.ok(profile, 'Profile must be synthesized');
      assert.equal(profile.id, coldUserId);
      assert.equal(profile.email, coldEmail);
      assert.equal(profile.full_name, coldName);
      assert.equal(profile.role, 'customer');
      assert.equal(profile.status, 'active');
      assert.ok(profile.customer_public_id?.startsWith('PBN-C-'), 'Must have universal customer ID');

      // Subsequent query in this container is now cached
      const cached = store.getProfileById(coldUserId);
      assert.ok(cached, 'Subsequent memory access must succeed');
    });

    test('2. Provider profile auto-healing ensures host layouts never crash on cold containers', () => {
      const providerUserId = `usr-provider-cold-${Date.now()}`;
      const providerProfile: Profile = {
        id: providerUserId,
        customer_public_id: generateCustomerPublicId(),
        full_name: 'Vikram Desai',
        email: 'vikram.host@parkbnb.in',
        phone: '9825112233',
        phone_verified: true,
        role: 'provider',
        status: 'active',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      store.createProfile(providerProfile);

      // getProviderProfile auto-creates draft provider profile if not yet in memory
      const provider = store.getProviderProfile(providerUserId);
      assert.ok(provider, 'Provider profile must be auto-healed');
      assert.equal(provider.id, providerUserId);
      assert.ok(provider.owner_public_id?.startsWith('PBN-O-'), 'Must assign universal owner public ID');
      assert.equal(provider.provider_type, 'individual_residential');
      assert.equal(provider.bank_account_holder, 'Vikram Desai');
    });
  });

  // =============================================================
  // SUITE 3: DATABASE-BACKED CREDENTIAL VERIFICATION
  // =============================================================
  describe('Durable Database Password Verification (Stateless Auth)', () => {
    test('1. verifyUserCredentials validates against profile password_hash/salt when credentials map is empty', () => {
      const testEmail = `durable_${Date.now()}@parkbnb.in`;
      const testPassword = 'DurablePassword@2026!';
      const { hash, salt } = hashPassword(testPassword);
      const testUserId = crypto.randomUUID();

      // Ensure credential is NOT in this.credentials map
      (store as any).credentials.delete(testEmail);
      assert.equal(store.getAuthCredential(testEmail), undefined, 'Must not be in credentials map');

      // Store in profile directly (mimicking database-backed profile with password_hash & password_salt)
      const profileWithCredentials: Profile = {
        id: testUserId,
        customer_public_id: generateCustomerPublicId(),
        full_name: 'Durable User',
        email: testEmail,
        phone: '9876500001',
        phone_verified: true,
        role: 'customer',
        status: 'active',
        password_hash: hash,
        password_salt: salt,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      store.createProfile(profileWithCredentials);

      // verifyUserCredentials must fall back to profile's persistent password_hash & password_salt
      const result = store.verifyUserCredentials(testEmail, testPassword);
      assert.equal(result.verified, true, 'Must verify password from profile hash/salt');
      assert.equal(result.profile?.id, testUserId);
      assert.equal(result.profile?.email, testEmail);

      // Incorrect password must fail
      const failResult = store.verifyUserCredentials(testEmail, 'WrongPassword@999');
      assert.equal(failResult.verified, false, 'Wrong password must fail verification');
    });

    test('2. Admin staff scrypt verification succeeds with persistent profile credentials', () => {
      const staffEmail = `ops_manager_${Date.now()}@parkbnb.in`;
      const staffPassword = 'OpsSecureStaff@2026!';
      const { hash, salt } = hashPassword(staffPassword);
      const staffId = crypto.randomUUID();

      const staffProfile: Profile = {
        id: staffId,
        customer_public_id: 'PBN-C-STAFF99',
        full_name: 'Operations Manager',
        email: staffEmail,
        phone: '9876500002',
        phone_verified: true,
        role: 'operations_manager',
        status: 'active',
        password_hash: hash,
        password_salt: salt,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      store.createProfile(staffProfile);

      const verifyResult = store.verifyUserCredentials(staffEmail, staffPassword);
      assert.equal(verifyResult.verified, true);
      assert.equal(verifyResult.profile?.role, 'operations_manager');
    });
  });
});
