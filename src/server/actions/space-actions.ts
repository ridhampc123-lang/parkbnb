'use server';

import crypto from 'crypto';
import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { spaceSchema } from '@/lib/validation/schemas';
import { repository } from '@/lib/db/supabase-repository';
import { getLocalStore } from '@/lib/store/marketplace-store';
import { ParkingSpace, Property, VehicleType, ParkingSpacePhoto } from '@/types/database';
import { parseGoogleMapsUrl, generateGoogleMapsDirectionUrl } from '@/lib/location/pincode-directory';
import { locationRepo } from '@/lib/location/location-repository';
import { generateSpacePublicId, generateOwnerPublicId } from '@/lib/privacy/customer-privacy';
import { realtimeBus } from '@/lib/realtime/event-bus';
import { legalRepository } from '@/lib/legal/legal-repository';
import { ensureServiceNotInMaintenance } from '@/lib/maintenance/maintenance-service';
import { availabilityRepo } from '@/lib/availability/availability-repository';
import { quickBookService } from '@/lib/quick-book/quick-book-service';

export async function createSpaceAction(formData: FormData) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required. Please sign in as a host.' };
  }
  if (session.role !== 'provider') {
    return { error: 'Only Parking Owner (Host) accounts can create parking spaces.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const vehicleTypes = formData.getAll('vehicle_types') as VehicleType[];
  const securityFeatures = formData.getAll('security_features') as string[];

  const propertyTitle = (formData.get('property_title') as string)?.trim() || '';
  const area = (formData.get('area') as string)?.trim() || '';
  const city = (formData.get('city') as string)?.trim() || 'Ahmedabad';
  const countryId = (formData.get('country_id') as string)?.trim() || undefined;
  const stateId = (formData.get('state_id') as string)?.trim() || undefined;
  const cityId = (formData.get('city_id') as string)?.trim() || undefined;
  const localityId = (formData.get('locality_id') as string)?.trim() || undefined;
  const parkingType = (formData.get('parking_type') as string)?.trim() || 'covered';

  // Enforce centralized database location hierarchy & active city validation
  const locationCheck = await locationRepo.validateOwnerLocationHierarchy({
    countryId,
    stateId,
    cityId,
    cityName: city,
    localityId,
  });
  if (!locationCheck.valid) {
    return { error: locationCheck.error || 'Selected location is inactive or unsupported.' };
  }
  const canonicalCityName = locationCheck.city.name;
  const resolvedArea = locationCheck.locality?.name || area;

  // Robust, foolproof listing title resolution that NEVER fails validation
  const rawTitle = (
    (formData.get('title') as string) ||
    (formData.get('title_custom') as string) ||
    (formData.get('title_select') as string)
  )?.trim();

  let resolvedTitle = rawTitle;
  if (!resolvedTitle || resolvedTitle === '__custom__' || resolvedTitle.length < 3) {
    if (propertyTitle && area) {
      resolvedTitle = `${parkingType === 'covered' ? 'Covered Parking' : 'Reserved Parking'} at ${propertyTitle}, ${area}`;
    } else if (propertyTitle) {
      resolvedTitle = `${propertyTitle} Reserved Parking Bay`;
    } else if (area) {
      resolvedTitle = `Reserved Parking Bay in ${area}, ${city}`;
    } else {
      resolvedTitle = 'Covered Reserved Parking Bay';
    }
  }

  const landmark = (formData.get('landmark') as string)?.trim() || 'Near Main Entrance Gate';
  const rawGoogleMapsLink = (formData.get('google_maps_link') as string)?.trim() || '';

  let latitude = Number(formData.get('latitude') || 23.0225);
  let longitude = Number(formData.get('longitude') || 72.5714);
  let resolvedGoogleMapsLink = rawGoogleMapsLink;

  if (rawGoogleMapsLink) {
    const parsedMap = parseGoogleMapsUrl(rawGoogleMapsLink);
    if (!parsedMap.isValid) {
      return { error: parsedMap.errorMessage || 'Please provide a valid Google Maps link (e.g. https://maps.app.goo.gl/... or https://goo.gl/maps/...).' };
    }
    if (parsedMap.latitude && parsedMap.longitude) {
      latitude = parsedMap.latitude;
      longitude = parsedMap.longitude;
    }
    resolvedGoogleMapsLink = parsedMap.cleanUrl || rawGoogleMapsLink;
  } else {
    resolvedGoogleMapsLink = generateGoogleMapsDirectionUrl({
      address: (formData.get('address_line1') as string) || '',
      landmark,
      area: resolvedArea || area,
      city: canonicalCityName,
      postal_code: (formData.get('postal_code') as string) || '',
      latitude,
      longitude,
    });
  }

  const hasEvCharging = formData.get('has_ev_charging') === 'true';
  const evChargerTypeRaw = (formData.get('ev_charger_type') as string)?.trim() || '';
  const evPowerKwRaw = (formData.get('ev_power_kw') as string)?.trim() || '';

  const evChargerLabelMap: Record<string, string> = {
    '15A_3pin': '15A/16A 3-Pin Industrial AC',
    type2_ac: 'Type-2 AC Fast Socket',
    bharat_ac001: 'Bharat AC-001 Standard',
  };
  const evSpecText = hasEvCharging && (evChargerTypeRaw || evPowerKwRaw)
    ? `EV Charger: ${evChargerLabelMap[evChargerTypeRaw] || evChargerTypeRaw || 'AC Point'}${evPowerKwRaw ? ` (${evPowerKwRaw} kW)` : ''}.`
    : '';

  const rawData = {
    title: resolvedTitle,
    property_title: propertyTitle,
    property_type: formData.get('property_type'),
    city: canonicalCityName,
    area: resolvedArea || area,
    address_line1: formData.get('address_line1'),
    landmark,
    google_maps_link: resolvedGoogleMapsLink,
    postal_code: formData.get('postal_code'),
    latitude,
    longitude,
    identifier: formData.get('identifier'),
    parking_type: parkingType,
    hourly_rate: Number(formData.get('hourly_rate')),
    daily_rate: formData.get('daily_rate') ? Number(formData.get('daily_rate')) : undefined,
    monthly_rate: formData.get('monthly_rate') ? Number(formData.get('monthly_rate')) : undefined,
    has_ev_charging: hasEvCharging,
    height_limit_meters: formData.get('height_limit_meters') ? Number(formData.get('height_limit_meters')) : undefined,
    access_instructions: formData.get('access_instructions'),
    security_features: securityFeatures.length > 0 ? securityFeatures : ['cctv', 'gated_security'],
    vehicle_types: vehicleTypes.length > 0 ? vehicleTypes : ['car_sedan', 'car_suv', 'car_hatchback'],
  };

  const validation = spaceSchema.safeParse(rawData);
  if (!validation.success) {
    return { error: validation.error.errors[0].message };
  }

  const store = getLocalStore();

  // If host provided or updated payout details during space registration, persist them securely
  const bank_name = (formData.get('bank_name') as string)?.trim();
  const bank_account_holder = (formData.get('bank_account_holder') as string)?.trim();
  const bank_account_number = (formData.get('bank_account_number') as string)?.trim();
  const bank_ifsc_code = (formData.get('bank_ifsc_code') as string)?.trim()?.toUpperCase();
  const upi_id = (formData.get('upi_id') as string)?.trim();
  const payout_preference = (formData.get('payout_preference') as 'bank_transfer' | 'upi') || 'bank_transfer';

  if (bank_name || bank_account_holder || bank_account_number || bank_ifsc_code || upi_id) {
    const existingProvider = (await repository.getProviderProfile(session.user.id)) || store.getProviderProfile(session.user.id);
    await repository.upsertProviderProfile({
      id: session.user.id,
      provider_type: existingProvider?.provider_type || 'individual_residential',
      verification_status: existingProvider?.verification_status || 'approved',
      bank_name: bank_name || existingProvider?.bank_name || null,
      bank_account_holder: bank_account_holder || existingProvider?.bank_account_holder || session.profile?.full_name || null,
      bank_account_number: bank_account_number || existingProvider?.bank_account_number || null,
      bank_ifsc_code: bank_ifsc_code || existingProvider?.bank_ifsc_code || null,
      upi_id: upi_id || existingProvider?.upi_id || null,
      payout_preference: payout_preference || existingProvider?.payout_preference || 'bank_transfer',
    });
  }

  // 1. Create Property Record with Canonical Location Identifiers
  const propertyId = crypto.randomUUID();
  const property: Property = {
    id: propertyId,
    provider_id: session.user.id,
    country_id: locationCheck.countryId,
    state_id: locationCheck.stateId,
    city_id: locationCheck.city.id,
    locality_id: locationCheck.locality?.id || null,
    title: validation.data.property_title,
    property_type: validation.data.property_type,
    address_line1: validation.data.address_line1,
    landmark,
    area: resolvedArea || validation.data.area,
    city: canonicalCityName,
    postal_code: validation.data.postal_code,
    latitude: validation.data.latitude,
    longitude: validation.data.longitude,
    google_maps_link: resolvedGoogleMapsLink,
    created_at: new Date().toISOString(),
  };

  // 2. Resolve Parking Photos (Custom uploaded photos from owner or verified presets)
  const spaceId = crypto.randomUUID();
  let photos: ParkingSpacePhoto[] = [];
  const photosJson = formData.get('photos_json') as string | null;

  if (photosJson) {
    try {
      const parsed = JSON.parse(photosJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        photos = parsed
          .map((item: any, idx: number) => ({
            id: crypto.randomUUID(),
            space_id: spaceId,
            storage_path: typeof item === 'string' ? item : item.storage_path || item.url || '',
            is_primary: idx === 0 || Boolean(item.is_primary),
            display_order: idx,
            created_at: new Date().toISOString(),
          }))
          .filter((p) => Boolean(p.storage_path));
      }
    } catch {
      // Fallback
    }
  }

  if (photos.length === 0) {
    const urls = formData.getAll('photo_urls') as string[];
    if (urls.length > 0) {
      photos = urls.filter(Boolean).map((u, idx) => ({
        id: crypto.randomUUID(),
        space_id: spaceId,
        storage_path: u,
        is_primary: idx === 0,
        display_order: idx,
        created_at: new Date().toISOString(),
      }));
    }
  }

  if (photos.length === 0) {
    photos = [
      {
        id: crypto.randomUUID(),
        space_id: spaceId,
        storage_path: 'https://images.unsplash.com/photo-1506521781263-d8422e82f27a?auto=format&fit=crop&w=800&q=80',
        is_primary: true,
        display_order: 0,
        created_at: new Date().toISOString(),
      },
    ];
  }

  // 3. Create Parking Space (Strictly pending review until Admin approves)
  const existingProvider = (await repository.getProviderProfile(session.user.id)) || store.getProviderProfile(session.user.id);
  const ownerPublicId = existingProvider?.owner_public_id || generateOwnerPublicId();
  const spacePublicId = generateSpacePublicId();

  const baseDescription =
    (formData.get('description') as string)?.trim() ||
    `Covered and secure parking space in ${validation.data.area}, ${validation.data.city}.`;
  const finalDescription = evSpecText
    ? `${baseDescription}${baseDescription.endsWith('.') ? '' : '.'} ${evSpecText}`
    : baseDescription;

  // Availability schedule & Quick Book preferences from creation form
  let parsedAvailableDays: number[] = [0, 1, 2, 3, 4, 5, 6];
  try {
    const rawDays = formData.get('available_days') as string;
    if (rawDays) {
      const arr = JSON.parse(rawDays);
      if (Array.isArray(arr) && arr.length > 0) {
        parsedAvailableDays = arr.map(Number).filter((n) => n >= 0 && n <= 6);
      }
    }
  } catch {
    // Fallback to all 7 days
  }
  const hoursMode = (formData.get('hours_mode') as string) === 'custom' ? 'custom' : '24_7';
  const operatingStart = ((formData.get('operating_hours_start') as string) || (hoursMode === '24_7' ? '00:00' : '08:00')).slice(0, 5);
  const operatingEnd = ((formData.get('operating_hours_end') as string) || (hoursMode === '24_7' ? '23:59' : '22:00')).slice(0, 5);
  const scheduleMode: 'every_day' | 'custom_weekly' =
    parsedAvailableDays.length === 7 && hoursMode === '24_7' ? 'every_day' : 'custom_weekly';

  const enableQuickBook = formData.get('enable_quick_book') === 'true';
  const qbTotalCapacity = Math.max(1, Math.min(500, Number(formData.get('qb_total_capacity')) || 1));
  const qbMinDuration = Math.max(15, Number(formData.get('qb_min_duration')) || 30);
  const qbMaxDuration = Math.max(30, Number(formData.get('qb_max_duration')) || 480);
  const qbBufferMinutes = Math.max(0, Number(formData.get('qb_buffer_minutes')) || 10);

  const space: ParkingSpace = {
    id: spaceId,
    space_public_id: spacePublicId,
    owner_public_id: ownerPublicId,
    property_id: propertyId,
    provider_id: session.user.id,
    identifier: validation.data.identifier,
    title: validation.data.title,
    description: finalDescription,
    landmark,
    google_maps_link: resolvedGoogleMapsLink,
    parking_type: validation.data.parking_type,
    hourly_rate: validation.data.hourly_rate,
    daily_rate: validation.data.daily_rate || null,
    monthly_rate: validation.data.monthly_rate || null,
    min_duration_hours: 1,
    max_duration_hours: 720,
    access_instructions: validation.data.access_instructions,
    security_features: validation.data.security_features,
    has_ev_charging: validation.data.has_ev_charging,
    height_limit_meters: validation.data.height_limit_meters || null,
    status: 'submitted', // Under review by Admin
    is_active: false,    // INACTIVE until Admin verifies and approves
    availability_status: (formData.get('availability_status') as 'open' | 'closed') || 'open',
    availability_schedule_mode: scheduleMode,
    availability_timezone: (formData.get('availability_timezone') as string) || 'Asia/Kolkata',
    availability_updated_at: new Date().toISOString(),
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    property,
    photos,
    vehicle_types: validation.data.vehicle_types,
  };

  let savedSpace: ParkingSpace;
  try {
    savedSpace = await repository.createParkingSpace(space);
  } catch (err: any) {
    console.error('[Space Action] Failed to save space to database:', err);
    return { error: err?.message || 'Failed to save parking space to database. Please try again.' };
  }

  // Only update local store AFTER confirmed database write
  store.createProperty(property);
  store.createSpace(savedSpace);

  // Persist initial weekly availability schedule & Quick Book preference
  try {
    const weeklyRules = [0, 1, 2, 3, 4, 5, 6].map((day) => ({
      day_of_week: day,
      start_time: operatingStart,
      end_time: operatingEnd,
      is_enabled: parsedAvailableDays.includes(day),
    }));
    await availabilityRepo.saveWeeklySchedule({
      spaceId: savedSpace.id,
      actorId: session.user.id,
      actorRole: session.role,
      scheduleMode,
      timezone: savedSpace.availability_timezone || 'Asia/Kolkata',
      rules: weeklyRules,
    });
  } catch (schedErr) {
    console.warn('[Space Action] Failed to save initial weekly schedule:', schedErr);
  }

  try {
    await quickBookService.saveListingSettings({
      listingId: savedSpace.id,
      actorId: session.user.id,
      actorRole: session.role,
      actorEmail: session.profile?.email || session.user.email || 'host@parkbnb.in',
      updates: {
        is_enabled: enableQuickBook,
        total_capacity: enableQuickBook ? qbTotalCapacity : 1,
        hourly_rate: savedSpace.hourly_rate,
        minimum_duration_minutes: qbMinDuration,
        maximum_duration_minutes: qbMaxDuration,
        buffer_minutes: qbBufferMinutes,
        operating_hours_start: operatingStart,
        operating_hours_end: operatingEnd,
        available_days: parsedAvailableDays,
      },
    });
  } catch (qbErr) {
    console.warn('[Space Action] Failed to save initial Quick Book settings:', qbErr);
  }

  const ownerConfirmed = formData.get('owner_authority_confirmed');
  if (ownerConfirmed === 'true' || ownerConfirmed === 'on') {
    try {
      const docs = await legalRepository.getAllPublishedDocuments();
      await legalRepository.recordLegalAcceptance({
        userId: session.user.id,
        userPublicRef: ownerPublicId,
        documentId: docs.terms_and_conditions.id,
        documentType: 'owner_responsibilities',
        documentVersion: docs.terms_and_conditions.version,
        accepted: true,
        acceptanceContext: 'owner_listing',
        metadata: { spaceId, spaceTitle: space.title },
      });
    } catch {
      // Non-blocking
    }
  }

  // Record Admin Audit Log
  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'host@parkbnb.in',
    action: 'SPACE_SUBMITTED',
    category: 'space',
    target_id: spaceId,
    target_name: space.title,
    details: `Owner ${session.profile?.full_name} submitted parking space "${space.title}" for admin verification.`,
  });

  revalidatePath('/host/spaces');
  revalidatePath('/admin/verifications');
  revalidatePath('/admin/listings');
  revalidatePath('/admin');
  revalidatePath('/search', 'page');
  revalidatePath('/search', 'layout');
  revalidatePath('/(marketplace)/search', 'page');
  revalidatePath('/', 'page');
  revalidatePath('/', 'layout');

  repository.invalidateMetricsCache();
  realtimeBus.emit({
    domain: 'space',
    action: 'space_submitted',
    entityId: spaceId,
    spaceId,
    providerId: session.user.id,
  });

  return { success: true, spaceId, space: savedSpace };
}

