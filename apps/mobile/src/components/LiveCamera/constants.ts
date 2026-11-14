export const MAX_SIDE_PX = 1600;
export const MAX_BYTES = 524288;
export const CAMERA_QUALITY = 0.9;
export const GPS_TIMEOUT_MS = 5000;
export const LAST_KNOWN_MAX_AGE_MS = 600000;
export const LAST_KNOWN_MAX_ACCURACY_M = 200;
export const PHOTO_DIR_NAME = "purchase-photos";

/** Tried in order; the first saved file of at most MAX_BYTES wins. A step's side is capped at the original longest side. */
export const COMPRESSION_LADDER: readonly { side: number; quality: number }[] =
  [
    { side: 1600, quality: 0.8 },
    { side: 1600, quality: 0.7 },
    { side: 1600, quality: 0.6 },
    { side: 1600, quality: 0.5 },
    { side: 1600, quality: 0.4 },
    { side: 1280, quality: 0.5 },
    { side: 1280, quality: 0.4 },
    { side: 1024, quality: 0.4 },
    { side: 1024, quality: 0.3 },
  ];
