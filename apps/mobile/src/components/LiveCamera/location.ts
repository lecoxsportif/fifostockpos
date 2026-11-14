import * as Location from "expo-location";
import {
  GPS_TIMEOUT_MS,
  LAST_KNOWN_MAX_ACCURACY_M,
  LAST_KNOWN_MAX_AGE_MS,
} from "./constants";

export type Gps = { latitude: number; longitude: number };

/** Both finite numbers, latitude -90..90, longitude -180..180 inclusive. Zero is a real coordinate. */
export function isValidCoordinates(
  latitude: unknown,
  longitude: unknown,
): boolean {
  return (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function toGps(position: unknown): Gps | null {
  const coords = (position as { coords?: Record<string, unknown> } | null)
    ?.coords;
  if (!coords || !isValidCoordinates(coords.latitude, coords.longitude))
    return null;
  return {
    latitude: coords.latitude as number,
    longitude: coords.longitude as number,
  };
}

/** Asks for foreground location permission only while it is undetermined. Never throws, never background. */
export async function requestLocationPermissionIfUndetermined(): Promise<void> {
  try {
    const current = await Location.getForegroundPermissionsAsync();
    if (current.status === "undetermined")
      await Location.requestForegroundPermissionsAsync();
  } catch {
    // the photo never depends on location
  }
}

export type GpsRead = { promise: Promise<Gps | null>; cancel: () => void };

/**
 * Reads one position: fresh fix raced against GPS_TIMEOUT_MS, then one last-known fallback.
 * The promise never rejects and resolves null when there is no usable position. `cancel` clears
 * the timer and makes it resolve null.
 */
export function startGpsRead(): GpsRead {
  let cancelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopRace: (() => void) | undefined;

  const fresh = () =>
    new Promise<Gps | null>((resolve) => {
      const done = (value: Gps | null) => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        stopRace = undefined;
        resolve(value);
      };
      stopRace = () => done(null);
      timer = setTimeout(() => done(null), GPS_TIMEOUT_MS);
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })
        .then((p) => done(toGps(p)))
        .catch(() => done(null));
    });

  const run = async (): Promise<Gps | null> => {
    try {
      const permission = await Location.getForegroundPermissionsAsync();
      if (permission.status !== "granted" || cancelled) return null;
      const gps = await fresh();
      if (gps || cancelled) return gps;
      return toGps(
        await Location.getLastKnownPositionAsync({
          maxAge: LAST_KNOWN_MAX_AGE_MS,
          requiredAccuracy: LAST_KNOWN_MAX_ACCURACY_M,
        }),
      );
    } catch {
      return null;
    }
  };

  return {
    promise: run(),
    cancel() {
      cancelled = true;
      stopRace?.();
    },
  };
}
