import { Booking, ParkingSpace, Profile } from '@/types/database';
import { DEFAULT_PARKING_TIMEZONE } from '@/lib/availability/timezone';
import { generateGoogleMapsDirectionUrl } from '@/lib/location/pincode-directory';

function formatTimestampInTz(isoString: string, timeZone = DEFAULT_PARKING_TIMEZONE): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: timeZone || DEFAULT_PARKING_TIMEZONE,
      dateStyle: 'medium',
      timeStyle: 'short',
      hour12: true,
    }).format(new Date(isoString));
  } catch {
    return new Date(isoString).toISOString();
  }
}

export interface EmailSendResult {
  sent: boolean;
  provider: 'brevo' | 'resend' | 'webhook' | 'none';
  recipient?: string;
  messageId?: string;
  skippedReason?: string;
  error?: string;
}

function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getAppBaseUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
  return raw || 'http://localhost:3000';
}

export function getConfiguredEmailProvider(): 'brevo' | 'resend' | 'webhook' | 'none' {
  if ((process.env.BREVO_API_KEY || '').trim()) return 'brevo';
  if ((process.env.RESEND_API_KEY || '').trim()) return 'resend';
  if ((process.env.EMAIL_WEBHOOK_URL || '').trim()) return 'webhook';
  return 'none';
}

export type CustomEmailTransportFn = (payload: {
  fromEmail: string;
  fromName: string;
  recipientEmail: string;
  recipientName: string;
  subject: string;
  html: string;
  text: string;
  bookingReference: string;
}) => Promise<EmailSendResult>;

function resolveBookingEmailContext(params: {
  booking: Booking;
  customer?: Pick<Profile, 'full_name' | 'email' | 'phone'> | null;
  space?: ParkingSpace | null;
}) {
  const { booking, customer, space } = params;
  const recipientEmail = (customer?.email || booking.customer?.email || '').trim().toLowerCase();
  const baseUrl = getAppBaseUrl();
  const passUrl = `${baseUrl}/account/bookings/${booking.id}`;
  const resolvedSpace = space || booking.space;
  const timezone = resolvedSpace?.availability_timezone || DEFAULT_PARKING_TIMEZONE;
  const arrivalFormatted = formatTimestampInTz(booking.start_time, timezone);
  const departureFormatted = formatTimestampInTz(booking.end_time, timezone);
  const spaceTitle = resolvedSpace?.title || 'Verified Parking Space';
  const property = resolvedSpace?.property;
  const addressParts = [
    property?.address_line1,
    property?.area,
    property?.city,
    property?.postal_code,
  ].filter(Boolean);
  const addressLine = addressParts.join(', ') || 'See booking pass for gate location';

  const mapsUrl = generateGoogleMapsDirectionUrl({
    address: property?.address_line1,
    landmark: resolvedSpace?.landmark || property?.landmark,
    area: property?.area,
    city: property?.city,
    postal_code: property?.postal_code,
    latitude: property?.latitude,
    longitude: property?.longitude,
    customUrl: resolvedSpace?.google_maps_link || property?.google_maps_link,
  });

  const customerName = customer?.full_name || booking.customer?.full_name || 'ParkBnB Driver';
  const plateNumber =
    booking.vehicle?.registration_number || booking.vehicle_number || 'Registered Vehicle';
  const gateReference = booking.booking_customer_reference || booking.booking_reference;

  return {
    recipientEmail,
    baseUrl,
    passUrl,
    resolvedSpace,
    arrivalFormatted,
    departureFormatted,
    spaceTitle,
    addressLine,
    mapsUrl,
    customerName,
    plateNumber,
    gateReference,
  };
}

