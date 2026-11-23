import { vi } from "vitest";

export interface Download {
  filename: string;
  /** The text of the `Blob` the link pointed at */
  text(): Promise<string>;
  blob: Blob;
}

export interface Downloads {
  files: Download[];
  revoked: string[];
  restore(): void;
}

/**
 * Catches the files `downloadCsv` hands to the browser: the `Blob` of each temporary link,
 * its file name and the `URL.revokeObjectURL` call. jsdom neither downloads nor makes URLs.
 */
export function captureDownloads(): Downloads {
  const blobs = new Map<string, Blob>();
  const files: Download[] = [];
  const revoked: string[] = [];
  let n = 0;
  const create = vi.fn((b: Blob) => {
    const url = `blob:test/${++n}`;
    blobs.set(url, b);
    return url;
  });
  const revoke = vi.fn((url: string) => {
    revoked.push(url);
  });
  const old = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
  const click = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(function (this: HTMLAnchorElement) {
      const blob = blobs.get(this.href) as Blob;
      files.push({
        filename: this.download,
        blob,
        text: () =>
          new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsText(blob);
          }),
      });
    });
  return {
    files,
    revoked,
    restore() {
      click.mockRestore();
      URL.createObjectURL = old.create;
      URL.revokeObjectURL = old.revoke;
    },
  };
}
