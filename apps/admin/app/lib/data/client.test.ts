import { afterEach, describe, expect, it, vi } from "vitest";
import { callApi } from "./client";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const stubFetch = (impl: (input: string, init: RequestInit) => unknown) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init: RequestInit) => impl(input, init)),
  );

describe("callApi", () => {
  it("returns the data of a 2xx answer, sending the body as JSON", async () => {
    stubFetch(() => Response.json({ done: true }));
    expect(await callApi("POST", "/api/admin/x", { a: 1 })).toEqual({
      ok: true,
      data: { done: true },
    });
    const [path, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(path).toBe("/api/admin/x");
    expect(init).toMatchObject({
      method: "POST",
      body: '{"a":1}',
      cache: "no-store",
      credentials: "same-origin",
    });
  });

  it("reads kind and code of a failure from the body, not from the status", async () => {
    stubFetch(() =>
      Response.json({ kind: "server", code: "55000" }, { status: 502 }),
    );
    expect(await callApi("GET", "/api/admin/x")).toEqual({
      ok: false,
      kind: "server",
      code: "55000",
    });
  });

  it("a 401 and a redirect (the guard sent the browser to sign-in) are an ended session", async () => {
    stubFetch(() => Response.json({ kind: "unauthorized" }, { status: 401 }));
    expect(await callApi("GET", "/api/admin/x")).toEqual({
      ok: false,
      kind: "unauthorized",
    });
    stubFetch(() => ({
      redirected: true,
      status: 200,
      text: async () => "<html>sign in</html>",
    }));
    expect(await callApi("GET", "/api/admin/x")).toEqual({
      ok: false,
      kind: "unauthorized",
    });
  });

  it("an answer that is not JSON is bad_response (403: forbidden)", async () => {
    stubFetch(() => new Response("<html>oops</html>", { status: 200 }));
    expect(await callApi("GET", "/api/admin/x")).toEqual({
      ok: false,
      kind: "bad_response",
    });
    stubFetch(() => new Response("no", { status: 403 }));
    expect(await callApi("GET", "/api/admin/x")).toEqual({
      ok: false,
      kind: "forbidden",
    });
  });

  it("an unknown kind in a failure is a server failure", async () => {
    stubFetch(() => Response.json({ kind: "weird" }, { status: 500 }));
    expect(await callApi("GET", "/api/admin/x")).toEqual({
      ok: false,
      kind: "server",
    });
  });

  it("a lost connection is no_answer", async () => {
    stubFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    expect(await callApi("GET", "/api/admin/x")).toEqual({
      ok: false,
      kind: "no_answer",
    });
  });

  it("gives up after 15 s with no_answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    stubFetch(
      (_input, init) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(new Error("aborted")),
          ),
        ),
    );
    const pending = callApi("GET", "/api/admin/x");
    await vi.advanceTimersByTimeAsync(14_999);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ ok: false, kind: "no_answer" });
  });
});
