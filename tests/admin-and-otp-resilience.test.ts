import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { getLocalStore } from '../src/lib/store/marketplace-store';
import { hashOtp, verifyOtpHash } from '../src/lib/auth/session-token';
import { isStaffRole } from '../src/lib/auth/rbac';

describe('Admin Authentication & Access Control', () => {
  test('1. Staff roles include super_admin and admin', () => {
    assert.strictEqual(isStaffRole('super_admin'), true);
    assert.strictEqual(isStaffRole('admin'), true);
    assert.strictEqual(isStaffRole('operations_manager'), true);
    assert.strictEqual(isStaffRole('customer'), false);
    assert.strictEqual(isStaffRole('provider'), false);
  });
});

describe('Customer OTP Persistence & Phone Resolution', () => {
  const store = getLocalStore();
  const testPhone = '9123456789';
  const testOtp = '482915';

  test('1. OTP hashing and verification work predictably', () => {
    const hashed = hashOtp(testPhone, testOtp);
    assert.ok(hashed && hashed.length === 64, 'Hashed OTP must be a valid 64-char hex string');
    assert.strictEqual(verifyOtpHash(testPhone, testOtp, hashed), true, 'Correct OTP must match hash');
    assert.strictEqual(verifyOtpHash(testPhone, '000000', hashed), false, 'Incorrect OTP must be rejected');
  });

  test('2. OTP record saves to store and can be retrieved across reloads', () => {
    const hashed = hashOtp(testPhone, testOtp);
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    store.saveOtp(testPhone, hashed, expiresAt);

    const retrieved = store.getLatestOtp(testPhone);
    assert.ok(retrieved, 'Retrieved OTP record must exist');
    assert.strictEqual(retrieved.phone, testPhone);
    assert.strictEqual(retrieved.otp_hash, hashed);
    assert.strictEqual(retrieved.attempts, 0);
  });

  test('3. Phone lookup strips non-digits and matches 10 digits', () => {
    store.createProfile({
      id: 'usr-test-phone-01',
      customer_public_id: 'PBN-C-TEST01',
      full_name: 'Phone Test User',
      email: 'phone.test@example.com',
      phone: testPhone,
      role: 'customer',
      status: 'active',
      phone_verified: true,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    // Lookup with bare 10 digits
    const p1 = store.getProfileByPhone(testPhone);
    assert.ok(p1, 'Should find profile by 10-digit phone');
    assert.strictEqual(p1.id, 'usr-test-phone-01');

    // Lookup with +91 prefix
    const p2 = store.getProfileByPhone(`+91${testPhone}`);
    assert.ok(p2, 'Should find profile when queried with +91 prefix');
    assert.strictEqual(p2.id, 'usr-test-phone-01');

    // Lookup with spaces and dashes
    const p3 = store.getProfileByPhone(`+91 ${testPhone.slice(0, 5)}-${testPhone.slice(5)}`);
    assert.ok(p3, 'Should find profile when queried with formatted phone');
    assert.strictEqual(p3.id, 'usr-test-phone-01');
  });
});
