import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  getConfiguredEmailProvider,
  sendBookingReceiptAndPassEmail,
} from '../src/lib/email/booking-email';
import type { Booking, ParkingSpace } from '../src/types/database';

function makeSampleBooking(): Booking {
  return {
    id: '00000000-0000-4000-a000-000000000901',
    booking_reference: 'PBNB-TEST-901',
    booking_customer_reference: 'GATE-901',
    space_id: '00000000-0000-4000-a000-000000000902',
    customer_id: '00000000-0000-4000-a000-000000000903',
    provider_id: '00000000-0000-4000-a000-000000000904',
    vehicle_id: '00000000-0000-4000-a000-000000000905',
    start_time: '2026-12-12T04:30:00.000Z',
    end_time: '2026-12-12T08:30:00.000Z',
    total_hours: 4,
    base_amount: 200,
    platform_fee: 30,
    tax_amount: 5.4,
    total_amount: 235.4,
    provider_payout_amount: 170,
    status: 'confirmed',
    checkout_status: 'CONFIRMED',
    booking_type: 'scheduled',
    overstay_minutes: 0,
    created_at: '2026-12-11T10:00:00.000Z',
    updated_at: '2026-12-11T10:00:00.000Z',
    vehicle: {
      id: '00000000-0000-4000-a000-000000000905',
      customer_id: '00000000-0000-4000-a000-000000000903',
      registration_number: 'GJ01AB<1234>',
      vehicle_type: 'car_sedan',
      is_default: true,
      created_at: '2026-12-11T10:00:00.000Z',
    },
  };
}

function makeSampleSpace(): ParkingSpace {
  return {
    id: '00000000-0000-4000-a000-000000000902',
    property_id: '00000000-0000-4000-a000-000000000906',
    provider_id: '00000000-0000-4000-a000-000000000904',
    title: 'CG Road <Prime> Lot',
    identifier: 'A-12',
    parking_type: 'covered',
    supported_vehicles: ['car_sedan'],
    hourly_rate: 50,
    min_duration_hours: 1,
    max_duration_hours: 24,
    security_features: ['CCTV'],
    has_ev_charging: false,
    total_capacity: 1,
    is_active: true,
    status: 'approved',
    availability_status: 'open',
    availability_schedule_mode: 'every_day',
    availability_timezone: 'Asia/Kolkata',
    created_at: '2026-12-11T10:00:00.000Z',
    updated_at: '2026-12-11T10:00:00.000Z',
    property: {
      id: '00000000-0000-4000-a000-000000000906',
      provider_id: '00000000-0000-4000-a000-000000000904',
      title: 'CG Road Complex',
      property_type: 'commercial_building',
      address_line1: '12 Navrangpura Road',
      area: 'Navrangpura',
      city: 'Ahmedabad',
      state: 'Gujarat',
      postal_code: '380009',
      latitude: 23.03,
      longitude: 72.56,
      created_at: '2026-12-11T10:00:00.000Z',
      updated_at: '2026-12-11T10:00:00.000Z',
    },
  };
}

describe('Free Email Receipt/Pass & Optional Mobile OTP', () => {
  it('skips cleanly when no email provider API key is set', async () => {
    const prevBrevo = process.env.BREVO_API_KEY;
    const prevResend = process.env.RESEND_API_KEY;
    const prevWebhook = process.env.EMAIL_WEBHOOK_URL;
    delete process.env.BREVO_API_KEY;
    delete process.env.RESEND_API_KEY;
    delete process.env.EMAIL_WEBHOOK_URL;

    try {
      assert.equal(getConfiguredEmailProvider(), 'none');
      const res = await sendBookingReceiptAndPassEmail({
        booking: makeSampleBooking(),
        customer: { full_name: 'Riya Patel', email: 'riya@example.com', phone: null },
        space: makeSampleSpace(),
        paymentId: 'pay_test_123',
      });
      assert.equal(res.sent, false);
      assert.equal(res.provider, 'none');
      assert.ok(res.skippedReason);
    } finally {
      if (prevBrevo !== undefined) process.env.BREVO_API_KEY = prevBrevo;
      if (prevResend !== undefined) process.env.RESEND_API_KEY = prevResend;
      if (prevWebhook !== undefined) process.env.EMAIL_WEBHOOK_URL = prevWebhook;
    }
  });

  it('dispatches escaped Gate Pass & Tax Receipt via Brevo or Resend REST API', async () => {
    const prevBrevo = process.env.BREVO_API_KEY;
    const prevFrom = process.env.EMAIL_FROM;
    const originalFetch = globalThis.fetch;

    process.env.BREVO_API_KEY = 'test-brevo-key';
    process.env.EMAIL_FROM = 'bookings@parkbnb.test';

    let capturedBody = '';
    let capturedUrl = '';
    globalThis.fetch = (async (url: any, init: any) => {
      capturedUrl = String(url);
      capturedBody = String(init?.body || '');
      return new Response(JSON.stringify({ messageId: 'msg_001' }), { status: 201 });
    }) as typeof fetch;

    try {
      assert.equal(getConfiguredEmailProvider(), 'brevo');
      const res = await sendBookingReceiptAndPassEmail({
        booking: makeSampleBooking(),
        customer: { full_name: 'Riya Patel', email: 'riya@example.com', phone: null },
        space: makeSampleSpace(),
        paymentId: 'pay_test_123',
      });

      const payload = JSON.parse(capturedBody);
      assert.equal(res.sent, true);
      assert.equal(res.provider, 'brevo');
      assert.equal(capturedUrl, 'https://api.brevo.com/v3/smtp/email');
      assert.ok(payload.htmlContent.includes('PBNB-TEST-901'));
      assert.ok(payload.htmlContent.includes('GATE-901'));
      assert.ok(!payload.htmlContent.includes('<Prime>'), 'must HTML-escape listing title in HTML body');
      assert.ok(!payload.htmlContent.includes('<1234>'), 'must HTML-escape vehicle plate in HTML body');
      assert.ok(payload.htmlContent.includes('&lt;Prime&gt;'));
    } finally {
      globalThis.fetch = originalFetch;
      if (prevBrevo === undefined) delete process.env.BREVO_API_KEY;
      else process.env.BREVO_API_KEY = prevBrevo;
      if (prevFrom === undefined) delete process.env.EMAIL_FROM;
      else process.env.EMAIL_FROM = prevFrom;
    }
  });

  it('defaults login, space booking checkout, and quick-book to email-first while keeping OTP optional', () => {
    const root = path.resolve(process.cwd());
    const login = fs.readFileSync(path.join(root, 'src/app/(auth)/login/page.tsx'), 'utf8');
    const register = fs.readFileSync(path.join(root, 'src/app/(auth)/register/page.tsx'), 'utf8');
    const spaceDetail = fs.readFileSync(
      path.join(root, 'src/app/(marketplace)/parking/[slug]/space-detail-client.tsx'),
      'utf8'
    );
    const quickBook = fs.readFileSync(
      path.join(root, 'src/app/(marketplace)/quick-book/quick-book-client.tsx'),
      'utf8'
    );

    assert.match(login, /useState<'otp' \| 'password' \| 'set_password'>\('password'\)/);
    assert.match(register, /Indian Mobile Number.*Optional/);
    assert.match(spaceDetail, /setCheckoutStep\('auth_email'\)/);
    assert.match(quickBook, /useState<'email' \| 'otp'>\('email'\)/);
  });
});
