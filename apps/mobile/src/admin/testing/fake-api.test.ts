import { AdminApiError } from "../api";
import { makeFakeAdminApi } from "./fake-api";

describe("makeFakeAdminApi", () => {
  it("keeps the #36 behaviour: counts, calls and a default server error", async () => {
    const api = makeFakeAdminApi({
      pending: 3,
      flags: new AdminApiError("offline"),
    });
    await expect(api.count("purchase_submissions", "a=1")).resolves.toBe(3);
    await expect(api.count("flags", "b=2")).rejects.toMatchObject({
      kind: "offline",
    });
    expect(api.calls).toEqual(["purchase_submissions?a=1", "flags?b=2"]);
    await expect(api.request("GET", "x")).rejects.toMatchObject({
      kind: "server",
    });
  });

  it("records every request, headers default {} and body as passed", async () => {
    const api = makeFakeAdminApi();
    const body = { a: 1 };
    await api.request("GET", "x").catch(() => {});
    await api
      .request("POST", "rpc/y", { headers: { H: "v" }, body })
      .catch(() => {});
    expect(api.requests).toEqual([
      { method: "GET", path: "x", headers: {}, body: undefined },
      { method: "POST", path: "rpc/y", headers: { H: "v" }, body },
    ]);
    expect(api.requests[1].body).toBe(body);
  });

  it("answers a scripted request: defaults, JSON and string bodies, headers", async () => {
    const api = makeFakeAdminApi();
    api.onRequest({ path: "a" }, {});
    api.onRequest(
      { path: "b" },
      { status: 206, headers: { "Content-Range": "0-0/5" }, body: [{ id: 1 }] },
    );
    api.onRequest({ path: "c" }, { body: "plain" });
    const a = await api.request("GET", "a");
    expect([a.status, await a.text()]).toEqual([200, ""]);
    const b = await api.request("GET", "b");
    expect(b.status).toBe(206);
    expect(b.headers.get("content-range")).toBe("0-0/5");
    expect(b.headers.get("nope")).toBeNull();
    expect(await b.text()).toBe('[{"id":1}]');
    expect(await (await api.request("GET", "c")).text()).toBe("plain");
  });

  it("matches by path prefix and case-insensitive method; first match wins", async () => {
    const api = makeFakeAdminApi();
    api.onRequest(
      { method: "post", path: "rpc/approve" },
      { status: 201, body: "first" },
    );
    api.onRequest({ path: "rpc/" }, { body: "second" });
    const first = await api.request("POST", "rpc/approve_submission");
    expect(first.status).toBe(201);
    expect(await first.text()).toBe("first");
    const second = await api.request("GET", "rpc/approve_submission");
    expect(await second.text()).toBe("second");
    await expect(api.request("GET", "other")).rejects.toMatchObject({
      kind: "server",
    });
  });

  it("throws a scripted AdminApiError", async () => {
    const api = makeFakeAdminApi();
    const err = new AdminApiError("server", undefined, {
      status: 500,
      code: "P0002",
    });
    api.onRequest({ path: "rpc/" }, err);
    await expect(api.request("POST", "rpc/x")).rejects.toBe(err);
  });

  it("hold delays request answers", async () => {
    const api = makeFakeAdminApi();
    api.onRequest({ path: "x" }, { body: "ok" });
    let release!: () => void;
    api.hold = new Promise<void>((r) => (release = r));
    let done = false;
    const p = api.request("GET", "x").then(() => (done = true));
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(false);
    release();
    await p;
    expect(done).toBe(true);
  });

  it("signStoragePath records into signs and numbers its default URLs from 1", async () => {
    const api = makeFakeAdminApi();
    expect(await api.signStoragePath("purchase-photos", "a/b.jpg", 300)).toBe(
      "https://signed.test/purchase-photos/a/b.jpg?n=1",
    );
    expect(await api.signStoragePath("b", "c", 60)).toBe(
      "https://signed.test/b/c?n=2",
    );
    expect(api.signs).toEqual([
      { bucket: "purchase-photos", path: "a/b.jpg", expiresInSeconds: 300 },
      { bucket: "b", path: "c", expiresInSeconds: 60 },
    ]);
    expect(api.signStoragePath).toHaveBeenCalledTimes(2);
  });

  it("signStoragePath throws signError when set and still records the call", async () => {
    const api = makeFakeAdminApi();
    expect(api.signError).toBeNull();
    api.signError = new AdminApiError("offline");
    await expect(api.signStoragePath("b", "c", 60)).rejects.toBe(api.signError);
    expect(api.signs).toHaveLength(1);
    api.signError = null;
    await expect(api.signStoragePath("b", "c", 60)).resolves.toContain("?n=2");
  });
});
