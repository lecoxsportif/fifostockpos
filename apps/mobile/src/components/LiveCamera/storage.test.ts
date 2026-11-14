import { PHOTO_DIR_NAME } from "./constants";
import {
  deleteFile,
  deletePhotoFile,
  moveToPhotoDir,
  photoFileExists,
} from "./storage";
import { CACHE_URI, DOCUMENT_URI, memfs } from "./testing/files-mock";

/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock(
  "expo-file-system",
  () => require("./testing/files-mock").expoFileSystemMock,
);

const PATH_RE =
  /^file:\/\/.+\/purchase-photos\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/;
const RAW = `${CACHE_URI}ImageManipulator/a.jpg`;

beforeEach(() => memfs.reset());

describe("moveToPhotoDir", () => {
  it("moves the file (no copy left) into <document>/purchase-photos/<uuid>.jpg, never the cache", async () => {
    memfs.add(RAW, 1234);
    const path = await moveToPhotoDir(RAW);
    expect(path).toMatch(PATH_RE);
    expect(path.startsWith(`${DOCUMENT_URI}${PHOTO_DIR_NAME}/`)).toBe(true);
    expect(path).not.toContain(CACHE_URI);
    expect(memfs.has(RAW)).toBe(false);
    expect(memfs.sizeOf(path)).toBe(1234);
    expect(memfs.list()).toEqual([path]);
  });

  it("works when the folder already exists and gives a new name each time", async () => {
    memfs.add(RAW, 1);
    memfs.add(`${CACHE_URI}b.jpg`, 1);
    const a = await moveToPhotoDir(RAW);
    const b = await moveToPhotoDir(`${CACHE_URI}b.jpg`);
    expect(a).not.toBe(b);
  });
});

describe("photo file helpers", () => {
  it("survive an app restart: a freshly imported storage module still sees the file", async () => {
    memfs.add(RAW, 10);
    const path = await moveToPhotoDir(RAW);
    let restarted!: typeof import("./storage");
    jest.isolateModules(() => {
      restarted = require("./storage");
    });
    expect(restarted).not.toBe(require("./storage"));
    expect(restarted.photoFileExists(path)).toBe(true);
    restarted.deletePhotoFile(path);
    expect(restarted.photoFileExists(path)).toBe(false);
  });

  it("accept a path that does not exist", () => {
    const missing = `${DOCUMENT_URI}${PHOTO_DIR_NAME}/nope.jpg`;
    expect(photoFileExists(missing)).toBe(false);
    expect(() => deletePhotoFile(missing)).not.toThrow();
    expect(photoFileExists(missing)).toBe(false);
  });

  it("never throw when the delete fails", () => {
    memfs.add(RAW, 1);
    memfs.setFailDelete(true);
    expect(() => deletePhotoFile(RAW)).not.toThrow();
    expect(() => deleteFile(RAW)).not.toThrow();
    expect(photoFileExists(RAW)).toBe(true);
  });
});
