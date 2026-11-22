export type GeoErrorCode = 'denied' | 'unavailable' | 'timeout' | 'unsupported';

export type GeoFix =
  | {
      ok: true;
      latitude: number;
      longitude: number;
      /** Rayon d'incertitude (m) — `GeolocationCoordinates.accuracy`. */
      accuracyM: number | null;
      atMs: number;
    }
  | { ok: false; error: GeoErrorCode };

const GEO_TIMEOUT_MS = 12_000;

function parseAccuracyM(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
}

export function requestGeolocation(): Promise<GeoFix> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.resolve({ ok: false, error: 'unsupported' });
  }

  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          ok: true,
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracyM: parseAccuracyM(pos.coords.accuracy),
          atMs: Date.now(),
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) resolve({ ok: false, error: 'denied' });
        else if (err.code === err.TIMEOUT) resolve({ ok: false, error: 'timeout' });
        else resolve({ ok: false, error: 'unavailable' });
      },
      {
        enableHighAccuracy: true,
        timeout: GEO_TIMEOUT_MS,
        maximumAge: 30_000,
      },
    );
  });
}
