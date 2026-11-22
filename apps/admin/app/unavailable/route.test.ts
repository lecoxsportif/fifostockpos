import { describe, expect, it } from "vitest";
import { GET, POST } from "./route";

describe("/unavailable", () => {
  it.each([GET, POST])(
    "answers 503 with the message and no store",
    async (handler) => {
      const res = handler();
      expect(res.status).toBe(503);
      expect(await res.text()).toBe("Could not check your access. Try again.");
      expect(res.headers.get("cache-control")).toBe("no-store");
    },
  );
});
