import { File } from "expo-file-system";
import type { PhotoFiles } from "../types";

/**
 * The real file access of the photo queue, on `expo-file-system`. This is the only file
 * in `src/db/` that imports it. Not run by Jest (covered by typecheck and the device
 * check, #141).
 */
export function createPhotoFiles(): PhotoFiles {
  return {
    exists(uri) {
      try {
        return new File(uri).exists;
      } catch {
        return false;
      }
    },
    async read(uri) {
      return new Uint8Array(await new File(uri).arrayBuffer());
    },
    size(uri) {
      return new File(uri).size ?? 0;
    },
    delete(uri) {
      try {
        const file = new File(uri);
        if (file.exists) file.delete();
      } catch {
        // best effort, never throws
      }
    },
  };
}
