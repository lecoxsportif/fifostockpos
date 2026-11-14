import { uuidV4 } from "./uuid";

const V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const STORAGE_NAME = /^[A-Za-z0-9_-]{1,100}\.(jpg|jpeg|png|webp)$/;

describe("uuidV4", () => {
  it("is a lower-case version 4 uuid", () => {
    for (let i = 0; i < 200; i++) expect(uuidV4()).toMatch(V4);
  });

  it("has the variant bits right at the extremes of the random source", () => {
    expect(uuidV4(() => 0)).toBe("00000000-0000-4000-8000-000000000000");
    expect(uuidV4(() => 0.999999)).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
  });

  it("gives unique ids and a name the storage file-name rule accepts", () => {
    const ids = new Set(Array.from({ length: 500 }, () => uuidV4()));
    expect(ids.size).toBe(500);
    expect(`${uuidV4()}.jpg`).toMatch(STORAGE_NAME);
  });
});
