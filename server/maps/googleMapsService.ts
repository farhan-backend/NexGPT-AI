import { GoogleGenAI, Type } from '@google/genai';
import { NEXGPT_AI_MODEL } from '../ai/modelConfig.ts';

export const GMP_SOLUTION_ATTRIBUTION_ID = 'gmp_mcp_codeassist_v1_aistudio';

export type MapTravelMode = 'DRIVE' | 'WALK' | 'BICYCLE';

export interface UserLocationPoint {
  lat: number;
  lng: number;
  accuracy?: number;
}

export interface MapPlaceItem {
  placeId: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  rating?: number;
  userRatingCount?: number;
  openNow?: boolean;
  weekdayDescriptions?: string[];
  phoneNumber?: string;
  websiteUri?: string;
  googleMapsUri?: string;
  primaryType?: string;
  distanceMeters?: number;
  distanceText?: string;
}

export interface MapRouteLegStep {
  instruction: string;
  maneuver?: string;
  distanceMeters: number;
  distanceText: string;
  durationText: string;
}

export interface MapRouteLeg {
  startAddress?: string;
  endAddress?: string;
  distanceMeters: number;
  distanceText: string;
  durationText: string;
  steps: MapRouteLegStep[];
}

export interface MapRouteOption {
  routeIndex: number;
  label: string;
  travelMode: MapTravelMode;
  distanceMeters: number;
  distanceText: string;
  durationSeconds: number;
  durationText: string;
  durationUnavailable?: boolean;
  isEstimatedDuration?: boolean;
  durationSource?: 'google_routes' | 'estimated_from_speed';
  assumedSpeedKmh?: number;
  fallbackFromMode?: 'WALK' | 'DRIVE';
  isBicycleSafeRoute?: boolean;
  notice?: string;
  encodedPolyline: string;
  optimizedWaypointOrder?: number[];
  warnings?: string[];
  legs: MapRouteLeg[];
}

export interface MapStopPoint {
  label: string;
  address?: string;
  lat: number;
  lng: number;
  role: 'origin' | 'waypoint' | 'destination' | 'user';
}

export interface MapDataPayload {
  kind: 'location' | 'places' | 'route';
  title: string;
  subtitle?: string;
  center: { lat: number; lng: number };
  zoom: number;
  userLocation?: UserLocationPoint;
  travelMode?: MapTravelMode;
  isEstimatedDuration?: boolean;
  durationSource?: 'google_routes' | 'estimated_from_speed';
  assumedSpeedKmh?: number;
  fallbackFromMode?: 'WALK' | 'DRIVE';
  isBicycleSafeRoute?: boolean;
  notice?: string;
  places?: MapPlaceItem[];
  stops?: MapStopPoint[];
  routes?: MapRouteOption[];
  selectedRouteIndex?: number;
  openInGoogleMapsUrl: string;
  queryMeta?: {
    originInput?: string;
    destinationInput?: string;
    waypointInputs?: string[];
    optimizeWaypoints?: boolean;
  };
}

export type MapsErrorCode =
  | 'GMP_NOT_CONFIGURED'
  | 'GMP_QUOTA_EXCEEDED'
  | 'GMP_FORBIDDEN'
  | 'GMP_VALIDATION'
  | 'GMP_TIMEOUT'
  | 'GMP_NOT_FOUND'
  | 'GMP_UPSTREAM';

export class MapsApiError extends Error {
  public readonly code: MapsErrorCode;
  public readonly statusCode: number;

  constructor(code: MapsErrorCode, message: string, statusCode = 502) {
    super(message);
    this.name = 'MapsApiError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function getGoogleMapsApiKey(): string | undefined {
  const candidates = [process.env.GOOGLE_MAPS_API_KEY, process.env.VITE_GOOGLE_MAPS_API_KEY];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && trimmed !== 'MY_GOOGLE_MAPS_API_KEY') {
      return trimmed;
    }
  }
  return undefined;
}

export function isGoogleMapsConfigured(): boolean {
  return Boolean(getGoogleMapsApiKey());
}

export function getClientMapsConfig(): { configured: boolean; mapsJsApiKey: string } {
  const key = process.env.VITE_GOOGLE_MAPS_API_KEY?.trim() || getGoogleMapsApiKey() || '';
  return {
    configured: Boolean(key),
    mapsJsApiKey: key,
  };
}

export const DEFAULT_CYCLING_AVG_SPEED_KMH = 20;

export function getAssumedCyclingSpeedKmh(): number {
  const raw = process.env.CYCLING_AVG_SPEED_KMH?.trim();
  if (!raw) return DEFAULT_CYCLING_AVG_SPEED_KMH;
  const parsed = Number.parseFloat(raw);
  if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 45) {
    return parsed;
  }
  return DEFAULT_CYCLING_AVG_SPEED_KMH;
}

function getRequiredMapsApiKey(): string {
  const key = getGoogleMapsApiKey();
  if (!key) {
    throw new MapsApiError(
      'GMP_NOT_CONFIGURED',
      'Google Maps integration is not configured yet.',
      503
    );
  }
  return key;
}

