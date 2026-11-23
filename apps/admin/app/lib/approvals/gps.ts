const isCoordinate = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v);

/**
 * `GPS: 5.60370, -0.18700` (five decimals), or `GPS: not recorded` when the columns are empty.
 * Plain text: no link to a map service and no request to one. Not money, so `toFixed` is fine.
 */
export function gpsLine(latitude: unknown, longitude: unknown): string {
  if (!isCoordinate(latitude) || !isCoordinate(longitude))
    return "GPS: not recorded";
  return `GPS: ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
}
