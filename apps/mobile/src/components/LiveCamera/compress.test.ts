import { compressPhoto, resizeFor } from "./compress";
import { MAX_BYTES } from "./constants";
import { CACHE_URI, memfs } from "./testing/files-mock";
import {
  failAttempt,
  manipulatorAttempts,
  resetManipulatorMock,
  setAttemptSizes,
} from "./testing/manipulator-mock";

/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock(
  "expo-file-system",
  () => require("./testing/files-mock").expoFileSystemMock,
);
jest.mock(
  "expo-image-manipulator",
  () => require("./testing/manipulator-mock").expoManipulatorMock,
);
/* eslint-enable @typescript-eslint/no-require-imports */

const RAW = `${CACHE_URI}Camera/raw.jpg`;

beforeEach(() => {
  memfs.reset();
  resetManipulatorMock();
  memfs.add(RAW, 3_000_000);
});

describe("resize rule", () => {
  it.each([
    [4000, 3000, { width: 1600 }],
    [3000, 4000, { height: 1600 }],
    [3000, 3000, { width: 1600 }],
    [1601, 1200, { width: 1600 }],
    [1200, 1601, { height: 1600 }],
    [1600, 1200, null],
    [1200, 1600, null],
    [1200, 900, null],
    [1, 1, null],
  ])("%ix%i gives %p", async (w, h, expected) => {
    expect(resizeFor(w, h, 1600)).toEqual(expected);
    await compressPhoto(RAW, w, h);
    expect(manipulatorAttempts()[0]!.actions).toEqual(
      expected ? [expected] : [],
    );
  });

  it("never upscales on later steps either", async () => {
    setAttemptSizes(Array(9).fill(MAX_BYTES + 1));
    await compressPhoto(RAW, 1200, 900);
    const actions = manipulatorAttempts().map((a) => a.actions);
    expect(actions).toHaveLength(9);
    // 1280 and 1600 are above the original 1200: no resize; only the 1024 steps shrink
    expect(actions.slice(0, 7)).toEqual(Array(7).fill([]));
    expect(actions.slice(7)).toEqual([[{ width: 1024 }], [{ width: 1024 }]]);
  });
});

describe("quality ladder", () => {
  const steps = async (w = 4000, h = 3000) => {
    await compressPhoto(RAW, w, h);
    return manipulatorAttempts().map((a) => [a.actions[0], a.compress]);
  };

  it("1: accepted at the first step with one save, as JPEG", async () => {
    setAttemptSizes([400000]);
    const uri = await compressPhoto(RAW, 4000, 3000);
    expect(manipulatorAttempts()).toHaveLength(1);
    expect(manipulatorAttempts()[0]).toMatchObject({
      format: "jpeg",
      compress: 0.8,
      actions: [{ width: 1600 }],
      source: RAW,
    });
    expect(uri).toBe(manipulatorAttempts()[0]!.uri);
    expect(memfs.has(uri!)).toBe(true);
  });

  it("2: exactly 524288 bytes is accepted, at 0.7", async () => {
    setAttemptSizes([600000, 524288]);
    await compressPhoto(RAW, 4000, 3000);
    expect(manipulatorAttempts().map((a) => a.compress)).toEqual([0.8, 0.7]);
  });

  it("3: 524289 is rejected and the third step (0.6) is accepted; rejected files are deleted at once", async () => {
    setAttemptSizes([600000, 524289, 300000]);
    const uri = await compressPhoto(RAW, 4000, 3000);
    const attempts = manipulatorAttempts();
    expect(attempts.map((a) => a.compress)).toEqual([0.8, 0.7, 0.6]);
    expect(uri).toBe(attempts[2]!.uri);
    expect(memfs.has(attempts[0]!.uri)).toBe(false);
    expect(memfs.has(attempts[1]!.uri)).toBe(false);
  });

  it("walks the whole ladder in order", async () => {
    setAttemptSizes(Array(9).fill(MAX_BYTES + 1));
    expect(await steps()).toEqual([
      [{ width: 1600 }, 0.8],
      [{ width: 1600 }, 0.7],
      [{ width: 1600 }, 0.6],
      [{ width: 1600 }, 0.5],
      [{ width: 1600 }, 0.4],
      [{ width: 1280 }, 0.5],
      [{ width: 1280 }, 0.4],
      [{ width: 1024 }, 0.4],
      [{ width: 1024 }, 0.3],
    ]);
  });

  it("uses height for the steps of a portrait photo", async () => {
    setAttemptSizes(Array(9).fill(MAX_BYTES + 1));
    const s = await steps(3000, 4000);
    expect(s[0]).toEqual([{ height: 1600 }, 0.8]);
    expect(s[5]).toEqual([{ height: 1280 }, 0.5]);
    expect(s[8]).toEqual([{ height: 1024 }, 0.3]);
  });

  it("caps a step side at the original longest side", async () => {
    setAttemptSizes(Array(9).fill(MAX_BYTES + 1));
    const s = await steps(1500, 1000);
    for (const step of s.slice(0, 5)) expect(step[0]).toBeUndefined();
    expect(s[5]![0]).toEqual({ width: 1280 });
  });

  it("4: gives null and leaves no attempt file when every step is too large", async () => {
    setAttemptSizes(Array(9).fill(MAX_BYTES + 1));
    expect(await compressPhoto(RAW, 4000, 3000)).toBeNull();
    expect(manipulatorAttempts()).toHaveLength(9);
    expect(memfs.list()).toEqual([RAW]);
  });

  it("rejects dimensions that are not positive numbers", async () => {
    expect(await compressPhoto(RAW, 0, 100)).toBeNull();
    expect(await compressPhoto(RAW, NaN, 100)).toBeNull();
    expect(manipulatorAttempts()).toHaveLength(0);
  });

  it("propagates a manipulator failure and leaves no attempt file", async () => {
    setAttemptSizes([600000]);
    failAttempt(1);
    await expect(compressPhoto(RAW, 4000, 3000)).rejects.toThrow();
    expect(memfs.list()).toEqual([RAW]);
  });
});
