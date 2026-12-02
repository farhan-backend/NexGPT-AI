import type { UserLocationPoint } from '../types/chat';

export type LocationAccessStatus =
  | 'granted'
  | 'prompt'
  | 'denied'
  | 'unsupported'
  | 'error';

export interface LocationRequestResult {
  ok: boolean;
  location?: UserLocationPoint;
  status: LocationAccessStatus;
  errorMessage?: string;
}

export const LOCATION_REVOKE_HELP =
  'Click the lock/tune icon in your browser address bar, select Site settings, and reset or block Location permission at any time. NexGPT never saves your GPS coordinates to browser storage or database history.';

export async function getBrowserLocationPermissionState(): Promise<LocationAccessStatus> {
  if (typeof window === 'undefined' || !('geolocation' in navigator)) {
    return 'unsupported';
  }
  try {
    if ('permissions' in navigator && typeof navigator.permissions.query === 'function') {
      const perm = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
      if (perm.state === 'granted') return 'granted';
      if (perm.state === 'denied') return 'denied';
      return 'prompt';
    }
  } catch {
    // Fallback for browsers without permissions.query support
  }
  return 'prompt';
}

export function requestCurrentBrowserLocation(): Promise<LocationRequestResult> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || !('geolocation' in navigator)) {
      resolve({
        ok: false,
        status: 'unsupported',
        errorMessage:
          'Geolocation is not supported in this browser. You can still type your city or address directly.',
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        resolve({
          ok: true,
          status: 'granted',
          location: {
            lat: position.coords.latitude,
            lng: position.coords.longitude,
            accuracy: Number.isFinite(position.coords.accuracy)
              ? position.coords.accuracy
              : undefined,
          },
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          resolve({
            ok: false,
            status: 'denied',
            errorMessage:
              'Location access was denied. You can enable it in your browser site settings or type your city/starting address directly.',
          });
          return;
        }
        if (err.code === err.TIMEOUT) {
          resolve({
            ok: false,
            status: 'error',
            errorMessage:
              'Location lookup timed out. Please try again or type your city or starting address.',
          });
          return;
        }
        resolve({
          ok: false,
          status: 'error',
          errorMessage:
            'Could not determine your GPS position right now. Try entering your neighborhood or city manually.',
        });
      },
      {
        enableHighAccuracy: true,
        timeout: 12_000,
        maximumAge: 60_000,
      }
    );
  });
}
