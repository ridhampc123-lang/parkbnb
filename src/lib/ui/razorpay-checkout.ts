'use client';

const RAZORPAY_CHECKOUT_URL = 'https://checkout.razorpay.com/v1/checkout.js';

/**
 * Loads Razorpay Checkout SDK once in the browser and resolves true when window.Razorpay is ready.
 */
export function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if ((window as unknown as { Razorpay?: unknown }).Razorpay) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${RAZORPAY_CHECKOUT_URL}"]`
    );

    if (existing) {
      const checkReady = () =>
        Boolean((window as unknown as { Razorpay?: unknown }).Razorpay);
      if (checkReady()) {
        resolve(true);
        return;
      }
      existing.addEventListener('load', () => resolve(checkReady()), { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_CHECKOUT_URL;
    script.async = true;
    script.onload = () =>
      resolve(Boolean((window as unknown as { Razorpay?: unknown }).Razorpay));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}
