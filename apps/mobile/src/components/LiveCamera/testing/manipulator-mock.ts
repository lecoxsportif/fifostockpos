/**
 * Hand-written replacement for `expo-image-manipulator`. Use with:
 *   jest.mock("expo-image-manipulator", () => require("./testing/manipulator-mock").expoManipulatorMock);
 * Every `saveAsync` writes a fake file into the in-memory file system (cache folder) whose size
 * comes from the fixture table, indexed by attempt (0 = first save). It tests our ladder logic,
 * not the JPEG codec.
 */
/* eslint-disable @typescript-eslint/no-require-imports */

export type Attempt = {
  source: string;
  actions: { width?: number; height?: number }[];
  format: string;
  compress: number;
  uri: string;
};

const attempts: Attempt[] = [];
let sizes: number[] = [];
let failAt: number | null = null;
const DEFAULT_SIZE = 100000;

const SaveFormat = { JPEG: "jpeg", PNG: "png", WEBP: "webp" };

const ImageManipulator = {
  manipulate(source: string) {
    const actions: Attempt["actions"] = [];
    const context = {
      resize(size: { width?: number; height?: number }) {
        actions.push(size);
        return context;
      },
      async renderAsync() {
        return {
          width: 0,
          height: 0,
          async saveAsync(options: { format: string; compress: number }) {
            const { memfs, CACHE_URI } = require("./files-mock");
            const index = attempts.length;
            if (failAt === index) throw new Error("manipulator failed");
            const uri = `${CACHE_URI}ImageManipulator/${index}.jpg`;
            attempts.push({
              source,
              actions,
              format: options.format,
              compress: options.compress,
              uri,
            });
            memfs.add(uri, sizes[index] ?? DEFAULT_SIZE);
            return { uri, width: 0, height: 0 };
          },
        };
      },
    };
    return context;
  },
};

export const expoManipulatorMock = { ImageManipulator, SaveFormat };

export const manipulatorAttempts = () => attempts;
export function setAttemptSizes(next: number[]) {
  sizes = next;
}
export function failAttempt(index: number | null) {
  failAt = index;
}
export function resetManipulatorMock() {
  attempts.length = 0;
  sizes = [];
  failAt = null;
}
