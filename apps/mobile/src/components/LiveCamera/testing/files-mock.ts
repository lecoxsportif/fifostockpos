/**
 * In-memory replacement for `expo-file-system` (File, Directory, Paths). Use with:
 *   jest.mock("expo-file-system", () => require("./testing/files-mock").expoFileSystemMock);
 * The store lives on globalThis so that a freshly imported module registry (an "app restart" in a
 * test) still sees the same files.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

export const CACHE_URI = "file:///data/user/0/app/cache/";
export const DOCUMENT_URI = "file:///data/user/0/app/files/";

type Store = {
  files: Map<string, number>;
  dirs: Set<string>;
  failMove: boolean;
  failDelete: boolean;
  failCreateDir: boolean;
};
const g = globalThis as any;
const store: Store = (g.__liveCameraMemFs ??= {
  files: new Map(),
  dirs: new Set(),
  failMove: false,
  failDelete: false,
  failCreateDir: false,
});

const part = (p: unknown) => (typeof p === "string" ? p : (p as any).uri);
const join = (parts: unknown[]) =>
  parts
    .map(part)
    .reduce(
      (a: string, b: string) =>
        `${a.replace(/\/+$/, "")}/${b.replace(/^\/+/, "")}`,
    );

class File {
  uri: string;
  constructor(...parts: unknown[]) {
    this.uri = join(parts);
  }
  get exists() {
    return store.files.has(this.uri);
  }
  get size(): number | null {
    return store.files.get(this.uri) ?? null;
  }
  get name() {
    return this.uri.split("/").pop();
  }
  async move(destination: any) {
    if (store.failMove) throw new Error("move failed");
    const size = store.files.get(this.uri);
    if (size === undefined) throw new Error("source missing");
    const target: string =
      destination instanceof File
        ? destination.uri
        : join([destination, this.name]);
    store.files.delete(this.uri);
    store.files.set(target, size);
    this.uri = target;
  }
  delete() {
    if (store.failDelete) throw new Error("delete failed");
    if (!store.files.has(this.uri)) throw new Error("no such file");
    store.files.delete(this.uri);
  }
}

class Directory {
  uri: string;
  constructor(...parts: unknown[]) {
    this.uri = `${join(parts).replace(/\/+$/, "")}/`;
  }
  get exists() {
    return store.dirs.has(this.uri);
  }
  create(options?: { idempotent?: boolean }) {
    if (store.failCreateDir) throw new Error("create failed");
    if (store.dirs.has(this.uri) && !options?.idempotent)
      throw new Error("already exists");
    store.dirs.add(this.uri);
  }
}

const Paths = {
  cache: new Directory(CACHE_URI),
  document: new Directory(DOCUMENT_URI),
};

export const expoFileSystemMock = { File, Directory, Paths };

export const memfs = {
  add(uri: string, size = 1000) {
    store.files.set(uri, size);
  },
  has: (uri: string) => store.files.has(uri),
  list: () => [...store.files.keys()],
  sizeOf: (uri: string) => store.files.get(uri),
  listIn: (prefix: string) =>
    [...store.files.keys()].filter((u) => u.startsWith(prefix)),
  setFailMove(v: boolean) {
    store.failMove = v;
  },
  setFailDelete(v: boolean) {
    store.failDelete = v;
  },
  reset() {
    store.files.clear();
    store.dirs.clear();
    store.failMove = false;
    store.failDelete = false;
    store.failCreateDir = false;
  },
};
