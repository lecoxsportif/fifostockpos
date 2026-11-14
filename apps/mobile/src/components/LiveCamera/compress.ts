import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { COMPRESSION_LADDER, MAX_BYTES } from "./constants";
import { deleteFile, fileSize } from "./storage";

/** Resize action that makes the longest side `side`, or null when the image is not longer than that. */
export function resizeFor(
  width: number,
  height: number,
  side: number,
): { width: number } | { height: number } | null {
  if (Math.max(width, height) <= side) return null;
  return width >= height ? { width: side } : { height: side };
}

/**
 * Re-encodes the raw camera file as JPEG until a saved file is at most MAX_BYTES. Returns the URI of
 * the accepted file, or null when no step of the ladder was small enough. Rejected attempts are
 * deleted at once; the caller deletes the raw file.
 */
export async function compressPhoto(
  rawUri: string,
  width: number,
  height: number,
): Promise<string | null> {
  if (!(width > 0) || !(height > 0)) return null;
  const longest = Math.max(width, height);
  for (const step of COMPRESSION_LADDER) {
    const side = Math.min(step.side, longest);
    const resize = resizeFor(width, height, side);
    let context = ImageManipulator.manipulate(rawUri);
    if (resize) context = context.resize(resize);
    const image = await context.renderAsync();
    const saved = await image.saveAsync({
      format: SaveFormat.JPEG,
      compress: step.quality,
    });
    let size: number | null;
    try {
      size = fileSize(saved.uri);
    } catch (e) {
      deleteFile(saved.uri);
      throw e;
    }
    if (size !== null && size <= MAX_BYTES) return saved.uri;
    deleteFile(saved.uri);
  }
  return null;
}