async function deliverEmail(params: {
  recipientEmail: string;
  recipientName: string;
  subject: string;
  html: string;
  text: string;
  bookingReference: string;
  transport?: CustomEmailTransportFn;
}): Promise<EmailSendResult> {
  const { recipientEmail, recipientName, subject, html, text, bookingReference, transport } = params;

  if (!recipientEmail || !recipientEmail.includes('@')) {
    return {
      sent: false,
      provider: 'none',
      skippedReason: 'Customer profile does not have a valid email address.',
    };
  }

  const fromEmail = (process.env.EMAIL_FROM || 'bookings@parkbnb.in').trim();
  const fromName = (process.env.EMAIL_FROM_NAME || 'ParkBnB').trim();

  if (transport) {
    return transport({
      fromEmail,
      fromName,
      recipientEmail,
      recipientName,
      subject,
      html,
      text,
      bookingReference,
    });
  }

  const provider = getConfiguredEmailProvider();
  if (provider === 'none') {
    return {
      sent: false,
      provider: 'none',
      recipient: recipientEmail,
      skippedReason: 'No email API key configured (set BREVO_API_KEY or RESEND_API_KEY).',
    };
  }

  try {
    if (provider === 'brevo') {
      const apiKey = (process.env.BREVO_API_KEY || '').trim();
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-key': apiKey,
        },
        body: JSON.stringify({
          sender: { name: fromName, email: fromEmail },
          to: [{ email: recipientEmail, name: recipientName }],
          subject,
          htmlContent: html,
          textContent: text,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          sent: false,
          provider: 'brevo',
          recipient: recipientEmail,
          error: body?.message || `Brevo returned HTTP ${res.status}`,
        };
      }
      return {
        sent: true,
        provider: 'brevo',
        recipient: recipientEmail,
        messageId: body?.messageId,
      };
    }

    if (provider === 'resend') {
      const apiKey = (process.env.RESEND_API_KEY || '').trim();
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          from: `${fromName} <${fromEmail}>`,
          to: [recipientEmail],
          subject,
          html,
          text,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          sent: false,
          provider: 'resend',
          recipient: recipientEmail,
          error: body?.message || `Resend returned HTTP ${res.status}`,
        };
      }
      return {
        sent: true,
        provider: 'resend',
        recipient: recipientEmail,
        messageId: body?.id,
      };
    }

    const webhookUrl = (process.env.EMAIL_WEBHOOK_URL || '').trim();
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: `${fromName} <${fromEmail}>`,
        to: recipientEmail,
        subject,
        html,
        text,
        bookingReference,
      }),
    });
    if (!res.ok) {
      return {
        sent: false,
        provider: 'webhook',
        recipient: recipientEmail,
        error: `Webhook returned HTTP ${res.status}`,
      };
    }
    return {
      sent: true,
      provider: 'webhook',
      recipient: recipientEmail,
    };
  } catch (err: unknown) {
    return {
      sent: false,
      provider,
      recipient: recipientEmail,
      error: err instanceof Error ? err.message : 'Unexpected email delivery failure.',
    };
  }
}

/**
 * Sends a Booking Tax Receipt & Digital Gate Pass email using free-tier-compatible
 * REST providers (Brevo: 300/day free, Resend: 3,000/month free, or custom webhook).
 * Non-throwing by design so payment confirmation never fails if email delivery is unconfigured.
 */
