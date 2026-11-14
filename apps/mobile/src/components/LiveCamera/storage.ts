import { Directory, File, Paths } from "expo-file-system";
import { PHOTO_DIR_NAME } from "./constants";
import { uuidV4 } from "./uuid";

/** Size in bytes of the file at `uri`, read from the saved file. */
export function fileSize(uri: string): number | null {
  return new File(uri).size;
}

/** Best effort: never throws, also when the file is already gone. */
export function deleteFile(uri: string): void {
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {
    // a leftover file is cleaned up by #136
  }
}

/**
 * Moves (not copies) a file from the cache folder into app-private document storage and returns
 * its file:// URI. The document directory is not cleared by the OS when space is low.
 */
export async function moveToPhotoDir(sourceUri: string): Promise<string> {
  const dir = new Directory(Paths.document, PHOTO_DIR_NAME);
  dir.create({ idempotent: true, intermediates: true });
  const target = new File(dir, `${uuidV4()}.jpg`);
  await new File(sourceUri).move(target);
  return target.uri;
}

export function photoFileExists(path: string): boolean {
  try {
    return new File(path).exists === true;
  } catch {
    return false;
  }
}

export function deletePhotoFile(path: string): void {
  deleteFile(path);
}