export async function getPublicApprovedSpacesAction(): Promise<ParkingSpace[]> {
  return repository.getApprovedSpaces();
}

export async function getPendingSpacesAction(): Promise<ParkingSpace[]> {
  const spaces = await repository.getAllSpaces();
  return spaces.filter(s => s.status === 'submitted');
}

export async function getAllSpacesAction(): Promise<ParkingSpace[]> {
  return repository.getAllSpaces();
}

export async function getSpaceByIdAction(id: string): Promise<ParkingSpace | undefined> {
  const space = await repository.getSpaceById(id);
  return space || undefined;
}

export async function hostUpdatePricingAction(params: {
  spaceId: string;
  hourlyRate: number;
  dailyRate?: number | null;
  monthlyRate?: number | null;
}) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const { spaceId, hourlyRate, dailyRate, monthlyRate } = params;
  if (!spaceId || isNaN(hourlyRate) || hourlyRate <= 0) {
    return { error: 'Please provide a valid hourly rate greater than ₹0.' };
  }

  const space = await repository.getSpaceById(spaceId);
  if (!space) {
    return { error: 'Parking space not found.' };
  }

  if (space.provider_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Unauthorized to modify this space.' };
  }

  const updated = await repository.updateParkingSpace(spaceId, {
    hourly_rate: Number(hourlyRate),
    daily_rate: dailyRate ? Number(dailyRate) : null,
    monthly_rate: monthlyRate ? Number(monthlyRate) : null,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'host@parkbnb.in',
    action: 'SPACE_PRICING_UPDATED',
    category: 'space',
    target_id: spaceId,
    target_name: space.title,
    details: `Host updated pricing: Hourly: ₹${hourlyRate}, Daily: ₹${dailyRate || 'None'}, Monthly: ₹${monthlyRate || 'None'}`,
  });

  revalidatePath('/host/spaces');
  revalidatePath('/admin/listings');
  revalidatePath('/search', 'page');
  revalidatePath('/search', 'layout');
  revalidatePath('/(marketplace)/search', 'page');
  revalidatePath('/', 'page');
  revalidatePath('/', 'layout');
  revalidatePath(`/parking/${spaceId}`);

  return { success: true, space: updated };
}

