import { AdminApiError } from "../admin/api";
import { makeFakeAdminApi } from "../admin/testing/fake-api";
import { FakeStore } from "../auth/testing/harness";
import { PUSH_TOKEN_KEY } from "./constants";
import type { PermissionState, PushDevice } from "./device";
import { createPushRegistrar } from "./registrar";

const TOKEN = "ExponentPushToken[abc123]";
const PROJECT = "11111111-2222-3333-4444-555555555555";

function fakeDevice(
  permission: PermissionState,
  afterPrompt?: PermissionState,
) {
  const calls: string[] = [];
  const device: PushDevice = {
    prepare: jest.fn(async () => void calls.push("prepare")),
    getPermission: jest.fn(async () => permission),
    requestPermission: jest.fn(async () => {
      calls.push("request");
      return afterPrompt ?? "granted";
    }),
    getToken: jest.fn(async (projectId: string) => {
      calls.push(`token:${projectId}`);
      return TOKEN;
    }),
    onTap: jest.fn(() => () => undefined),
    takeLaunchTap: jest.fn(async () => null),
  };
  return { device, calls };
}

function setup(
  permission: PermissionState,
  opts: { afterPrompt?: PermissionState; projectId?: string | null } = {},
) {
  const { device, calls } = fakeDevice(permission, opts.afterPrompt);
  const api = makeFakeAdminApi();
  api.onRequest(
    { method: "POST", path: "rpc/" },
    { status: 200, body: "uuid" },
  );
  const store = new FakeStore();
  const registrar = createPushRegistrar({
    device,
    api,
    store,
    projectId: () => (opts.projectId === undefined ? PROJECT : opts.projectId),
  });
  return { device, calls, api, store, registrar };
}

beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));
afterEach(() => jest.restoreAllMocks());

describe("register", () => {
  it("creates the channel, asks once, then stores the token on the server and locally", async () => {
    const { registrar, calls, api, store } = setup("undetermined");
    await expect(registrar.register()).resolves.toBe("registered");
    expect(calls).toEqual(["prepare", "request", `token:${PROJECT}`]);
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]).toMatchObject({
      method: "POST",
      path: "rpc/register_device_token",
      body: { p_token: TOKEN },
    });
    expect(store.data.get(PUSH_TOKEN_KEY)).toBe(TOKEN);
  });

  it("does not ask again when the permission is already granted", async () => {
    const { registrar, device } = setup("granted");
    await expect(registrar.register()).resolves.toBe("registered");
    expect(device.requestPermission).not.toHaveBeenCalled();
  });

  it("opening the app again sends the same token (the server keeps one row per token)", async () => {
    const { registrar, api } = setup("granted");
    await registrar.register();
    await registrar.register();
    expect(api.requests.map((r) => r.body)).toEqual([
      { p_token: TOKEN },
      { p_token: TOKEN },
    ]);
  });

  it("when the Admin denies the prompt: no error, no token, no server call", async () => {
    const { registrar, api, store, device } = setup("undetermined", {
      afterPrompt: "denied",
    });
    await expect(registrar.register()).resolves.toBe("denied");
    expect(device.getToken).not.toHaveBeenCalled();
    expect(api.requests).toEqual([]);
    expect(store.keys()).toEqual([]);
  });

  it("when the permission was denied earlier it does not prompt again", async () => {
    const { registrar, device, api } = setup("denied");
    await expect(registrar.register()).resolves.toBe("denied");
    expect(device.requestPermission).not.toHaveBeenCalled();
    expect(api.requests).toEqual([]);
  });

  it("without an EAS project id it touches nothing: no channel, no prompt", async () => {
    const { registrar, device, api } = setup("undetermined", {
      projectId: null,
    });
    await expect(registrar.register()).resolves.toBe("unavailable");
    expect(device.prepare).not.toHaveBeenCalled();
    expect(device.requestPermission).not.toHaveBeenCalled();
    expect(api.requests).toEqual([]);
  });

  it("offline: reports failed without throwing and stores nothing locally", async () => {
    const store = new FakeStore();
    const api = makeFakeAdminApi();
    api.onRequest(
      { path: "rpc/register_device_token" },
      new AdminApiError("offline"),
    );
    const registrar = createPushRegistrar({
      device: fakeDevice("granted").device,
      api,
      store,
      projectId: () => PROJECT,
    });
    await expect(registrar.register()).resolves.toBe("failed");
    expect(store.keys()).toEqual([]);
  });

  it("the device failing (no token available) is a failed registration, not a crash", async () => {
    const { registrar, device } = setup("granted");
    (device.getToken as jest.Mock).mockRejectedValue(new Error("no FCM"));
    await expect(registrar.register()).resolves.toBe("failed");
  });

  it("two overlapping calls register once", async () => {
    const { registrar, device } = setup("granted");
    await Promise.all([registrar.register(), registrar.register()]);
    expect(device.getToken).toHaveBeenCalledTimes(1);
  });

  it("never logs the token", async () => {
    const { registrar, device } = setup("granted");
    (device.getToken as jest.Mock).mockRejectedValue(
      new Error(`failed for ${TOKEN}`),
    );
    await registrar.register();
    expect(
      JSON.stringify((console.warn as jest.Mock).mock.calls),
    ).not.toContain("abc123");
  });
});

describe("unregister (sign-out)", () => {
  it("removes this device's row and forgets the token", async () => {
    const { registrar, api, store } = setup("granted");
    await registrar.register();
    await registrar.unregister();
    expect(api.requests.at(-1)).toMatchObject({
      method: "POST",
      path: "rpc/unregister_device_token",
      body: { p_token: TOKEN },
    });
    expect(store.keys()).toEqual([]);
  });

  it("with no stored token it calls nothing", async () => {
    const { registrar, api } = setup("granted");
    await registrar.unregister();
    expect(api.requests).toEqual([]);
  });

  it("offline: never throws and still forgets the local token", async () => {
    const store = new FakeStore();
    store.data.set(PUSH_TOKEN_KEY, TOKEN);
    const api = makeFakeAdminApi();
    api.onRequest(
      { path: "rpc/unregister_device_token" },
      new AdminApiError("offline"),
    );
    const registrar = createPushRegistrar({
      device: fakeDevice("granted").device,
      api,
      store,
      projectId: () => PROJECT,
    });
    await expect(registrar.unregister()).resolves.toBeUndefined();
    expect(store.keys()).toEqual([]);
  });
});
