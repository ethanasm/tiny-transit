import type { Place, StaticData } from "@tms/shared";
import { nearestPlace } from "../data/logic";

/** The origin defaults to the nearest place within this distance. */
export const NEAR_METRES = 400;

export type Origin = { place: Place } | { fallback: "denied" | "outside" };

function isError(g: GeolocationPosition | GeolocationPositionError): g is GeolocationPositionError {
  return "code" in g;
}

/** The place to start from, or why the user has to choose one by hand. */
export function resolveOrigin(geo: GeolocationPosition | GeolocationPositionError, staticData: StaticData): Origin {
  if (isError(geo)) return { fallback: geo.code === geo.PERMISSION_DENIED ? "denied" : "outside" };
  const place = nearestPlace(staticData, { lat: geo.coords.latitude, lon: geo.coords.longitude }, NEAR_METRES);
  return place ? { place } : { fallback: "outside" };
}

/** One location fix, as a position or an error. Never rejects. */
export function locate(timeoutMs = 8000): Promise<GeolocationPosition | GeolocationPositionError> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) {
      resolve({ code: 2, message: "no geolocation", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, resolve, { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 30_000 });
  });
}