export async function hostToggleSpaceStatusAction(spaceId: string, isActive: boolean) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const space = await repository.getSpaceById(spaceId);
  if (!space) {
    return { error: 'Parking space not found.' };
  }

  if (space.provider_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Unauthorized to modify this space.' };
  }

  const updated = await repository.updateParkingSpace(spaceId, {
    is_active: isActive,
    availability_status: isActive ? 'open' : 'closed',
    availability_updated_at: new Date().toISOString(),
    availability_updated_by: session.user.id,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'host@parkbnb.in',
    action: isActive ? 'SPACE_ACTIVATED_BY_HOST' : 'SPACE_PAUSED_BY_HOST',
    category: 'space',
    target_id: spaceId,
    target_name: space.title,
    details: `Host set space visibility to ${isActive ? 'Active (Open for bookings)' : 'Paused (Maintenance mode)'}.`,
  });

  revalidatePath('/host/spaces');
  revalidatePath('/admin/listings');
  revalidatePath('/search', 'page');
  revalidatePath('/search', 'layout');
  revalidatePath('/(marketplace)/search', 'page');
  revalidatePath('/', 'page');
  revalidatePath('/', 'layout');

  repository.invalidateMetricsCache();
  realtimeBus.emit({
    domain: 'space',
    action: isActive ? 'host_space_opened' : 'host_space_paused',
    entityId: spaceId,
    spaceId,
    providerId: space.provider_id,
    isPublic: true,
  });

  return { success: true, space: updated };
}

