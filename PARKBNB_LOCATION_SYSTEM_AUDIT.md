# PARKBNB — LOCATION SYSTEM AUDIT & ARCHITECTURAL SPECIFICATION

## 1. Executive Summary

This audit assesses the existing location, city discovery, geocoding, and filtering architecture in ParkBnB.
Currently, the application relies on a mix of hardcoded static data (`INDIAN_CITIES` in `src/lib/constants/cities.ts`), free-text city/area strings on properties, client-side in-memory filtering, and absence of database-backed state, city, and locality entity models.

To meet the production-grade requirements of Phase 1 through 14:
- The database schema must be extended with canonical `countries`, `states`, `cities`, and `localities` tables.
- Properties and parking spaces must be linked to canonical location identifiers while maintaining backward compatibility with legacy text fields (`city`, `area`).
- Backend endpoints and database repository queries must enforce strict city-level boundary isolation so that choosing **Surat** never leaks parking spaces from **Ahmedabad** or other cities.
- A centralized location selector modal, header city picker, real Near Me reverse-geocoding, and admin location registry must be built on top of this single authoritative database architecture.

---

## 2. Current Architecture & Component Inventory

### 2.1 Customer Discovery & Search
| Component / File | Current Behavior | Problem Identified |
| :--- | :--- | :--- |
| `src/app/(marketing)/page.tsx` | Search bar submits `destination` text query to `/search`. No city dropdown or city context. | User can submit arbitrary text without selecting an active city. No initial city modal for first-time visitors. |
| `src/app/(marketplace)/search/search-client.tsx` | Reads `cityFilter` from query params; defaults to `'all'`. Hardcodes pills from `INDIAN_CITIES`. | If `cityFilter === 'all'`, all spaces nationwide are returned. Filtering by city is performed in memory after downloading all approved listings. |
| `src/components/ui/navbar-client.tsx` | Shows "ParkBnB India" static badge. No location changer. | Customer has no visible way to see their active city or change it (e.g. "Ahmedabad, Gujarat ▼"). |
| `src/lib/constants/cities.ts` | 413-line static array of 14 cities with hardcoded coordinates, areas, and major hubs. | Static mock array; not backed by database or admin controls. Admin cannot activate/deactivate cities dynamically. |

### 2.2 Owner Listing Management
| Component / File | Current Behavior | Problem Identified |
| :--- | :--- | :--- |
| `src/app/(provider)/host/spaces/new/new-space-client.tsx` | Selects city from `INDIAN_CITIES` dropdown. Area selected from PIN code resolution or free text. | No cascading Country $\rightarrow$ State $\rightarrow$ City $\rightarrow$ Locality from database. Can submit unverified city string. |
| `src/server/actions/space-actions.ts` | `createSpaceAction` validates `city` and `area` as strings in `spaceSchema`. | Saves `city: string`, `area: string` to `properties`. Does not record canonical `city_id`, `state_id`, `locality_id`. |
| `src/lib/validation/schemas.ts` | `spaceSchema` requires `city: z.string().min(2)` (default 'Ahmedabad'). | No relational foreign key checks against active database cities. |

### 2.3 Admin Management Modules
| Component / File | Current Behavior | Problem Identified |
| :--- | :--- | :--- |
| `src/app/(admin)/admin/*` | Modules for `listings`, `verifications`, `hosts`, `users`, `bookings`, `lookup`, `disputes`, `settings`. | **No Location Management module exists.** Admin cannot create, edit, activate, or deactivate states/cities. |
| `src/components/layout/admin-sidebar.tsx` | Admin navigation list lacks any Location / City Registry link. | Admins have no UI access to manage geographic boundaries or service areas. |

