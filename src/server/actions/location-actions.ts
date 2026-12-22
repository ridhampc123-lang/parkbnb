'use server';

import { revalidatePath } from 'next/cache';
import { getServerSession } from '@/lib/auth/session';
import { hasPermission, isStaffRole } from '@/lib/auth/rbac';
import { locationRepo } from '@/lib/location/location-repository';
import { repository } from '@/lib/db/supabase-repository';
import { realtimeBus } from '@/lib/realtime/event-bus';

function isAuthorizedLocationAdmin(session: Awaited<ReturnType<typeof getServerSession>>): boolean {
  if (!session.isAuthenticated) return false;
  if (!isStaffRole(session.role)) return false;
  return (
    hasPermission(session, 'admin:full_access') ||
    hasPermission(session, 'operations:manage_spaces') ||
    hasPermission(session, 'super_admin:all')
  );
}

function revalidateLocationDependentPaths() {
  revalidatePath('/admin/locations');
  revalidatePath('/admin/listings');
  revalidatePath('/admin');
  revalidatePath('/search', 'page');
  revalidatePath('/search', 'layout');
  revalidatePath('/', 'page');
  revalidatePath('/', 'layout');
  revalidatePath('/host/spaces/new');
}

export async function adminCreateStateAction(params: {
  name: string;
  code: string;
  countryId?: string;
  isActive?: boolean;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLocationAdmin(session)) {
    return { error: 'Forbidden: Staff authorization required to manage states.' };
  }

  const res = await locationRepo.createState(params);
  if (res.error) return { error: res.error };

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'LOCATION_STATE_CREATED',
    category: 'system',
    target_id: res.state!.id,
    target_name: `${res.state!.name} (${res.state!.code})`,
    details: `Staff created state ${res.state!.name} (${res.state!.code}) [Active: ${res.state!.is_active}].`,
  });

  revalidateLocationDependentPaths();
  realtimeBus.emit({
    domain: 'location',
    action: 'STATE_CREATED',
    entityId: res.state!.id,
    isPublic: true,
  });
  return { success: true, state: res.state };
}

export async function adminUpdateStateAction(params: {
  stateId: string;
  name?: string;
  code?: string;
  is_active?: boolean;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLocationAdmin(session)) {
    return { error: 'Forbidden: Staff authorization required to edit states.' };
  }

  const res = await locationRepo.updateState(params.stateId, {
    name: params.name,
    code: params.code,
    is_active: params.is_active,
  });
  if (res.error) return { error: res.error };

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'LOCATION_STATE_UPDATED',
    category: 'system',
    target_id: params.stateId,
    target_name: res.state!.name,
    details: `Staff updated state ${res.state!.name} [Active: ${res.state!.is_active}].`,
  });

  revalidateLocationDependentPaths();
  realtimeBus.emit({
    domain: 'location',
    action: 'STATE_UPDATED',
    entityId: params.stateId,
    isPublic: true,
  });
  return { success: true, state: res.state };
}

export async function adminCreateCityAction(params: {
  stateId?: string;
  stateName?: string;
  name: string;
  code?: string;
  latitude?: number;
  longitude?: number;
  isActive?: boolean;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLocationAdmin(session)) {
    return { error: 'Forbidden: Staff authorization required to add cities.' };
  }

  const res = await locationRepo.createCity(params);
  if (res.error) return { error: res.error };

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'LOCATION_CITY_CREATED',
    category: 'system',
    target_id: res.city!.id,
    target_name: `${res.city!.name}, ${res.city!.stateName}`,
    details: `Staff added city ${res.city!.name} under ${res.city!.stateName} [Active: ${res.city!.is_active}].`,
  });

  revalidateLocationDependentPaths();
  realtimeBus.emit({
    domain: 'location',
    action: 'CITY_CREATED',
    entityId: res.city!.id,
    isPublic: true,
  });
  return { success: true, city: res.city };
}

export async function adminUpdateCityAction(params: {
  cityId: string;
  name?: string;
  stateId?: string;
  code?: string;
  latitude?: number;
  longitude?: number;
  is_active?: boolean;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLocationAdmin(session)) {
    return { error: 'Forbidden: Staff authorization required to edit cities.' };
  }

  const res = await locationRepo.updateCity(params.cityId, {
    name: params.name,
    stateId: params.stateId,
    code: params.code,
    latitude: params.latitude,
    longitude: params.longitude,
    is_active: params.is_active,
  });
  if (res.error) return { error: res.error };

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: params.is_active === false ? 'LOCATION_CITY_DEACTIVATED' : 'LOCATION_CITY_UPDATED',
    category: 'system',
    target_id: params.cityId,
    target_name: `${res.city!.name}, ${res.city!.stateName}`,
    details: `Staff updated city ${res.city!.name} (${res.city!.stateName}) [Active: ${res.city!.is_active}].`,
  });

  revalidateLocationDependentPaths();
  realtimeBus.emit({
    domain: 'location',
    action: 'CITY_UPDATED',
    entityId: params.cityId,
    isPublic: true,
  });
  return { success: true, city: res.city };
}

export async function adminGetCityDependenciesAction(cityId: string) {
  const session = await getServerSession();
  if (!isAuthorizedLocationAdmin(session)) {
    return { error: 'Forbidden: Staff authorization required.' };
  }

  const deps = await locationRepo.getCityDependencies(cityId);
  return { success: true, ...deps };
}

export async function adminDeleteCityAction(cityId: string) {
  const session = await getServerSession();
  if (!isAuthorizedLocationAdmin(session)) {
    return { error: 'Forbidden: Staff authorization required to remove cities.' };
  }

  const deps = await locationRepo.getCityDependencies(cityId);
  const res = await locationRepo.deleteCity(cityId);
  if (res.error) return { error: res.error };

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'LOCATION_CITY_DELETED',
    category: 'system',
    target_id: cityId,
    target_name: deps.city?.name || cityId,
    details: `Staff permanently deleted city "${deps.city?.name || cityId}" after confirming zero listing/booking dependencies.`,
  });

  revalidateLocationDependentPaths();
  realtimeBus.emit({
    domain: 'location',
    action: 'CITY_DELETED',
    entityId: cityId,
    isPublic: true,
  });
  return { success: true };
}

export async function adminCreateLocalityAction(params: {
  cityId: string;
  name: string;
  postalCode?: string;
  latitude?: number;
  longitude?: number;
  isActive?: boolean;
}) {
  const session = await getServerSession();
  if (!isAuthorizedLocationAdmin(session)) {
    return { error: 'Forbidden: Staff authorization required to manage localities.' };
  }

  const res = await locationRepo.createLocality(params);
  if (res.error) return { error: res.error };

  await repository.recordAuditLog({
    operator_email: session.profile?.email || 'admin@parkbnb.in',
    action: 'LOCATION_LOCALITY_CREATED',
    category: 'system',
    target_id: res.locality!.id,
    target_name: res.locality!.name,
    details: `Staff created locality "${res.locality!.name}" in city ${params.cityId}.`,
  });

  revalidateLocationDependentPaths();
  realtimeBus.emit({
    domain: 'location',
    action: 'LOCALITY_CREATED',
    entityId: res.locality!.id,
    isPublic: true,
  });
  return { success: true, locality: res.locality };
}