export async function hostDeleteSpaceAction(spaceId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  const space = store.getSpaceById(spaceId);
  if (!space) {
    return { error: 'Parking space not found.' };
  }

  if (space.provider_id !== session.user.id && session.role !== 'admin') {
    return { error: 'Unauthorized to delete this space.' };
  }

  // Check if any active/confirmed bookings exist on this space
  const bookings = store.getAllBookings().filter(
    b => b.space_id === spaceId && (b.status === 'confirmed' || b.status === 'active' || b.status === 'hold_pending')
  );

  if (bookings.length > 0) {
    return {
      error: `Cannot delete space with ${bookings.length} upcoming or active reservation(s). Complete or resolve all bookings first.`,
    };
  }

  store.deleteSpace(spaceId);

  try {
    await repository.deleteParkingSpace(spaceId);
  } catch (err: any) {
    console.error('[Space Action] Failed to delete space from database:', err);
    return { error: err?.message || 'Failed to delete parking space from database.' };
  }

  store.recordAuditLog({
    operator_email: session.profile?.email || 'host@parkbnb.in',
    action: 'SPACE_DELETED_BY_HOST',
    category: 'space',
    target_id: spaceId,
    target_name: space.title,
    details: `Host deleted space ${space.identifier} (${space.title}).`,
  });

  revalidatePath('/host/spaces');
  revalidatePath('/admin/listings');
  revalidatePath('/search', 'page');
  revalidatePath('/search', 'layout');
  revalidatePath('/(marketplace)/search', 'page');
  revalidatePath('/', 'page');
  revalidatePath('/', 'layout');

  return { success: true };
}