export async function sendBookingReceiptAndPassEmail(params: {
  booking: Booking;
  customer?: Pick<Profile, 'full_name' | 'email' | 'phone'> | null;
  space?: ParkingSpace | null;
  paymentId?: string | null;
}): Promise<EmailSendResult> {
  const { booking, customer, space, paymentId } = params;
  const ctx = resolveBookingEmailContext({ booking, customer, space });
  const {
    recipientEmail,
    baseUrl,
    passUrl,
    resolvedSpace,
    arrivalFormatted,
    departureFormatted,
    spaceTitle,
    addressLine,
    mapsUrl,
    customerName,
    plateNumber,
    gateReference,
  } = ctx;

  if (!recipientEmail || !recipientEmail.includes('@')) {
    return {
      sent: false,
      provider: 'none',
      skippedReason: 'Customer profile does not have a valid email address.',
    };
  }

  const totalPaid = Number(booking.total_amount || 0).toFixed(2);
  const baseAmount = Number(booking.base_amount || 0).toFixed(2);
  const platformFee = Number(booking.platform_fee || 0).toFixed(2);
  const taxAmount = Number(booking.tax_amount || 0).toFixed(2);
  const resolvedPaymentId = paymentId || booking.booking_reference;

  const subject = `ParkBnB Gate Pass & Receipt — ${booking.booking_reference}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:600px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background:#0f3d34;color:#ffffff;padding:24px;">
              <div style="font-size:12px;text-transform:uppercase;letter-spacing:1.2px;opacity:0.85;">ParkBnB Digital Gate Pass &amp; Receipt</div>
              <h1 style="margin:8px 0 4px;font-size:22px;line-height:1.3;">${escapeHtml(spaceTitle)}</h1>
              <div style="font-size:13px;opacity:0.9;">Booking Ref: <strong>${escapeHtml(booking.booking_reference)}</strong></div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              <p style="margin:0 0 16px;font-size:14px;">Hi ${escapeHtml(customerName)}, your parking reservation is confirmed. Show the Gate Access Pass below upon arrival.</p>

              <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;padding:16px;margin-bottom:20px;">
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#065f46;">Gate Access Pass Code</div>
                <div style="font-size:22px;font-weight:800;font-family:monospace;color:#0f3d34;margin:6px 0;">${escapeHtml(gateReference)}</div>
                <div style="font-size:12px;color:#047857;">Vehicle Plate: <strong>${escapeHtml(plateNumber)}</strong></div>
              </div>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="6" style="font-size:13px;border-collapse:collapse;margin-bottom:20px;">
                <tr>
                  <td style="color:#64748b;border-bottom:1px solid #f1f5f9;width:36%;">Arrival</td>
                  <td style="font-weight:600;border-bottom:1px solid #f1f5f9;">${escapeHtml(arrivalFormatted)}</td>
                </tr>
                <tr>
                  <td style="color:#64748b;border-bottom:1px solid #f1f5f9;">Departure</td>
                  <td style="font-weight:600;border-bottom:1px solid #f1f5f9;">${escapeHtml(departureFormatted)}</td>
                </tr>
                <tr>
                  <td style="color:#64748b;border-bottom:1px solid #f1f5f9;">Parking Address</td>
                  <td style="font-weight:600;border-bottom:1px solid #f1f5f9;">${escapeHtml(addressLine)}</td>
                </tr>
                ${resolvedSpace?.access_instructions ? `
                <tr>
                  <td style="color:#64748b;border-bottom:1px solid #f1f5f9;">Gate Instructions</td>
                  <td style="font-weight:600;border-bottom:1px solid #f1f5f9;">${escapeHtml(resolvedSpace.access_instructions)}</td>
                </tr>` : ''}
              </table>

              <div style="margin-bottom:24px;">
                <a href="${escapeHtml(passUrl)}" style="display:inline-block;background:#0f3d34;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:12px 18px;border-radius:8px;margin-right:8px;">Open Live Pass</a>
                <a href="${escapeHtml(mapsUrl)}" style="display:inline-block;background:#f1f5f9;color:#0f172a;text-decoration:none;font-weight:700;font-size:13px;padding:12px 18px;border-radius:8px;">Google Maps Directions</a>
              </div>

              <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:16px;">
                <div style="font-size:12px;font-weight:700;text-transform:uppercase;color:#334155;margin-bottom:10px;">Payment Receipt (INR)</div>
                <table role="presentation" width="100%" cellspacing="0" cellpadding="4" style="font-size:13px;">
                  <tr><td style="color:#64748b;">Parking Base Rate (${escapeHtml(booking.total_hours)} hrs)</td><td align="right">&#8377;${baseAmount}</td></tr>
                  <tr><td style="color:#64748b;">Platform Fee</td><td align="right">&#8377;${platformFee}</td></tr>
                  <tr><td style="color:#64748b;">GST on Service Fee</td><td align="right">&#8377;${taxAmount}</td></tr>
                  <tr><td style="font-weight:700;border-top:1px solid #cbd5e1;padding-top:8px;">Total Paid</td><td align="right" style="font-weight:700;color:#047857;border-top:1px solid #cbd5e1;padding-top:8px;">&#8377;${totalPaid}</td></tr>
                </table>
                <div style="margin-top:8px;font-size:11px;color:#64748b;font-family:monospace;">Payment Ref: ${escapeHtml(resolvedPaymentId)}</div>
              </div>

              <p style="margin:18px 0 0;font-size:11px;color:#64748b;line-height:1.5;">
                Please arrive and depart within your reserved window. Checkout delays past the grace period may incur overstay charges under our
                <a href="${escapeHtml(baseUrl)}/cancellation-refund" style="color:#0f3d34;">Cancellation &amp; Refund Policy</a> and
                <a href="${escapeHtml(baseUrl)}/terms-and-conditions" style="color:#0f3d34;">Terms &amp; Conditions</a>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `ParkBnB Digital Gate Pass & Receipt`,
    `Booking Reference: ${booking.booking_reference}`,
    `Gate Access Code: ${gateReference}`,
    `Space: ${spaceTitle}`,
    `Address: ${addressLine}`,
    `Arrival: ${arrivalFormatted}`,
    `Departure: ${departureFormatted}`,
    `Vehicle: ${plateNumber}`,
    `Total Paid: INR ${totalPaid} (${resolvedPaymentId})`,
    `Live Pass: ${passUrl}`,
    `Directions: ${mapsUrl}`,
  ].join('\n');

  return deliverEmail({
    recipientEmail,
    recipientName: customerName,
    subject,
    html,
    text,
    bookingReference: booking.booking_reference,
  });
}

/**
 * Sends a 15-minute pre-arrival reminder email before a scheduled booking's start_time.
 * Reminds the driver of their reserved check-in window and automatic expiration after end_time.
 */
export async function sendBookingPreArrivalReminderEmail(params: {
  booking: Booking;
  customer?: Pick<Profile, 'full_name' | 'email' | 'phone'> | null;
  space?: ParkingSpace | null;
  transport?: CustomEmailTransportFn;
}): Promise<EmailSendResult> {
  const { booking, customer, space, transport } = params;
  const ctx = resolveBookingEmailContext({ booking, customer, space });
  const {
    recipientEmail,
    passUrl,
    resolvedSpace,
    arrivalFormatted,
    departureFormatted,
    spaceTitle,
    addressLine,
    mapsUrl,
    customerName,
    plateNumber,
    gateReference,
  } = ctx;

  const subject = `Arrival in 15 Minutes — ParkBnB Reservation ${booking.booking_reference}`;

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:600px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="background:#0f3d34;color:#ffffff;padding:24px;">
              <div style="font-size:12px;text-transform:uppercase;letter-spacing:1.2px;opacity:0.85;">ParkBnB 15-Minute Arrival Reminder</div>
              <h1 style="margin:8px 0 4px;font-size:21px;line-height:1.3;">Your parking starts soon: ${escapeHtml(spaceTitle)}</h1>
              <div style="font-size:13px;opacity:0.9;">Booking Ref: <strong>${escapeHtml(booking.booking_reference)}</strong></div>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              <p style="margin:0 0 16px;font-size:14px;">Hi ${escapeHtml(customerName)}, your reserved parking session is scheduled to begin in about 15 minutes.</p>

              <div style="background:#ecfdf5;border:1px solid #a7f3d0;border-radius:10px;padding:16px;margin-bottom:20px;">
                <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#065f46;">Gate Check-In Window</div>
                <div style="font-size:16px;font-weight:800;color:#0f3d34;margin:6px 0;">${escapeHtml(arrivalFormatted)} &ndash; ${escapeHtml(departureFormatted)}</div>
                <div style="font-size:12px;color:#047857;">Gate Code: <strong style="font-family:monospace;">${escapeHtml(gateReference)}</strong> &bull; Vehicle: <strong>${escapeHtml(plateNumber)}</strong></div>
              </div>

              <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:10px;padding:14px;margin-bottom:20px;font-size:12px;color:#92400e;">
                <strong>Important:</strong> Check-in is open only within your booked window (<strong>${escapeHtml(arrivalFormatted)}</strong> to <strong>${escapeHtml(departureFormatted)}</strong>). If you do not check in before your end time, the booking will expire automatically and cannot be checked in afterwards.
              </div>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="6" style="font-size:13px;border-collapse:collapse;margin-bottom:20px;">
                <tr>
                  <td style="color:#64748b;border-bottom:1px solid #f1f5f9;width:36%;">Parking Address</td>
                  <td style="font-weight:600;border-bottom:1px solid #f1f5f9;">${escapeHtml(addressLine)}</td>
                </tr>
                ${resolvedSpace?.access_instructions ? `
                <tr>
                  <td style="color:#64748b;border-bottom:1px solid #f1f5f9;">Gate Instructions</td>
                  <td style="font-weight:600;border-bottom:1px solid #f1f5f9;">${escapeHtml(resolvedSpace.access_instructions)}</td>
                </tr>` : ''}
              </table>

              <div>
                <a href="${escapeHtml(passUrl)}" style="display:inline-block;background:#0f3d34;color:#ffffff;text-decoration:none;font-weight:700;font-size:13px;padding:12px 18px;border-radius:8px;margin-right:8px;">Open Pass &amp; Check In</a>
                <a href="${escapeHtml(mapsUrl)}" style="display:inline-block;background:#f1f5f9;color:#0f172a;text-decoration:none;font-weight:700;font-size:13px;padding:12px 18px;border-radius:8px;">Google Maps Directions</a>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    `ParkBnB 15-Minute Arrival Reminder`,
    `Booking Reference: ${booking.booking_reference}`,
    `Space: ${spaceTitle}`,
    `Check-In Window: ${arrivalFormatted} to ${departureFormatted}`,
    `Gate Access Code: ${gateReference}`,
    `Vehicle: ${plateNumber}`,
    `Address: ${addressLine}`,
    `Important: Please check in within your booked window. Reservations not checked in before ${departureFormatted} expire automatically.`,
    `Open Pass: ${passUrl}`,
    `Directions: ${mapsUrl}`,
  ].join('\n');

  return deliverEmail({
    recipientEmail,
    recipientName: customerName,
    subject,
    html,
    text,
    bookingReference: booking.booking_reference,
    transport,
  });
}
