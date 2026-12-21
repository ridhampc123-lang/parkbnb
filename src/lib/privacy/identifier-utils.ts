/**
 * Pure client-safe identifier format helpers (zero Node.js built-in imports).
 * Kept separate from `customer-privacy.ts` so Client Components never pull in
 * the Node `crypto` browser polyfill.
 */

export type DetectedIdentifierType =
  | 'owner'
  | 'customer'
  | 'space'
  | 'booking'
  | 'vehicle'
  | 'unknown';

/**
 * Auto-detects identifier type from string prefix / format.
 */
export function detectIdentifierType(identifier: string): DetectedIdentifierType {
  if (!identifier) return 'unknown';
  const clean = identifier.trim().toUpperCase();

  if (clean.startsWith('PBN-O-')) return 'owner';
  if (clean.startsWith('PBN-C-')) return 'customer';
  if (clean.startsWith('PBN-S-')) return 'space';
  if (clean.startsWith('PKB-') || clean.startsWith('PBN-REF-') || clean.startsWith('BPR-')) {
    return 'booking';
  }

  // Indian vehicle registration number format (e.g. GJ01AB1234 or GJ 01 AB 1234)
  const plateClean = clean.replace(/[\s-]/g, '');
  if (/^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{4}$/.test(plateClean)) {
    return 'vehicle';
  }

  return 'unknown';
}