export async function resubmitSpaceForReviewAction(spaceId: string) {
  const session = await getServerSession();
  if (!session.isAuthenticated || !session.user) {
    return { error: 'Authentication required.' };
  }
  const maintBlock = await ensureServiceNotInMaintenance(session.role);
  if (maintBlock) return { error: maintBlock.error };

  const store = getLocalStore();
  const space = (await repository.getSpaceById(spaceId)) || store.getSpaceById(spaceId);
  if (!space || space.provider_id !== session.user.id) {
    return { error: 'Space not found or unauthorized.' };
  }

  try {
    await repository.updateParkingSpace(spaceId, {
      status: 'submitted',
      is_active: false,
      rejection_reason: null,
    });
  } catch (err: any) {
    console.error('[Space Action] Failed to resubmit space:', err);
    return { error: err?.message || 'Failed to resubmit space for review.' };
  }

  store.updateSpace(spaceId, {
    status: 'submitted',
    is_active: false,
    rejection_reason: null,
  });

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'host@parkbnb.in',
    action: 'SPACE_RESUBMITTED_BY_HOST',
    category: 'space',
    target_id: spaceId,
    target_name: space.title,
    details: `Host resubmitted "${space.title}" (${space.identifier}) for admin verification.`,
  });

  realtimeBus.emit({
    domain: 'space',
    action: 'space_resubmitted',
    spaceId,
    providerId: session.user.id,
  });

  revalidatePath('/host/spaces');
  revalidatePath(`/host/spaces/${spaceId}`);
  revalidatePath('/host');
  revalidatePath('/admin/verifications');
  revalidatePath('/admin');

  return { success: true };
}
