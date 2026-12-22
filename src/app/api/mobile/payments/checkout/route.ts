import { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Hosted Razorpay Standard Checkout bridge for ParkBnB Mobile App.
 * Opens in Expo WebBrowser.openAuthSessionAsync and redirects back to the app's
 * deep link (parkbnbapp://payment-callback) with signed Razorpay response params.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const keyId = searchParams.get('keyId') || process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || '';
  const orderId = searchParams.get('orderId') || '';
  const amountPaise = Number(searchParams.get('amountPaise') || '0');
  const bookingRef = searchParams.get('bookingRef') || 'ParkBnB Booking';
  const name = searchParams.get('name') || '';
  const email = searchParams.get('email') || '';
  const phone = searchParams.get('phone') || '';
  const redirectUri = searchParams.get('redirectUri') || 'parkbnbapp://payment-callback';

  if (!keyId || !orderId || amountPaise <= 0) {
    const failUrl = `${redirectUri}?status=failed&error=${encodeURIComponent('Invalid checkout parameters.')}`;
    return new Response(
      `<!DOCTYPE html><html><body style="font-family:sans-serif;padding:32px;text-align:center;">
        <h2>Checkout Unavailable</h2>
        <p>Missing Razorpay order parameters.</p>
        <a href="${escapeHtml(failUrl)}">Return to ParkBnB</a>
      </body></html>`,
      { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ParkBnB Secure Payment</title>
  <script src="https://checkout.razorpay.com/v1/checkout.js"></script>
  <style>
    body {
      margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: #F8FAFC; color: #0F172A; display: flex; align-items: center; justify-content: center;
      min-height: 100vh; padding: 20px; box-sizing: border-box;
    }
    .card {
      background: #FFFFFF; border: 1px solid #E2E8F0; border-radius: 16px;
      padding: 28px; max-width: 400px; width: 100%; text-align: center;
      box-shadow: 0 4px 20px rgba(15, 23, 42, 0.06);
    }
    .btn {
      margin-top: 16px; background: #2563EB; color: #FFF; border: none; border-radius: 10px;
      padding: 13px 20px; font-size: 15px; font-weight: 700; width: 100%; cursor: pointer;
    }
    .cancel {
      display: inline-block; margin-top: 14px; color: #64748B; font-size: 13px; text-decoration: none;
    }
  </style>
</head>
<body>
  <div class="card">
    <h2 style="margin:0 0 8px;">ParkBnB Secure Checkout</h2>
    <p style="margin:0 0 6px;color:#64748B;font-size:14px;">Reference: <strong>${escapeHtml(bookingRef)}</strong></p>
    <p style="margin:0 0 18px;font-size:22px;font-weight:800;">₹${(amountPaise / 100).toFixed(2)}</p>
    <button id="payBtn" class="btn">Open Razorpay Checkout</button>
    <a id="cancelLink" class="cancel" href="${escapeHtml(redirectUri)}?status=cancelled">Cancel & Return to App</a>
  </div>
  <script>
    var redirectBase = ${JSON.stringify(redirectUri)};
    function finish(qs) {
      window.location.href = redirectBase + (redirectBase.indexOf('?') >= 0 ? '&' : '?') + qs;
    }
    function openCheckout() {
      if (typeof Razorpay === 'undefined') {
        finish('status=failed&error=' + encodeURIComponent('Razorpay SDK failed to load.'));
        return;
      }
      var rzp = new Razorpay({
        key: ${JSON.stringify(keyId)},
        amount: ${JSON.stringify(amountPaise)},
        currency: 'INR',
        name: 'ParkBnB',
        description: 'Parking Reservation ' + ${JSON.stringify(bookingRef)},
        order_id: ${JSON.stringify(orderId)},
        prefill: {
          name: ${JSON.stringify(name)},
          email: ${JSON.stringify(email)},
          contact: ${JSON.stringify(phone)}
        },
        theme: { color: '#2563EB' },
        handler: function (response) {
          var qs = 'status=success'
            + '&razorpay_payment_id=' + encodeURIComponent(response.razorpay_payment_id || '')
            + '&razorpay_order_id=' + encodeURIComponent(response.razorpay_order_id || '')
            + '&razorpay_signature=' + encodeURIComponent(response.razorpay_signature || '');
          finish(qs);
        },
        modal: {
          ondismiss: function () {
            finish('status=cancelled');
          }
        }
      });
      rzp.on('payment.failed', function (resp) {
        var msg = (resp && resp.error && resp.error.description) ? resp.error.description : 'Payment failed';
        finish('status=failed&error=' + encodeURIComponent(msg));
      });
      rzp.open();
    }
    document.getElementById('payBtn').addEventListener('click', openCheckout);
    setTimeout(openCheckout, 250);
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
