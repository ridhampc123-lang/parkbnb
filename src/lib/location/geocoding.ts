import { City } from '@/types/database';
import { calculateDistanceKm } from '@/lib/geo/distance';

export interface ReverseGeocodeResult {
  success: boolean;
  latitude: number;
  longitude: number;
  city?: string;
  state?: string;
  district?: string;
  locality?: string;
  formattedAddress?: string;
  source: 'google' | 'osm' | 'nearest_city' | 'failed';
  matchedCity?: City;
  isSupportedCity: boolean;
  distanceToCityKm?: number;
  error?: string;
}

/**
 * Finds the nearest active city from a coordinate pair using Haversine distance.
 */
export function matchNearestActiveCity(
  lat: number,
  lng: number,
  activeCities: City[],
  maxRadiusKm = 45
): { city: City; distanceKm: number } | null {
  if (!activeCities || activeCities.length === 0) return null;

  let nearest: City | null = null;
  let minDistance = Infinity;

  for (const city of activeCities) {
    if (!city.latitude || !city.longitude) continue;
    const d = calculateDistanceKm(lat, lng, city.latitude, city.longitude);
    if (d < minDistance) {
      minDistance = d;
      nearest = city;
    }
  }

  if (nearest && minDistance <= maxRadiusKm) {
    return { city: nearest, distanceKm: minDistance };
  }

  return null;
}

/**
 * Resolves physical GPS coordinates into city, state and locality.
 * Cascades from Google Geocoding (if key provided) -> OpenStreetMap Nominatim -> Database Nearest City fallback.
 */
export async function reverseGeocodeCoordinates(
  lat: number,
  lng: number,
  activeCities: City[]
): Promise<ReverseGeocodeResult> {
  if (typeof lat !== 'number' || typeof lng !== 'number' || isNaN(lat) || isNaN(lng)) {
    return {
      success: false,
      latitude: lat,
      longitude: lng,
      isSupportedCity: false,
      source: 'failed',
      error: 'Invalid coordinates provided.',
    };
  }

  const googleApiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || process.env.GOOGLE_MAPS_API_KEY;

  // 1. Try Google Maps Geocoding if API key is configured
  if (googleApiKey && googleApiKey.trim().length > 0) {
    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${googleApiKey}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        const data = await res.json();
        if (data.status === 'OK' && Array.isArray(data.results) && data.results.length > 0) {
          const result = data.results[0];
          let city = '';
          let state = '';
          let locality = '';
          let district = '';

          for (const comp of result.address_components) {
            const types = comp.types as string[];
            if (types.includes('locality')) {
              city = comp.long_name;
            } else if (types.includes('administrative_area_level_2')) {
              district = comp.long_name;
            } else if (types.includes('administrative_area_level_1')) {
              state = comp.long_name;
            } else if (types.includes('sublocality') || types.includes('neighborhood')) {
              locality = comp.long_name;
            }
          }

          const resolvedCityName = city || district;
          const matched = matchCityByNameOrProximity(resolvedCityName, lat, lng, activeCities);

          return {
            success: true,
            latitude: lat,
            longitude: lng,
            city: resolvedCityName,
            state,
            district,
            locality,
            formattedAddress: result.formatted_address,
            source: 'google',
            matchedCity: matched?.city,
            isSupportedCity: Boolean(matched?.city && matched.city.is_active),
            distanceToCityKm: matched?.distanceKm,
          };
        }
      }
    } catch (err) {
      console.warn('[Geocoding] Google Geocode lookup deferred:', err);
    }
  }

  // 2. Try OpenStreetMap Nominatim reverse geocoding
  try {
    const osmUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`;
    const res = await fetch(osmUrl, {
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'ParkBnB-India-LocationServices/1.0 (ops@parkbnb.in)',
      },
      signal: AbortSignal.timeout(4000),
    });

    if (res.ok) {
      const data = await res.json();
      if (data && data.address) {
        const addr = data.address;
        const city = addr.city || addr.town || addr.municipality || addr.county || addr.state_district || '';
        const state = addr.state || '';
        const locality = addr.suburb || addr.neighbourhood || addr.residential || '';
        const district = addr.state_district || addr.county || '';

        const matched = matchCityByNameOrProximity(city, lat, lng, activeCities);

        return {
          success: true,
          latitude: lat,
          longitude: lng,
          city,
          state,
          district,
          locality,
          formattedAddress: data.display_name,
          source: 'osm',
          matchedCity: matched?.city,
          isSupportedCity: Boolean(matched?.city && matched.city.is_active),
          distanceToCityKm: matched?.distanceKm,
        };
      }
    }
  } catch (err) {
    console.warn('[Geocoding] OSM Geocode lookup deferred:', err);
  }

  // 3. Mathematical Nearest-City Fallback within Metropolitan Radius (45 km)
  const nearest = matchNearestActiveCity(lat, lng, activeCities, 45);
  if (nearest) {
    return {
      success: true,
      latitude: lat,
      longitude: lng,
      city: nearest.city.name,
      state: nearest.city.state?.name || 'Gujarat',
      locality: nearest.city.name,
      source: 'nearest_city',
      matchedCity: nearest.city,
      isSupportedCity: nearest.city.is_active,
      distanceToCityKm: nearest.distanceKm,
    };
  }

  return {
    success: false,
    latitude: lat,
    longitude: lng,
    isSupportedCity: false,
    source: 'failed',
    error: 'Coordinates could not be mapped to an active Indian parking corridor.',
  };
}

/**
 * Matches a detected city name against active database cities, falling back to spatial proximity.
 */
function matchCityByNameOrProximity(
  cityName: string,
  lat: number,
  lng: number,
  activeCities: City[]
): { city: City; distanceKm: number } | null {
  if (!activeCities || activeCities.length === 0) return null;

  const cleanName = cityName.trim().toLowerCase();

  // 1. Direct name match
  const direct = activeCities.find(
    (c) => c.name.toLowerCase() === cleanName || cleanName.includes(c.name.toLowerCase()) || c.name.toLowerCase().includes(cleanName)
  );

  if (direct) {
    const d = calculateDistanceKm(lat, lng, direct.latitude, direct.longitude);
    return { city: direct, distanceKm: d };
  }

  // 2. Spatial proximity fallback within 40 km
  return matchNearestActiveCity(lat, lng, activeCities, 40);
}