function formatDistanceMeters(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters < 1000) return `${Math.round(meters)} m`;
  const km = meters / 1000;
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Duration unavailable';
  const totalMin = Math.max(1, Math.round(seconds / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`;
}

function formatModeLabel(mode: MapTravelMode): string {
  return mode === 'BICYCLE' ? 'CYCLE' : mode;
}

export function parseGoogleDurationSeconds(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return 0;
    const secMatch = trimmed.match(/^(\d+(?:\.\d+)?)s$/i) || trimmed.match(/^(\d+(?:\.\d+)?)$/);
    if (!secMatch) return 0;
    const val = Number.parseFloat(secMatch[1]);
    return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
  }
  if (raw && typeof raw === 'object') {
    const obj = raw as { seconds?: unknown; nanos?: unknown };
    const secs = parseGoogleDurationSeconds(obj.seconds);
    const nanos = typeof obj.nanos === 'number' && Number.isFinite(obj.nanos) ? obj.nanos / 1e9 : 0;
    const total = secs + nanos;
    return Number.isFinite(total) && total > 0 ? Math.round(total) : 0;
  }
  return 0;
}

export function haversineDistanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return Math.round(2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
}

function createMapsAbortSignal(externalSignal?: AbortSignal, timeoutMs = 12_000): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('MAPS_TIMEOUT')), timeoutMs);
  const onExternalAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function parseUpstreamGoogleError(bodyText: string): { status?: string; message?: string } {
  try {
    const parsed = JSON.parse(bodyText) as {
      error?: { status?: string; message?: string };
      status?: string;
      error_message?: string;
    };
    return {
      status: parsed?.error?.status || parsed?.status,
      message: parsed?.error?.message || parsed?.error_message,
    };
  } catch {
    return {};
  }
}

function mapUpstreamMapsHttpError(status: number, bodyText: string): MapsApiError {
  const parsedErr = parseUpstreamGoogleError(bodyText);
  const errStatus = (parsedErr.status || '').toUpperCase();
  const errMessage = parsedErr.message || '';
  const lower = `${errStatus} ${errMessage} ${bodyText}`.toLowerCase();

  if (
    status === 429 ||
    errStatus === 'RESOURCE_EXHAUSTED' ||
    lower.includes('resource_exhausted') ||
    lower.includes('over_query_limit') ||
    lower.includes('quota')
  ) {
    return new MapsApiError(
      'GMP_QUOTA_EXCEEDED',
      'Google Maps API quota has been temporarily exceeded. Please try again shortly or check your project quota.',
      429
    );
  }
  if (
    status === 401 ||
    status === 403 ||
    errStatus === 'PERMISSION_DENIED' ||
    errStatus === 'UNAUTHENTICATED' ||
    lower.includes('request_denied')
  ) {
    return new MapsApiError(
      'GMP_FORBIDDEN',
      'Google Maps API request was denied. Check Google Maps API key permissions, billing, or enabled APIs.',
      403
    );
  }
  if (status === 504 || errStatus === 'DEADLINE_EXCEEDED' || lower.includes('deadline_exceeded')) {
    return new MapsApiError(
      'GMP_TIMEOUT',
      'Google Maps routing request timed out. Please try again.',
      504
    );
  }
  if (status === 404 || errStatus === 'NOT_FOUND') {
    return new MapsApiError(
      'GMP_NOT_FOUND',
      errMessage || 'Requested route or location could not be found on Google Maps.',
      404
    );
  }
  if (
    status === 400 ||
    errStatus === 'INVALID_ARGUMENT' ||
    lower.includes('invalid_argument') ||
    lower.includes('invalid_request')
  ) {
    return new MapsApiError(
      'GMP_VALIDATION',
      errMessage || 'Invalid location or route parameters were supplied to Google Maps.',
      400
    );
  }
  if (status === 503 || errStatus === 'UNAVAILABLE') {
    return new MapsApiError(
      'GMP_UPSTREAM',
      'Google Maps service is temporarily unavailable. Please retry in a moment.',
      503
    );
  }
  return new MapsApiError(
    'GMP_UPSTREAM',
    `Google Maps service returned HTTP ${status}.`,
    502
  );
}

export async function geocodePlace(params: {
  query: string;
  signal?: AbortSignal;
}): Promise<{ lat: number; lng: number; formattedAddress: string; placeId?: string } | null> {
  const apiKey = getRequiredMapsApiKey();
  const trimmed = params.query.trim();
  if (!trimmed) return null;

  const { signal, cleanup } = createMapsAbortSignal(params.signal, 10_000);
  try {
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
    url.searchParams.set('address', trimmed);
    url.searchParams.set('key', apiKey);

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ATTRIBUTION_ID,
      },
      signal,
    });

    const data = (await response.json()) as {
      status?: string;
      error_message?: string;
      results?: Array<{
        formatted_address?: string;
        place_id?: string;
        geometry?: { location?: { lat?: number; lng?: number } };
      }>;
    };

    if (!response.ok) {
      throw mapUpstreamMapsHttpError(response.status, data.error_message || response.statusText);
    }
    if (data.status === 'OVER_QUERY_LIMIT' || data.status === 'OVER_DAILY_LIMIT') {
      throw new MapsApiError(
        'GMP_QUOTA_EXCEEDED',
        data.error_message || 'Google Maps Geocoding quota exceeded.',
        429
      );
    }
    if (data.status === 'REQUEST_DENIED') {
      throw new MapsApiError(
        'GMP_FORBIDDEN',
        data.error_message || 'Google Maps Geocoding API request denied.',
        403
      );
    }
    if (data.status === 'ZERO_RESULTS' || !Array.isArray(data.results) || data.results.length === 0) {
      return null;
    }

    const top = data.results[0];
    const lat = top.geometry?.location?.lat;
    const lng = top.geometry?.location?.lng;
    if (typeof lat !== 'number' || typeof lng !== 'number') return null;

    return {
      lat,
      lng,
      formattedAddress: top.formatted_address || trimmed,
      placeId: top.place_id,
    };
  } catch (err) {
    if (err instanceof MapsApiError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new MapsApiError('GMP_TIMEOUT', 'Google Maps location lookup timed out.', 504);
    }
    throw new MapsApiError('GMP_UPSTREAM', 'Failed to reach Google Maps Geocoding service.', 502);
  } finally {
    cleanup();
  }
}

export async function reverseGeocodeCoords(params: {
  lat: number;
  lng: number;
  signal?: AbortSignal;
}): Promise<{
  formattedAddress: string;
  city?: string;
  region?: string;
  country?: string;
  placeId?: string;
}> {
  const apiKey = getRequiredMapsApiKey();
  const { signal, cleanup } = createMapsAbortSignal(params.signal, 10_000);

  try {
    const url = new URL('https://maps.googleapis.com/maps/api/geocode/json');
    url.searchParams.set('latlng', `${params.lat},${params.lng}`);
    url.searchParams.set('key', apiKey);

    const response = await fetch(url.toString(), {
      method: 'GET',
      headers: {
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ATTRIBUTION_ID,
      },
      signal,
    });

    const data = (await response.json()) as {
      status?: string;
      error_message?: string;
      results?: Array<{
        formatted_address?: string;
        place_id?: string;
        address_components?: Array<{
          long_name?: string;
          types?: string[];
        }>;
      }>;
    };

    if (!response.ok) {
      throw mapUpstreamMapsHttpError(response.status, data.error_message || response.statusText);
    }
    if (data.status === 'OVER_QUERY_LIMIT' || data.status === 'OVER_DAILY_LIMIT') {
      throw new MapsApiError(
        'GMP_QUOTA_EXCEEDED',
        data.error_message || 'Google Maps Reverse Geocoding quota exceeded.',
        429
      );
    }
    if (data.status === 'REQUEST_DENIED') {
      throw new MapsApiError(
        'GMP_FORBIDDEN',
        data.error_message || 'Google Maps Geocoding API request denied.',
        403
      );
    }

    const first = data.results?.[0];
    const components = first?.address_components || [];
    const pickComponent = (types: string[]) =>
      components.find((c) => Array.isArray(c.types) && types.some((t) => c.types!.includes(t)))
        ?.long_name;

    return {
      formattedAddress:
        first?.formatted_address || `${params.lat.toFixed(5)}, ${params.lng.toFixed(5)}`,
      city: pickComponent(['locality', 'sublocality_level_1', 'administrative_area_level_2']),
      region: pickComponent(['administrative_area_level_1']),
      country: pickComponent(['country']),
      placeId: first?.place_id,
    };
  } catch (err) {
    if (err instanceof MapsApiError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new MapsApiError('GMP_TIMEOUT', 'Location address lookup timed out.', 504);
    }
    throw new MapsApiError('GMP_UPSTREAM', 'Failed to reverse geocode coordinates.', 502);
  } finally {
    cleanup();
  }
}

interface RawPlacesNewPlace {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  rating?: number;
  userRatingCount?: number;
  regularOpeningHours?: {
    openNow?: boolean;
    weekdayDescriptions?: string[];
  };
  nationalPhoneNumber?: string;
  internationalPhoneNumber?: string;
  websiteUri?: string;
  googleMapsUri?: string;
  primaryTypeDisplayName?: { text?: string };
}

const PLACES_FIELD_MASK = [
  'places.id',
  'places.displayName',
  'places.formattedAddress',
  'places.location',
  'places.rating',
  'places.userRatingCount',
  'places.regularOpeningHours.openNow',
  'places.regularOpeningHours.weekdayDescriptions',
  'places.nationalPhoneNumber',
  'places.internationalPhoneNumber',
  'places.websiteUri',
  'places.googleMapsUri',
  'places.primaryTypeDisplayName',
].join(',');

export async function searchPlaces(params: {
  query: string;
  userLocation?: UserLocationPoint;
  radiusMeters?: number;
  openNow?: boolean;
  minRating?: number;
  maxResults?: number;
  signal?: AbortSignal;
}): Promise<{ places: MapPlaceItem[]; center: { lat: number; lng: number } }> {
  const apiKey = getRequiredMapsApiKey();
  const trimmedQuery = params.query.trim();
  const maxResultCount = Math.min(10, Math.max(1, params.maxResults ?? 8));
  const radius = Math.min(50_000, Math.max(500, params.radiusMeters ?? 15_000));

  const isGenericNearbyOnly =
    Boolean(params.userLocation) &&
    /^(?:nearby\s+places?|places?\s+near\s+me|what(?:'s| is)\s+nearby|around\s+me)$/i.test(
      trimmedQuery
    );

  const { signal, cleanup } = createMapsAbortSignal(params.signal, 12_000);
  try {
    let endpoint = 'https://places.googleapis.com/v1/places:searchText';
    let requestBody: Record<string, unknown>;

    if (isGenericNearbyOnly && params.userLocation) {
      endpoint = 'https://places.googleapis.com/v1/places:searchNearby';
      requestBody = {
        maxResultCount,
        rankPreference: 'DISTANCE',
        locationRestriction: {
          circle: {
            center: {
              latitude: params.userLocation.lat,
              longitude: params.userLocation.lng,
            },
            radius,
          },
        },
      };
    } else {
      requestBody = {
        textQuery: trimmedQuery || 'popular places',
        maxResultCount,
        ...(params.openNow === true ? { openNow: true } : {}),
        ...(typeof params.minRating === 'number' && params.minRating >= 0 && params.minRating <= 5
          ? { minRating: params.minRating }
          : {}),
        ...(params.userLocation
          ? {
              locationBias: {
                circle: {
                  center: {
                    latitude: params.userLocation.lat,
                    longitude: params.userLocation.lng,
                  },
                  radius,
                },
              },
            }
          : {}),
      };
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': PLACES_FIELD_MASK,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ATTRIBUTION_ID,
      },
      body: JSON.stringify(requestBody),
      signal,
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw mapUpstreamMapsHttpError(response.status, rawText);
    }

    const parsed = JSON.parse(rawText) as { places?: RawPlacesNewPlace[] };
    const rawPlaces = Array.isArray(parsed.places) ? parsed.places : [];

    const places: MapPlaceItem[] = rawPlaces
      .filter((p) => typeof p.location?.latitude === 'number' && typeof p.location?.longitude === 'number')
      .map((p, idx) => {
        const lat = p.location!.latitude!;
        const lng = p.location!.longitude!;
        const dist = params.userLocation
          ? haversineDistanceMeters(params.userLocation, { lat, lng })
          : undefined;

        return {
          placeId: p.id || `place_${idx}`,
          name: p.displayName?.text || 'Unnamed Place',
          address: p.formattedAddress || 'Address unavailable',
          lat,
          lng,
          rating: typeof p.rating === 'number' ? p.rating : undefined,
          userRatingCount: typeof p.userRatingCount === 'number' ? p.userRatingCount : undefined,
          openNow:
            typeof p.regularOpeningHours?.openNow === 'boolean'
              ? p.regularOpeningHours.openNow
              : undefined,
          weekdayDescriptions: Array.isArray(p.regularOpeningHours?.weekdayDescriptions)
            ? p.regularOpeningHours!.weekdayDescriptions.slice(0, 7)
            : undefined,
          phoneNumber: p.nationalPhoneNumber || p.internationalPhoneNumber || undefined,
          websiteUri: p.websiteUri || undefined,
          googleMapsUri:
            p.googleMapsUri ||
            `https://www.google.com/maps/search/?api=1&query=${lat},${lng}${
              p.id ? `&query_place_id=${encodeURIComponent(p.id)}` : ''
            }`,
          primaryType: p.primaryTypeDisplayName?.text || undefined,
          distanceMeters: dist,
          distanceText: typeof dist === 'number' ? formatDistanceMeters(dist) : undefined,
        };
      });

    const center = params.userLocation
      ? { lat: params.userLocation.lat, lng: params.userLocation.lng }
      : places.length > 0
      ? { lat: places[0].lat, lng: places[0].lng }
      : { lat: 20.5937, lng: 78.9629 };

    return { places, center };
  } catch (err) {
    if (err instanceof MapsApiError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      throw new MapsApiError('GMP_TIMEOUT', 'Google Places search timed out.', 504);
    }
    throw new MapsApiError('GMP_UPSTREAM', 'Failed to search places via Google Maps.', 502);
  } finally {
    cleanup();
  }
}

function buildGoogleMapsDirUrl(params: {
  origin: MapStopPoint;
  destination: MapStopPoint;
  waypoints?: MapStopPoint[];
  travelMode: MapTravelMode;
}): string {
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  url.searchParams.set('origin', `${params.origin.lat},${params.origin.lng}`);
  url.searchParams.set('destination', `${params.destination.lat},${params.destination.lng}`);
  if (params.waypoints && params.waypoints.length > 0) {
    url.searchParams.set(
      'waypoints',
      params.waypoints.map((w) => `${w.lat},${w.lng}`).join('|')
    );
  }
  const modeParam =
    params.travelMode === 'WALK'
      ? 'walking'
      : params.travelMode === 'BICYCLE'
      ? 'bicycling'
      : 'driving';
  url.searchParams.set('travelmode', modeParam);
  return url.toString();
}

async function resolveRouteLocationInput(params: {
  input: string;
  role: MapStopPoint['role'];
  userLocation?: UserLocationPoint;
  signal?: AbortSignal;
}): Promise<MapStopPoint> {
  const trimmed = params.input.trim();
  const isCurrentLocPhrase =
    /^(?:my\s+(?:current\s+)?location|current\s+location|here)$/i.test(trimmed);

  if (isCurrentLocPhrase) {
    if (!params.userLocation) {
      throw new MapsApiError(
        'GMP_VALIDATION',
        'Location access is required to route from your current location.',
        400
      );
    }
    const rev = await reverseGeocodeCoords({
      lat: params.userLocation.lat,
      lng: params.userLocation.lng,
      signal: params.signal,
    }).catch(() => ({
      formattedAddress: 'Current Location',
    }));
    return {
      label: 'My Location',
      address: rev.formattedAddress,
      lat: params.userLocation.lat,
      lng: params.userLocation.lng,
      role: params.role,
    };
  }

  // Check if user passed raw lat,lng coordinates
  const coordMatch = trimmed.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const lat = Number.parseFloat(coordMatch[1]);
    const lng = Number.parseFloat(coordMatch[2]);
    if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return {
        label: trimmed,
        lat,
        lng,
        role: params.role,
      };
    }
  }

  const geocoded = await geocodePlace({ query: trimmed, signal: params.signal });
  if (!geocoded) {
    throw new MapsApiError(
      'GMP_NOT_FOUND',
      `Could not find the location "${trimmed}" on Google Maps. Please provide a clearer city or address.`,
      404
    );
  }
  return {
    label: trimmed,
    address: geocoded.formattedAddress,
    lat: geocoded.lat,
    lng: geocoded.lng,
    role: params.role,
  };
}

const ROUTES_FIELD_MASK = [
  'routes.duration',
  'routes.staticDuration',
  'routes.distanceMeters',
  'routes.polyline.encodedPolyline',
  'routes.routeLabels',
  'routes.warnings',
  'routes.optimizedIntermediateWaypointIndex',
  'routes.legs.duration',
  'routes.legs.staticDuration',
  'routes.legs.distanceMeters',
  'routes.legs.startLocation',
  'routes.legs.endLocation',
  'routes.legs.steps.navigationInstruction',
  'routes.legs.steps.distanceMeters',
  'routes.legs.steps.staticDuration',
].join(',');

interface RawRoutesApiStep {
  navigationInstruction?: {
    instructions?: string;
    maneuver?: string;
  };
  distanceMeters?: number;
  staticDuration?: unknown;
}

interface RawRoutesApiLeg {
  duration?: unknown;
  staticDuration?: unknown;
  distanceMeters?: number;
  steps?: RawRoutesApiStep[];
}

interface RawRoutesApiRoute {
  duration?: unknown;
  staticDuration?: unknown;
  distanceMeters?: number;
  polyline?: { encodedPolyline?: string };
  routeLabels?: string[];
  warnings?: string[];
  optimizedIntermediateWaypointIndex?: number[];
  legs?: RawRoutesApiLeg[];
}

interface RawRoutesApiResponse {
  routes?: RawRoutesApiRoute[];
}

function resolveLegDurationSeconds(leg: RawRoutesApiLeg): number {
  const direct =
    parseGoogleDurationSeconds(leg.duration) || parseGoogleDurationSeconds(leg.staticDuration);
  if (direct > 0) return direct;
  const stepSum = (leg.steps || []).reduce(
    (sum, s) => sum + parseGoogleDurationSeconds(s.staticDuration),
    0
  );
  return stepSum > 0 ? Math.round(stepSum) : 0;
}

function resolveRouteDistanceMeters(route: RawRoutesApiRoute): number {
  const direct = Number(route.distanceMeters || 0);
  if (Number.isFinite(direct) && direct > 0) return Math.round(direct);
  const legSum = (route.legs || []).reduce((sum, l) => sum + Number(l.distanceMeters || 0), 0);
  return Number.isFinite(legSum) && legSum > 0 ? Math.round(legSum) : 0;
}

function resolveRouteDurationSeconds(route: RawRoutesApiRoute): number {
  const direct =
    parseGoogleDurationSeconds(route.duration) ||
    parseGoogleDurationSeconds(route.staticDuration);
  if (direct > 0) return direct;
  const legSum = (route.legs || []).reduce((sum, leg) => sum + resolveLegDurationSeconds(leg), 0);
  return legSum > 0 ? Math.round(legSum) : 0;
}

function isRouteFallbackEligibleError(err: unknown): boolean {
  if (!(err instanceof MapsApiError)) return false;
  if (err.code === 'GMP_NOT_FOUND') return true;
  if (err.code === 'GMP_VALIDATION') {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('route') ||
      msg.includes('mode') ||
      msg.includes('bicycle') ||
      msg.includes('walk') ||
      msg.includes('alternative') ||
      msg.includes('unsupported') ||
      msg.includes('not supported') ||
      msg.includes('cannot find')
    );
  }
  return false;
}

async function requestComputeRoutesRaw(params: {
  apiKey: string;
  originStop: MapStopPoint;
  destinationStop: MapStopPoint;
  waypointStops: MapStopPoint[];
  travelMode: MapTravelMode;
  computeAlternativeRoutes: boolean;
  optimizeWaypoints: boolean;
  signal?: AbortSignal;
}): Promise<RawRoutesApiRoute[]> {
  const shouldOptimize =
    params.optimizeWaypoints &&
    params.waypointStops.length > 1 &&
    params.travelMode === 'DRIVE';

  const { signal, cleanup } = createMapsAbortSignal(params.signal, 12_000);
  try {
    const body: Record<string, unknown> = {
      origin: {
        location: { latLng: { latitude: params.originStop.lat, longitude: params.originStop.lng } },
      },
      destination: {
        location: {
          latLng: { latitude: params.destinationStop.lat, longitude: params.destinationStop.lng },
        },
      },
      travelMode: params.travelMode,
      computeAlternativeRoutes: params.computeAlternativeRoutes && !shouldOptimize,
      languageCode: 'en-US',
      units: 'METRIC',
    };

    // Per Routes API specification, routingPreference is valid ONLY for DRIVE / TWO_WHEELER
    if (params.travelMode === 'DRIVE') {
      body.routingPreference = 'TRAFFIC_AWARE';
    }

    if (params.waypointStops.length > 0) {
      body.intermediates = params.waypointStops.map((w) => ({
        location: { latLng: { latitude: w.lat, longitude: w.lng } },
      }));
      if (shouldOptimize) {
        body.optimizeWaypointOrder = true;
      }
    }

    const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': params.apiKey,
        'X-Goog-FieldMask': ROUTES_FIELD_MASK,
        'X-Goog-Maps-Solution-ID': GMP_SOLUTION_ATTRIBUTION_ID,
      },
      body: JSON.stringify(body),
      signal,
    });

    const rawText = await response.text();
    if (!response.ok) {
      throw mapUpstreamMapsHttpError(response.status, rawText);
    }

    const parsed = JSON.parse(rawText) as RawRoutesApiResponse;
    return Array.isArray(parsed.routes) ? parsed.routes : [];
  } catch (err) {
    if (err instanceof MapsApiError) throw err;
    if (err instanceof Error && err.name === 'AbortError') {
      const reasonMsg =
        err.cause instanceof Error
          ? err.cause.message
          : typeof (err as { message?: string }).message === 'string'
          ? (err as { message?: string }).message
          : '';
      if (params.signal?.aborted && reasonMsg !== 'MAPS_TIMEOUT') {
        throw err;
      }
      throw new MapsApiError('GMP_TIMEOUT', 'Google Routes calculation timed out.', 504);
    }
    throw new MapsApiError('GMP_UPSTREAM', 'Failed to compute route via Google Maps.', 502);
  } finally {
    cleanup();
  }
}

export async function computeRoute(params: {
  origin: string | MapStopPoint;
  destination: string | MapStopPoint;
  waypoints?: Array<string | MapStopPoint>;
  travelMode?: MapTravelMode;
  alternatives?: boolean;
  optimizeWaypoints?: boolean;
  userLocation?: UserLocationPoint;
  signal?: AbortSignal;
}): Promise<MapDataPayload> {
  const apiKey = getRequiredMapsApiKey();

  const rawRequestedMode = params.travelMode as string | undefined;
  if (
    rawRequestedMode &&
    rawRequestedMode !== 'DRIVE' &&
    rawRequestedMode !== 'WALK' &&
    rawRequestedMode !== 'BICYCLE'
  ) {
    throw new MapsApiError(
      'GMP_VALIDATION',
      'Only DRIVE, WALK, and BICYCLE travel modes are supported.',
      400
    );
  }
  const requestedMode: MapTravelMode = (rawRequestedMode as MapTravelMode | undefined) || 'DRIVE';

  const originStop =
    typeof params.origin === 'string'
      ? await resolveRouteLocationInput({
          input: params.origin,
          role: 'origin',
          userLocation: params.userLocation,
          signal: params.signal,
        })
      : { ...params.origin, role: 'origin' as const };

  const destinationStop =
    typeof params.destination === 'string'
      ? await resolveRouteLocationInput({
          input: params.destination,
          role: 'destination',
          userLocation: params.userLocation,
          signal: params.signal,
        })
      : { ...params.destination, role: 'destination' as const };

  const rawWaypoints = Array.isArray(params.waypoints) ? params.waypoints.slice(0, 10) : [];
  const waypointStops: MapStopPoint[] = [];
  for (const wp of rawWaypoints) {
    if (typeof wp === 'string') {
      if (!wp.trim()) continue;
      waypointStops.push(
        await resolveRouteLocationInput({
          input: wp,
          role: 'waypoint',
          userLocation: params.userLocation,
          signal: params.signal,
        })
      );
    } else {
      waypointStops.push({ ...wp, role: 'waypoint' });
    }
  }

  const shouldOptimize =
    Boolean(params.optimizeWaypoints) && waypointStops.length > 1 && requestedMode === 'DRIVE';
  const canRequestAlternatives =
    params.alternatives !== false && !shouldOptimize && waypointStops.length === 0;

  let rawRoutes: RawRoutesApiRoute[] = [];
  let isEstimatedCyclingFallback = false;
  let fallbackSourceMode: 'WALK' | 'DRIVE' | undefined;

  if (requestedMode === 'BICYCLE') {
    // Step 1: Attempt Google Routes Cycling API
    let bicycleError: unknown = null;
    try {
      rawRoutes = await requestComputeRoutesRaw({
        apiKey,
        originStop,
        destinationStop,
        waypointStops,
        travelMode: 'BICYCLE',
        computeAlternativeRoutes: canRequestAlternatives,
        optimizeWaypoints: false,
        signal: params.signal,
      });
    } catch (err) {
      if (!isRouteFallbackEligibleError(err)) {
        throw err;
      }
      bicycleError = err;
    }

    // Step 2a: Retry BICYCLE without alternatives if alternatives failed/returned empty
    if (rawRoutes.length === 0 && canRequestAlternatives) {
      try {
        rawRoutes = await requestComputeRoutesRaw({
          apiKey,
          originStop,
          destinationStop,
          waypointStops,
          travelMode: 'BICYCLE',
          computeAlternativeRoutes: false,
          optimizeWaypoints: false,
          signal: params.signal,
        });
      } catch (err) {
        if (!isRouteFallbackEligibleError(err)) {
          throw err;
        }
        bicycleError = err;
      }
    }

    // Step 2b & 2c: No dedicated bicycle route available -> intelligent fallback (WALK when practical, else DRIVE)
    if (rawRoutes.length === 0) {
      const straightLineMeters = haversineDistanceMeters(originStop, destinationStop);
      if (straightLineMeters <= 80_000) {
        try {
          const walkRoutes = await requestComputeRoutesRaw({
            apiKey,
            originStop,
            destinationStop,
            waypointStops,
            travelMode: 'WALK',
            computeAlternativeRoutes: false,
            optimizeWaypoints: false,
            signal: params.signal,
          });
          if (walkRoutes.length > 0 && resolveRouteDistanceMeters(walkRoutes[0]) > 0) {
            rawRoutes = walkRoutes.slice(0, 1);
            isEstimatedCyclingFallback = true;
            fallbackSourceMode = 'WALK';
          }
        } catch (err) {
          if (!isRouteFallbackEligibleError(err)) {
            throw err;
          }
        }
      }

      if (rawRoutes.length === 0) {
        try {
          const driveRoutes = await requestComputeRoutesRaw({
            apiKey,
            originStop,
            destinationStop,
            waypointStops,
            travelMode: 'DRIVE',
            computeAlternativeRoutes: false,
            optimizeWaypoints: Boolean(params.optimizeWaypoints) && waypointStops.length > 1,
            signal: params.signal,
          });
          if (driveRoutes.length > 0 && resolveRouteDistanceMeters(driveRoutes[0]) > 0) {
            rawRoutes = driveRoutes.slice(0, 1);
            isEstimatedCyclingFallback = true;
            fallbackSourceMode = 'DRIVE';
          }
        } catch (err) {
          if (!isRouteFallbackEligibleError(err)) {
            throw err;
          }
        }
      }

      if (rawRoutes.length === 0) {
        if (bicycleError instanceof MapsApiError && bicycleError.code === 'GMP_VALIDATION') {
          throw bicycleError;
        }
        throw new MapsApiError(
          'GMP_NOT_FOUND',
          `No bicycle or fallback road route could be found between ${originStop.label} and ${destinationStop.label}.`,
          404
        );
      }
    }
  } else {
    // DRIVE or WALK primary call
    try {
      rawRoutes = await requestComputeRoutesRaw({
        apiKey,
        originStop,
        destinationStop,
        waypointStops,
        travelMode: requestedMode,
        computeAlternativeRoutes: canRequestAlternatives,
        optimizeWaypoints: shouldOptimize,
        signal: params.signal,
      });
    } catch (err) {
      if (canRequestAlternatives && isRouteFallbackEligibleError(err)) {
        rawRoutes = await requestComputeRoutesRaw({
          apiKey,
          originStop,
          destinationStop,
          waypointStops,
          travelMode: requestedMode,
          computeAlternativeRoutes: false,
          optimizeWaypoints: shouldOptimize,
          signal: params.signal,
        });
      } else {
        throw err;
      }
    }

    if (rawRoutes.length === 0 && canRequestAlternatives) {
      rawRoutes = await requestComputeRoutesRaw({
        apiKey,
        originStop,
        destinationStop,
        waypointStops,
        travelMode: requestedMode,
        computeAlternativeRoutes: false,
        optimizeWaypoints: shouldOptimize,
        signal: params.signal,
      });
    }

    if (rawRoutes.length === 0) {
      throw new MapsApiError(
        'GMP_NOT_FOUND',
        `No ${requestedMode.toLowerCase()} route could be found between ${originStop.label} and ${destinationStop.label}.`,
        404
      );
    }
  }

  const assumedSpeedKmh = getAssumedCyclingSpeedKmh();
  const routes: MapRouteOption[] = rawRoutes.slice(0, 3).map((r, routeIdx) => {
    const distMeters = resolveRouteDistanceMeters(r);
    const distText = formatDistanceMeters(distMeters);

    if (isEstimatedCyclingFallback && fallbackSourceMode) {
      const estimatedSeconds =
        distMeters > 0
          ? Math.max(60, Math.round(((distMeters / 1000) / assumedSpeedKmh) * 3600))
          : 0;
      const estFormatted = formatDurationSeconds(estimatedSeconds);
      const durationText =
        estimatedSeconds > 0 ? `Approximately ${estFormatted}` : 'Duration unavailable';
      const fallbackKindLabel =
        fallbackSourceMode === 'DRIVE' ? 'driving road' : 'walking path';
      const notice =
        `Dedicated bicycle routing data is unavailable between ${originStop.label} and ${destinationStop.label}. ` +
        `Displayed travel time is estimated from ${fallbackKindLabel} distance (${distText}) at an assumed average cycling speed of ~${assumedSpeedKmh} km/h. ` +
        `Road conditions, elevation, traffic, and bicycle access restrictions apply — this reference route is not guaranteed to be bicycle-safe.`;

      const legs: MapRouteLeg[] = (r.legs || []).map((leg) => {
        const legDist = Number(leg.distanceMeters || 0);
        const legEstSec =
          legDist > 0 ? Math.max(60, Math.round(((legDist / 1000) / assumedSpeedKmh) * 3600)) : 0;
        const steps: MapRouteLegStep[] = (leg.steps || [])
          .filter((s) => Boolean(s.navigationInstruction?.instructions))
          .map((s) => {
            const stepDist = Number(s.distanceMeters || 0);
            const stepEstSec =
              stepDist > 0
                ? Math.max(60, Math.round(((stepDist / 1000) / assumedSpeedKmh) * 3600))
                : 0;
            return {
              instruction: s.navigationInstruction!.instructions!.trim(),
              maneuver: s.navigationInstruction?.maneuver,
              distanceMeters: stepDist,
              distanceText: formatDistanceMeters(stepDist),
              durationText:
                stepEstSec > 0 ? `~${formatDurationSeconds(stepEstSec)}` : 'Reference step',
            };
          });

        return {
          distanceMeters: legDist,
          distanceText: formatDistanceMeters(legDist),
          durationText:
            legEstSec > 0 ? `Approximately ${formatDurationSeconds(legEstSec)}` : 'Duration unavailable',
          steps,
        };
      });

      const warnings = [
        notice,
        ...(Array.isArray(r.warnings) ? r.warnings : []),
      ];

      return {
        routeIndex: routeIdx,
        label:
          fallbackSourceMode === 'DRIVE'
            ? 'Estimated Cycling Route (Road Reference)'
            : 'Estimated Cycling Route (Path Reference)',
        travelMode: 'BICYCLE',
        distanceMeters: distMeters,
        distanceText: distText,
        durationSeconds: estimatedSeconds,
        durationText,
        durationUnavailable: estimatedSeconds <= 0,
        isEstimatedDuration: true,
        durationSource: 'estimated_from_speed',
        assumedSpeedKmh,
        fallbackFromMode: fallbackSourceMode,
        isBicycleSafeRoute: false,
        notice,
        encodedPolyline: r.polyline?.encodedPolyline || '',
        optimizedWaypointOrder: Array.isArray(r.optimizedIntermediateWaypointIndex)
          ? r.optimizedIntermediateWaypointIndex
          : undefined,
        warnings,
        legs,
      };
    }

    const durSeconds = resolveRouteDurationSeconds(r);
    const durationUnavailable = durSeconds <= 0;
    const isDefault = r.routeLabels?.includes('DEFAULT_ROUTE');
    const label =
      routeIdx === 0
        ? isDefault
          ? 'Recommended Route'
          : 'Primary Route'
        : `Alternative ${routeIdx}`;

    const legs: MapRouteLeg[] = (r.legs || []).map((leg) => {
      const legDist = Number(leg.distanceMeters || 0);
      const legSec = resolveLegDurationSeconds(leg);
      const steps: MapRouteLegStep[] = (leg.steps || [])
        .filter((s) => Boolean(s.navigationInstruction?.instructions))
        .map((s) => {
          const stepSec = parseGoogleDurationSeconds(s.staticDuration);
          return {
            instruction: s.navigationInstruction!.instructions!.trim(),
            maneuver: s.navigationInstruction?.maneuver,
            distanceMeters: Number(s.distanceMeters || 0),
            distanceText: formatDistanceMeters(Number(s.distanceMeters || 0)),
            durationText: stepSec > 0 ? formatDurationSeconds(stepSec) : formatDistanceMeters(Number(s.distanceMeters || 0)),
          };
        });

      return {
        distanceMeters: legDist,
        distanceText: formatDistanceMeters(legDist),
        durationText: formatDurationSeconds(legSec),
        steps,
      };
    });

    const betaWarnings: string[] = [];
    if (requestedMode === 'WALK') {
      betaWarnings.push(
        'Walking routes are in beta and may occasionally lack clear sidewalks or pedestrian paths.'
      );
    } else if (requestedMode === 'BICYCLE') {
      betaWarnings.push(
        'Bicycling routes are in beta and may occasionally lack dedicated bike lanes or cycling paths.'
      );
    }

    const warnings = [
      ...betaWarnings,
      ...(Array.isArray(r.warnings) ? r.warnings : []),
    ];

    return {
      routeIndex: routeIdx,
      label,
      travelMode: requestedMode,
      distanceMeters: distMeters,
      distanceText: distText,
      durationSeconds: durSeconds,
      durationText: formatDurationSeconds(durSeconds),
      durationUnavailable,
      isEstimatedDuration: false,
      durationSource: 'google_routes',
      isBicycleSafeRoute: requestedMode === 'BICYCLE' ? true : undefined,
      encodedPolyline: r.polyline?.encodedPolyline || '',
      optimizedWaypointOrder: Array.isArray(r.optimizedIntermediateWaypointIndex)
        ? r.optimizedIntermediateWaypointIndex
        : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
      legs,
    };
  });

  // Apply optimized stop ordering if Google Routes returned it
  let orderedWaypoints = waypointStops;
  const firstOptOrder = routes[0]?.optimizedWaypointOrder;
  if (
    Array.isArray(firstOptOrder) &&
    firstOptOrder.length === waypointStops.length &&
    firstOptOrder.every((idx) => Number.isInteger(idx) && idx >= 0 && idx < waypointStops.length)
  ) {
    orderedWaypoints = firstOptOrder.map((idx) => waypointStops[idx]);
  }

  const stops: MapStopPoint[] = [originStop, ...orderedWaypoints, destinationStop];
  const center = {
    lat: (originStop.lat + destinationStop.lat) / 2,
    lng: (originStop.lng + destinationStop.lng) / 2,
  };

  const primaryRoute = routes[0];
  return {
    kind: 'route',
    title: `${originStop.label} to ${destinationStop.label}`,
    subtitle: `${primaryRoute.distanceText} • ${primaryRoute.durationText} (${formatModeLabel(requestedMode)})`,
    center,
    zoom: 11,
    userLocation: params.userLocation,
    travelMode: requestedMode,
    isEstimatedDuration: primaryRoute.isEstimatedDuration,
    durationSource: primaryRoute.durationSource,
    assumedSpeedKmh: primaryRoute.assumedSpeedKmh,
    fallbackFromMode: primaryRoute.fallbackFromMode,
    isBicycleSafeRoute: primaryRoute.isBicycleSafeRoute,
    notice: primaryRoute.notice,
    stops,
    routes,
    selectedRouteIndex: 0,
    openInGoogleMapsUrl: buildGoogleMapsDirUrl({
      origin: originStop,
      destination: destinationStop,
      waypoints: orderedWaypoints,
      travelMode: isEstimatedCyclingFallback && fallbackSourceMode ? fallbackSourceMode : requestedMode,
    }),
    queryMeta: {
      originInput: typeof params.origin === 'string' ? params.origin : originStop.label,
      destinationInput:
        typeof params.destination === 'string' ? params.destination : destinationStop.label,
      waypointInputs: rawWaypoints.map((w) => (typeof w === 'string' ? w : w.label)),
      optimizeWaypoints: shouldOptimize,
    },
  };
}

export type MapsIntentResolution =
  | { kind: 'none' }
  | {
      kind: 'location_required';
      reason: string;
      actionLabel: string;
      pendingQuery: string;
    }
  | {
      kind: 'clarify_origin';
      clarificationMessage: string;
    }
  | {
      kind: 'resolved';
      mapData: MapDataPayload;
      mapsContextForGemini: string;
    };

interface ParsedIntentShape {
  intent: 'none' | 'current_location' | 'place_search' | 'route';
  needsUserLocation: boolean;
  placeQuery?: string;
  openNow?: boolean;
  minRating?: number;
  origin?: string;
  destination?: string;
  waypoints?: string[];
  travelMode?: MapTravelMode;
  optimizeWaypoints?: boolean;
}

function detectTravelModeKeyword(text: string): MapTravelMode {
  const lower = text.toLowerCase();
  if (/\b(?:walk|walking|on foot|pedestrian)\b/.test(lower)) return 'WALK';
  if (/\b(?:cycle|cycling|bicycle|bike lane|by bicycle|by bike)\b/.test(lower)) return 'BICYCLE';
  return 'DRIVE';
}

function hasLikelyMapsCue(message: string): boolean {
  const lower = message.toLowerCase();
  // Avoid hijacking pure URL summaries or coding questions unless maps/directions are asked
  if (/https?:\/\/\S+/.test(lower) && !/\b(?:route|directions|navigate|near me|where am i)\b/.test(lower)) {
    return false;
  }
  return /\b(?:where am i|my location|current location|near me|nearby|nearest|closest|find\s+(?:a|an|the|best|top|good|open)?\s*[a-z\s]{2,40}\s+(?:near|in|around|at)|restaurants?|cafes?|coffee shops?|hotels?|hospitals?|petrol|gas stations?|atms?|pharmacies|pharmacy|directions|route|navigate|navigation|how far|distance (?:from|between)|from\s+.+\s+to\s+|way to|itinerary|map of)\b/i.test(
    lower
  );
}

function parseFastMapsIntentRegex(message: string): ParsedIntentShape | null {
  const trimmed = message.trim();
  const lower = trimmed.toLowerCase();

  if (
    /^(?:where am i|what(?:'s| is) my (?:current )?location|show my location|locate me|find my location)[?.!\s]*$/i.test(
      trimmed
    )
  ) {
    return { intent: 'current_location', needsUserLocation: true };
  }

  // "from A to B" / "route from A to B via C"
  const fromToMatch = trimmed.match(
    /(?:route|directions|navigate|navigation|how far|distance|travel|drive|walk|cycle|bicycle|go|get|plan (?:a )?(?:trip|route))?.*?\bfrom\s+(.+?)\s+to\s+(.+)$/i
  );
  if (fromToMatch) {
    const rawOrigin = fromToMatch[1].replace(/^(?:here|my location|my current location)$/i, 'my location').trim();
    let rawDestAndVia = fromToMatch[2].trim();
    const waypoints: string[] = [];
    const viaSplit = rawDestAndVia.split(/\s+(?:via|through|stopping at|with stops? at)\s+/i);
    if (viaSplit.length > 1) {
      rawDestAndVia = viaSplit[0].trim();
      for (const wpPart of viaSplit.slice(1)) {
        for (const piece of wpPart.split(/\s*(?:,| and )\s*/i)) {
          const clean = piece
            .replace(/\s+(?:by (?:car|drive|driving|walk|walking|bike|bicycle|cycling).*|optimize.*)$/i, '')
            .trim();
          if (clean) waypoints.push(clean);
        }
      }
    }
    const cleanDest = rawDestAndVia
      .replace(/[?.!]+$/, '')
      .replace(
        /\s+(?:by (?:car|drive|driving|walking|walk|bicycle|cycling|bike)|on foot|with traffic|optimize.*)$/i,
        ''
      )
      .trim();

    if (rawOrigin && cleanDest) {
      return {
        intent: 'route',
        needsUserLocation: /\b(?:my location|current location|here)\b/i.test(rawOrigin),
        origin: rawOrigin,
        destination: cleanDest,
        waypoints,
        travelMode: detectTravelModeKeyword(trimmed),
        optimizeWaypoints: /\b(?:optimiz(?:e|ed)|best order|fastest order)\b/i.test(lower),
      };
    }
  }

  // "near me" / "nearby"
  if (/\b(?:near me|nearby|closest|nearest|around me|around here)\b/i.test(lower)) {
    return {
      intent: 'place_search',
      needsUserLocation: true,
      placeQuery: trimmed,
      openNow: /\bopen now\b/i.test(lower),
      minRating: /\b(?:top|best|highest rated|4\+|4\.5)\b/i.test(lower) ? 4.0 : undefined,
    };
  }

  return null;
}

async function classifyMapsIntentWithGemini(
  message: string,
  hasUserLocation: boolean,
  signal?: AbortSignal
): Promise<ParsedIntentShape | null> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;

  try {
    const ai = new GoogleGenAI({ apiKey });
    const prompt = [
      'Classify whether the following user message requires Google Maps location lookup, place/business search, or navigation routing.',
      `User already granted GPS location: ${hasUserLocation ? 'YES' : 'NO'}.`,
      `User message: ${JSON.stringify(message.slice(0, 1200))}`,
      'Return strict JSON:',
      '- intent: "none" | "current_location" | "place_search" | "route"',
      '- needsUserLocation: true if the user relies on "me", "here", "my location", "near me", "nearest", OR asks for directions to a destination without stating an origin.',
      '- placeQuery: concise Google Places search text if intent="place_search".',
      '- origin: starting place string if intent="route" ("my location" if using current position; omit/empty if unclear).',
      '- destination: ending place string if intent="route".',
      '- waypoints: array of intermediate stops if multi-stop.',
      '- travelMode: "DRIVE" | "WALK" | "BICYCLE" (default to "DRIVE" if unspecified).',
      '- optimizeWaypoints: boolean.',
    ].join('\n');

    const response = await ai.models.generateContent({
      model: NEXGPT_AI_MODEL,
      contents: prompt,
      config: {
        maxOutputTokens: 320,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            intent: {
              type: Type.STRING,
              enum: ['none', 'current_location', 'place_search', 'route'],
            },
            needsUserLocation: { type: Type.BOOLEAN },
            placeQuery: { type: Type.STRING },
            openNow: { type: Type.BOOLEAN },
            minRating: { type: Type.NUMBER },
            origin: { type: Type.STRING },
            destination: { type: Type.STRING },
            waypoints: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            travelMode: {
              type: Type.STRING,
              enum: ['DRIVE', 'WALK', 'BICYCLE'],
            },
            optimizeWaypoints: { type: Type.BOOLEAN },
          },
          required: ['intent', 'needsUserLocation'],
        },
      },
    });

    if (signal?.aborted || !response.text) return null;
    const parsed = JSON.parse(response.text) as ParsedIntentShape;
    if (!parsed || typeof parsed.intent !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function detectAndExecuteMapsIntent(params: {
  message: string;
  userLocation?: UserLocationPoint;
  signal?: AbortSignal;
  onStatus?: (stage: 'location' | 'places' | 'route', message: string) => void;
}): Promise<MapsIntentResolution> {
  const trimmed = params.message.trim();
  if (!trimmed || !hasLikelyMapsCue(trimmed)) {
    return { kind: 'none' };
  }

  let parsed = parseFastMapsIntentRegex(trimmed);
  if (!parsed) {
    parsed = await classifyMapsIntentWithGemini(
      trimmed,
      Boolean(params.userLocation),
      params.signal
    );
  }

  if (!parsed || parsed.intent === 'none') {
    return { kind: 'none' };
  }

  if (!isGoogleMapsConfigured()) {
    return { kind: 'none' };
  }

  if (parsed.intent === 'current_location') {
    if (!params.userLocation) {
      return {
        kind: 'location_required',
        reason: 'Allow temporary location access so NexGPT can show your current address and position on the map.',
        actionLabel: 'Allow Location Access',
        pendingQuery: trimmed,
      };
    }

    params.onStatus?.('location', 'Finding your location...');
    const rev = await reverseGeocodeCoords({
      lat: params.userLocation.lat,
      lng: params.userLocation.lng,
      signal: params.signal,
    });

    const openUrl = `https://www.google.com/maps/search/?api=1&query=${params.userLocation.lat},${params.userLocation.lng}`;
    const mapData: MapDataPayload = {
      kind: 'location',
      title: 'Your Current Location',
      subtitle: rev.formattedAddress,
      center: { lat: params.userLocation.lat, lng: params.userLocation.lng },
      zoom: 16,
      userLocation: params.userLocation,
      stops: [
        {
          label: 'You are here',
          address: rev.formattedAddress,
          lat: params.userLocation.lat,
          lng: params.userLocation.lng,
          role: 'user',
        },
      ],
      openInGoogleMapsUrl: openUrl,
    };

    const mapsContextForGemini = [
      '=== REAL-TIME GOOGLE MAPS & NAVIGATION CONTEXT ===',
      JSON.stringify({
        type: 'current_location',
        formattedAddress: rev.formattedAddress,
        city: rev.city,
        region: rev.region,
        country: rev.country,
        coordinates: {
          lat: Number(params.userLocation.lat.toFixed(5)),
          lng: Number(params.userLocation.lng.toFixed(5)),
        },
        accuracyMeters: params.userLocation.accuracy ? Math.round(params.userLocation.accuracy) : undefined,
      }),
      '=== END GOOGLE MAPS CONTEXT ===',
    ].join('\n');

    return { kind: 'resolved', mapData, mapsContextForGemini };
  }

  if (parsed.intent === 'place_search') {
    if (parsed.needsUserLocation && !params.userLocation) {
      return {
        kind: 'location_required',
        reason: 'Allow location access to find nearby places around you, or tell me the city/neighborhood you want to search.',
        actionLabel: 'Allow Location Access',
        pendingQuery: trimmed,
      };
    }

    params.onStatus?.('places', 'Searching for places...');
    const query = parsed.placeQuery?.trim() || trimmed;
    const result = await searchPlaces({
      query,
      userLocation: params.userLocation,
      openNow: parsed.openNow,
      minRating: parsed.minRating,
      maxResults: 8,
      signal: params.signal,
    });

    const first = result.places[0];
    const openUrl = first
      ? first.googleMapsUri ||
        `https://www.google.com/maps/search/?api=1&query=${first.lat},${first.lng}`
      : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;

    const mapData: MapDataPayload = {
      kind: 'places',
      title: query.length > 52 ? `${query.slice(0, 52)}...` : query,
      subtitle: `${result.places.length} place${result.places.length === 1 ? '' : 's'} found`,
      center: result.center,
      zoom: params.userLocation ? 14 : 13,
      userLocation: params.userLocation,
      places: result.places,
      openInGoogleMapsUrl: openUrl,
    };

    const mapsContextForGemini = [
      '=== REAL-TIME GOOGLE MAPS & NAVIGATION CONTEXT ===',
      JSON.stringify({
        type: 'place_search',
        query,
        totalFound: result.places.length,
        places: result.places.map((p, idx) => ({
          rank: idx + 1,
          name: p.name,
          category: p.primaryType,
          address: p.address,
          rating: p.rating,
          userRatingCount: p.userRatingCount,
          openNow: p.openNow,
          hoursToday: p.weekdayDescriptions?.[0],
          phoneNumber: p.phoneNumber,
          websiteUri: p.websiteUri,
          distanceText: p.distanceText,
          googleMapsUri: p.googleMapsUri,
        })),
      }),
      '=== END GOOGLE MAPS CONTEXT ===',
    ].join('\n');

    return { kind: 'resolved', mapData, mapsContextForGemini };
  }

  if (parsed.intent === 'route') {
    const destination = parsed.destination?.trim();
    if (!destination) {
      return { kind: 'none' };
    }

    let origin = parsed.origin?.trim() || '';
    const originNeedsCurrent =
      !origin || /^(?:my location|current location|here)$/i.test(origin);

    if (originNeedsCurrent && !params.userLocation) {
      // If user explicitly wrote "from my location" / "from here", prompt permission; otherwise ask clarify_origin cleanly
      if (origin) {
        return {
          kind: 'location_required',
          reason: `Allow location access so NexGPT can calculate directions from your current location to ${destination}.`,
          actionLabel: 'Allow Location Access',
          pendingQuery: trimmed,
        };
      }
      return {
        kind: 'clarify_origin',
        clarificationMessage: `Where should your route to **${destination}** start from? You can type a starting city/address (for example, *"From Pune to ${destination}"*) or say **"from my location"** to use your current position.`,
      };
    }

    if (!origin && params.userLocation) {
      origin = 'my location';
    }

    params.onStatus?.('route', 'Calculating your route...');
    const mapData = await computeRoute({
      origin,
      destination,
      waypoints: parsed.waypoints,
      travelMode: parsed.travelMode || detectTravelModeKeyword(trimmed),
      alternatives: true,
      optimizeWaypoints: parsed.optimizeWaypoints,
      userLocation: params.userLocation,
      signal: params.signal,
    });

    const primary = mapData.routes?.[0];
    const mapsContextForGemini = [
      '=== REAL-TIME GOOGLE MAPS & NAVIGATION CONTEXT ===',
      JSON.stringify({
        type: 'route',
        stops: mapData.stops?.map((s) => ({
          role: s.role,
          label: s.label,
          address: s.address,
        })),
        selectedTravelMode: mapData.travelMode,
        displayModeLabel: mapData.travelMode ? formatModeLabel(mapData.travelMode) : undefined,
        isEstimatedDuration: primary?.isEstimatedDuration ?? false,
        durationSource: primary?.durationSource,
        assumedSpeedKmh: primary?.assumedSpeedKmh,
        fallbackFromMode: primary?.fallbackFromMode,
        isBicycleSafeRoute: primary?.isBicycleSafeRoute,
        notice: primary?.notice,
        routes: (mapData.routes || []).map((r) => ({
          label: r.label,
          distanceText: r.distanceText,
          durationText: r.durationText,
          isEstimatedDuration: r.isEstimatedDuration,
          isBicycleSafeRoute: r.isBicycleSafeRoute,
          warnings: r.warnings,
          stepsCount: r.legs.reduce((sum, l) => sum + l.steps.length, 0),
          topSteps: r.legs.flatMap((l) => l.steps.slice(0, 8)).slice(0, 14),
        })),
        summaryDistance: primary?.distanceText,
        summaryDuration: primary?.durationText,
      }),
      '=== END GOOGLE MAPS CONTEXT ===',
    ].join('\n');

    return { kind: 'resolved', mapData, mapsContextForGemini };
  }

  return { kind: 'none' };
}
