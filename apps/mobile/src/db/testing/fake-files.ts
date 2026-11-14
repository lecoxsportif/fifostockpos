/**
 * An in-memory `PhotoFiles` for Jest: a map from `file://` URI to bytes. `fail.read`
 * makes the next reads throw, like a file that cannot be read.
 */
import type { PhotoFiles } from "../types";

export class FakePhotoFiles implements PhotoFiles {
  readonly files = new Map<string, Uint8Array>();
  readonly deleted: string[] = [];
  /** Reads of these URIs throw. */
  readonly unreadable = new Set<string>();

  add(uri: string, bytes: Uint8Array | number = new Uint8Array([1, 2, 3])) {
    this.files.set(
      uri,
      typeof bytes === "number" ? new Uint8Array(bytes) : bytes,
    );
    return uri;
  }
  has(uri: string): boolean {
    return this.files.has(uri);
  }
  exists(uri: string): boolean {
    return this.files.has(uri);
  }
  async read(uri: string): Promise<Uint8Array> {
    const bytes = this.files.get(uri);
    if (bytes === undefined || this.unreadable.has(uri)) {
      throw new Error(`cannot read ${uri}`);
    }
    return bytes;
  }
  size(uri: string): number {
    return this.files.get(uri)?.length ?? 0;
  }
  delete(uri: string): void {
    this.deleted.push(uri);
    this.files.delete(uri);
  }
}