### 2.4 Database Schema & Repository Queries
| Table / Module | Current Schema | Deficiencies |
| :--- | :--- | :--- |
| `cities` (legacy table) | `id uuid, name text, state text, country text, timezone text, is_active boolean, created_at timestamptz` | Duplicate records existed in Supabase. Lacks foreign key to `states` table, lacks `code`, `latitude`, `longitude`. |
| `service_areas` (legacy table) | `id uuid, city_id uuid, name text, postal_codes text[], latitude numeric, longitude numeric, is_active boolean` | Standalone table with 10 Ahmedabad areas. Not linked to properties or listings. |
| `states` | **Does not exist** in database. | Cannot enforce state-level hierarchy, status, or reporting. |
| `countries` | **Does not exist** in database. | No ISO country model. |
| `localities` | **Does not exist** as structured entity table. | Areas are stored as unstructured text on properties. |
| `properties` | Stores `city text`, `area text`, `postal_code text`, `latitude numeric`, `longitude numeric`. | Lacks `country_id`, `state_id`, `city_id`, `locality_id`. |
| `parking_spaces` | Joined to `properties`. | Lacks direct/inherited canonical location IDs. |
| `profiles` | Stores user info, roles, phone, etc. | Lacks `preferred_city_id` / `preferred_city` persistent customer preference. |
| `src/lib/db/supabase-repository.ts` | `getApprovedSpaces(filters)` queries Supabase without database-level `city_id` filtering. | Fetches all spaces into server memory and filters via JavaScript. |

---

## 3. Confirmed Issues with File References

1. **City Leaking in Search (`src/app/(marketplace)/search/search-client.tsx`, Line 203–210):**
   When `cityFilter === 'all'`, all spaces across India are displayed. Even when `cityFilter` is set, matching was loosely substring-based (`cName.includes(target)`), risking cross-city pollution.
2. **Missing Customer Location Preference (`src/components/ui/navbar-client.tsx`, `src/types/database.ts`):**
   No persistent cookie or profile preference for customer's chosen city. First-time visitors are never prompted to choose a city.
3. **Hardcoded City Dependency (`src/app/(provider)/host/spaces/new/new-space-client.tsx`, Line 8, 169):**
   Owner form imports `INDIAN_CITIES` static array. New cities created by an admin cannot be selected by owners without code changes.
4. **Lack of Admin State & City Management (`src/app/(admin)/admin`):**
   Admins cannot add new cities (e.g. Surat, Rajkot, Vadodara, Gandhinagar), edit them, or deactivate them with dependency protection.
5. **Absence of Real Near Me Reverse Geocoding (`src/app/(marketplace)/search/search-client.tsx`, Line 143–172):**
   The GPS button merely populated customer coordinates for distance math, but did NOT resolve the actual city name, did NOT match it to the active city registry, and did NOT switch the active city.
6. **No Strict Database-Level City Filter (`src/lib/db/supabase-repository.ts`, Line 618–648):**
   `getApprovedSpaces()` executes `.from('parking_spaces').select(...)` without `.eq('property.city', ...)` or relational `city_id` filter at the PostgreSQL level.

---

## 4. Required Schema Changes

To provide a fully relational, scalable geographic hierarchy without breaking existing data:

```
[countries] 
   └── [states] (country_id -> countries.id)
         └── [cities] (state_id -> states.id, country_id -> countries.id)
               └── [localities] (city_id -> cities.id)
```

### Table Definitions:

