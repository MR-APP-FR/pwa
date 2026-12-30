/** Distance max (m) pour une ouverture / fermeture classique vs le GPS habituel du manège. */
export const GEO_CLOSE_MAX_METERS = 200;

export function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function siteHasCoordinates(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): boolean {
  return (
    typeof latitude === 'number' &&
    Number.isFinite(latitude) &&
    typeof longitude === 'number' &&
    Number.isFinite(longitude)
  );
}

export interface ClosingForceCheck {
  needsForce: boolean;
  distanceM: number | null;
  early: boolean;
  geoFailed: boolean;
}

function clientHasFix(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): boolean {
  return siteHasCoordinates(latitude, longitude);
}

export function evaluateClosingForce(input: {
  /** GPS habituel du manège (`site.latitude` / `site.longitude`). */
  anchorLatitude: number | null | undefined;
  anchorLongitude: number | null | undefined;
  clientLatitude: number | null | undefined;
  clientLongitude: number | null | undefined;
  beforeDeadline: boolean;
  /**
   * Si fourni, le GPS client n’est exigé que lorsque cette ancre a des coords
   * (fermeture : GPS d’ouverture du jour). Sinon l’ancre distance fait foi.
   */
  geoRequiredLatitude?: number | null;
  geoRequiredLongitude?: number | null;
}): ClosingForceCheck {
  const early = input.beforeDeadline;
  let distanceM: number | null = null;
  let geoFailed = false;
  const hasClient = clientHasFix(input.clientLatitude, input.clientLongitude);

  if (siteHasCoordinates(input.anchorLatitude, input.anchorLongitude) && hasClient) {
    const meters = Math.round(
      haversineMeters(
        input.clientLatitude as number,
        input.clientLongitude as number,
        input.anchorLatitude as number,
        input.anchorLongitude as number,
      ),
    );
    if (meters > GEO_CLOSE_MAX_METERS) distanceM = meters;
  }

  const geoRequiredLat =
    input.geoRequiredLatitude !== undefined
      ? input.geoRequiredLatitude
      : input.anchorLatitude;
  const geoRequiredLng =
    input.geoRequiredLongitude !== undefined
      ? input.geoRequiredLongitude
      : input.anchorLongitude;
  if (siteHasCoordinates(geoRequiredLat, geoRequiredLng) && !hasClient) {
    geoFailed = true;
  }

  return {
    needsForce: early || geoFailed || distanceM != null,
    distanceM,
    early,
    geoFailed,
  };
}

/** Ouverture : forçage uniquement GPS (distance vs manège, ou position absente). */
export function evaluateOpeningForce(input: {
  anchorLatitude: number | null | undefined;
  anchorLongitude: number | null | undefined;
  clientLatitude: number | null | undefined;
  clientLongitude: number | null | undefined;
}): ClosingForceCheck {
  return evaluateClosingForce({
    ...input,
    beforeDeadline: false,
  });
}
