import { ParkingSpace } from '@/types/database';

/**
 * Normalizes text for standard tokenization:
 * - Converts to lower-case
 * - Normalizes unicode (NFKD) and removes diacritics
 * - Replaces non-alphanumeric characters with spaces
 * - Collapses repeated whitespace
 */
export function normalizeTokens(text: string): string[] {
  if (!text) return [];
  const cleaned = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, ' ')
    .trim();
  return cleaned.split(/\s+/).filter(Boolean);
}

/**
 * Normalizes text to a compact form by removing ALL whitespace, punctuation, dots, hyphens:
 * Examples:
 *   "I I M" -> "iim"
 *   "I.I.M." -> "iim"
 *   "S.G. Highway" -> "sghighway"
 *   "Times Square" -> "timessquare"
 *   "Sector-62" -> "sector62"
 */
export function normalizeCompact(text: string): string {
  if (!text) return '';
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Common Indian abbreviations, acronyms, and metro corridor synonyms.
 */
export const SEARCH_SYNONYMS: Record<string, string[]> = {
  iim: ['iim', 'indian institute of management', 'i i m', 'i.i.m.'],
  iit: ['iit', 'indian institute of technology', 'i i t', 'i.i.t.'],
  isro: ['isro', 'space applications centre', 'sac'],
  bkc: ['bkc', 'bandra kurla complex', 'b k c', 'b.k.c.'],
  cp: ['cp', 'connaught place', 'c p', 'c.p.'],
  cybercity: ['cyber city', 'dlf cyber city', 'cybercity'],
  hitec: ['hitec city', 'hitech city', 'cyberabad', 'madhapur'],
  hiteccity: ['hitec city', 'hitech city', 'cyberabad', 'madhapur'],
  sghighway: ['sg highway', 's g highway', 's.g. highway', 'sarkhej gandhinagar highway', 'sg'],
  cgroad: ['cg road', 'c g road', 'c.g. road', 'chimanlal gerdharlal road', 'cg'],
  bengaluru: ['bangalore', 'blr', 'bengaluru'],
  bangalore: ['bengaluru', 'blr', 'bangalore'],
  mumbai: ['bombay', 'bom', 'mumbai'],
  bombay: ['mumbai', 'bom', 'bombay'],
  chennai: ['madras', 'maa', 'chennai'],
  madras: ['chennai', 'maa', 'madras'],
  delhi: ['ncr', 'new delhi', 'del', 'delhi'],
  ahmedabad: ['amd', 'amdavad', 'ahmedabad'],
  pune: ['pun', 'poona', 'pune'],
  hyderabad: ['hyd', 'hyderabad'],
  kolkata: ['calcutta', 'ccu', 'kolkata'],
};

/**
 * Extracts all searchable text fields from a ParkingSpace into an array of strings.
 */
export function extractSearchableFields(space: ParkingSpace): string[] {
  const fields: (string | undefined | null)[] = [
    space.title,
    space.description,
    space.space_public_id,
    space.owner_public_id,
    space.identifier,
    space.parking_type,
    space.landmark,
    space.property?.title,
    space.property?.area,
    space.property?.city,
    space.property?.landmark,
    space.property?.address_line1,
    space.property?.address_line2,
    space.property?.postal_code,
  ];

  const propAny = space.property as any;
  if (propAny?.state) {
    fields.push(propAny.state);
  }
  if (propAny?.property_public_id) {
    fields.push(propAny.property_public_id);
  }

  if (space.security_features && Array.isArray(space.security_features)) {
    fields.push(...space.security_features);
  }

  const spaceAny = space as any;
  if (spaceAny.features && Array.isArray(spaceAny.features)) {
    fields.push(...spaceAny.features);
  }

  if (space.vehicle_types && Array.isArray(space.vehicle_types)) {
    fields.push(...space.vehicle_types);
  }

  return fields.filter((f): f is string => Boolean(f && typeof f === 'string' && f.trim().length > 0));
}

/**
 * Groups consecutive single-letter tokens into acronyms:
 * e.g. ['i', 'i', 'm'] -> ['iim']
 * e.g. ['s', 'g', 'highway'] -> ['sg', 'highway']
 * e.g. ['i', 'i', 'm', 'ahmedabad'] -> ['iim', 'ahmedabad']
 */
export function groupAcronymTokens(tokens: string[]): string[] {
  const result: string[] = [];
  let singleLetterBuffer = '';

  for (const token of tokens) {
    if (token.length === 1) {
      singleLetterBuffer += token;
    } else {
      if (singleLetterBuffer) {
        result.push(singleLetterBuffer);
        singleLetterBuffer = '';
      }
      result.push(token);
    }
  }

  if (singleLetterBuffer) {
    result.push(singleLetterBuffer);
  }

  return result;
}

/**
 * Checks if a single target string matches a query token.
 */
export function matchesToken(target: string, queryToken: string): boolean {
  if (!target || !queryToken) return false;

  const targetLower = target.toLowerCase();
  const tokenLower = queryToken.toLowerCase();

  // If token is a single character, match only whole word / word boundary
  if (tokenLower.length === 1) {
    const regex = new RegExp(`(^|\\W)${tokenLower}(\\W|$)`, 'i');
    return regex.test(target);
  }

  // 1. Direct substring match
  if (targetLower.includes(tokenLower)) return true;

  // 2. Compact match (e.g., "I I M" vs "iim", "S.G. Highway" vs "sg highway")
  const targetCompact = normalizeCompact(target);
  const tokenCompact = normalizeCompact(queryToken);

  if (tokenCompact && targetCompact) {
    if (targetCompact.includes(tokenCompact)) return true;
    if (tokenCompact.length >= 3 && tokenCompact.includes(targetCompact)) return true;
  }

  // 3. Synonym / acronym expansion match
  if (tokenCompact && SEARCH_SYNONYMS[tokenCompact]) {
    for (const syn of SEARCH_SYNONYMS[tokenCompact]) {
      const synCompact = normalizeCompact(syn);
      if (targetCompact.includes(synCompact)) return true;
    }
  }

  return false;
}

/**
 * Intelligent Space Search Engine:
 * - Matches acronyms, whitespace variations, dots, and hyphens (e.g. "I I M" matches "iim", "i.i.m.")
 * - Matches multi-token search queries with AND semantics (e.g. "iim ahmedabad")
 * - Matches across title, property name, area, city, landmark, address, postal code, features, public IDs.
 */
export function matchesSpaceSearch(space: ParkingSpace, query: string): boolean {
  if (!query || !query.trim()) return true;

  const rawQuery = query.trim();
  const compactQuery = normalizeCompact(rawQuery);
  const rawTokens = normalizeTokens(rawQuery);
  const queryTokens = groupAcronymTokens(rawTokens);

  const fields = extractSearchableFields(space);
  if (fields.length === 0) return false;

  // Combined full text of all fields
  const fullText = fields.join(' ');
  const fullTextCompact = normalizeCompact(fullText);

  // Strategy 1: Direct full query match
  if (fullText.toLowerCase().includes(rawQuery.toLowerCase())) {
    return true;
  }

  // Strategy 2: Compact query match in combined text
  // e.g. "iim" in "slotneariimahmedabad"
  if (compactQuery.length >= 2 && fullTextCompact.includes(compactQuery)) {
    return true;
  }

  // Strategy 3: Individual field compact match
  if (compactQuery.length >= 2) {
    for (const field of fields) {
      const fieldCompact = normalizeCompact(field);
      if (fieldCompact.includes(compactQuery)) return true;
    }
  }

  // Strategy 4: Multi-token match (Every grouped token in user query must match something in the listing)
  if (queryTokens.length > 0) {
    const allTokensMatch = queryTokens.every((token) => {
      const tokenCompact = normalizeCompact(token);
      return (
        fields.some((field) => matchesToken(field, token)) ||
        (tokenCompact.length >= 2 && fullTextCompact.includes(tokenCompact))
      );
    });

    if (allTokensMatch) return true;
  }

  // Strategy 5: Full query synonym expansion
  if (compactQuery && SEARCH_SYNONYMS[compactQuery]) {
    for (const syn of SEARCH_SYNONYMS[compactQuery]) {
      const synCompact = normalizeCompact(syn);
      if (fullTextCompact.includes(synCompact)) return true;
    }
  }

  return false;
}