```sql
-- 1. Countries
CREATE TABLE IF NOT EXISTS countries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  iso_code text NOT NULL UNIQUE,
  currency text NOT NULL DEFAULT 'INR',
  phone_code text NOT NULL DEFAULT '+91',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 2. States
CREATE TABLE IF NOT EXISTS states (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  country_id uuid NOT NULL REFERENCES countries(id) ON DELETE RESTRICT,
  name text NOT NULL,
  code text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(country_id, name)
);

-- 3. Enhance Cities Table
ALTER TABLE cities ADD COLUMN IF NOT EXISTS state_id uuid REFERENCES states(id) ON DELETE RESTRICT;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS country_id uuid REFERENCES countries(id) ON DELETE RESTRICT;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS code text;
ALTER TABLE cities ADD COLUMN IF NOT EXISTS latitude numeric(10, 7);
ALTER TABLE cities ADD COLUMN IF NOT EXISTS longitude numeric(10, 7);
ALTER TABLE cities ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- 4. Localities / Areas Table
CREATE TABLE IF NOT EXISTS localities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  city_id uuid NOT NULL REFERENCES cities(id) ON DELETE RESTRICT,
  name text NOT NULL,
  postal_code text,
  latitude numeric(10, 7),
  longitude numeric(10, 7),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(city_id, name)
);

-- 5. Properties Foreign Keys & Indexes
ALTER TABLE properties ADD COLUMN IF NOT EXISTS country_id uuid REFERENCES countries(id) ON DELETE RESTRICT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS state_id uuid REFERENCES states(id) ON DELETE RESTRICT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS city_id uuid REFERENCES cities(id) ON DELETE RESTRICT;
ALTER TABLE properties ADD COLUMN IF NOT EXISTS locality_id uuid REFERENCES localities(id) ON DELETE SET NULL;

-- 6. User Profile Location Preferences
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS preferred_city_id uuid REFERENCES cities(id) ON DELETE SET NULL;
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS preferred_city text;
```

---

## 5. Migration & Backward-Compatibility Plan

1. **Seed Canonical Country & Core States:**
   - Country: India (`IND`, `+91`, `INR`).
   - States: Gujarat (`GJ`), Maharashtra (`MH`), Delhi (`DL`), Karnataka (`KA`), Telangana (`TS`), Tamil Nadu (`TN`), etc.
2. **Deduplicate & Upgrade Existing Cities:**
   - Deduplicate duplicate rows in `cities` (e.g. merge multiple 'Ahmedabad' entries).
   - Ensure Ahmedabad, Surat, Vadodara, Rajkot, Mumbai, Bengaluru, Delhi NCR are present with active status, coordinates, and correct `state_id`.
3. **Migrate Service Areas into Localities:**
   - Copy existing rows from `service_areas` into `localities` linked to the canonical city ID.
4. **Backfill Existing Properties:**
   - For all existing properties where `city` is `'Ahmedabad'`, link `city_id` to Ahmedabad's canonical ID, `state_id` to Gujarat's ID, and `country_id` to India's ID.
   - For `area`, match against known localities (e.g. Bodakdev, Vastrapur, Satellite) and link `locality_id`.
   - Preserve legacy string columns (`city`, `area`) so existing code continues to function seamlessly during deployment.
5. **Store Layer Dual-Mode Support:**
   - Update `marketplace-store.ts` to implement full in-memory maps for `countries`, `states`, `cities`, `localities`, mirroring the Supabase relational tables. This ensures 100% test suite reliability in offline/local environments while executing true database queries in production.

---

## 6. Implementation Strategy by Phase

* **Phase 2 (Customer Modal):** Build `LocationSelectionModal` rendered globally in client layout. Shows "Where do you want to park?", Near Me button, popular active cities, and search. Backed by `/api/locations/cities` and cookies.
* **Phase 3 (Near Me & Reverse Geocoding):** Browser Geolocation + trusted reverse geocoding via `/api/locations/reverse-geocode` + nearest active city bounding distance calculation.
* **Phase 4 (City & Locality Search):** Autocomplete search input in search client and home page. Enforces selected city context; typing an area queries localities within that city only.
* **Phase 5 (Change City):** Visible header pill (`"Ahmedabad, Gujarat ▼"`) that opens the modal. Switching city updates URL `?city=surat`, resets locality filter, and re-fetches strictly matching listings.
* **Phase 6 (Admin Location Management):** Create `/admin/locations` with tabbed views for States, Cities, and Localities. Support adding/editing, toggles, listing counts, and dependency validation.
* **Phase 7 (Owner Cascading Form):** Update `new-space-client.tsx` with dynamic dropdowns: Country $\rightarrow$ State $\rightarrow$ City $\rightarrow$ Locality.
* **Phase 9 & 10 (Backend Enforcement & Isolation):** In `supabase-repository.ts` and `/api/spaces/live`, enforce `.eq('property.city_id', ...)` or `.ilike('property.city', ...)`.

Audit complete. Ready to proceed to Phase 8 and implementation.
