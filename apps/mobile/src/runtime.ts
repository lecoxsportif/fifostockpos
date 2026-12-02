import type { AuthSession } from "./db";
import { createAdminApi, type AdminApi } from "./admin/api";
import { logBackendOnce } from "./db/backend-line";
import { readConfig } from "./db/config";
import { readVariant } from "./db/variant";
import { readEasProjectId } from "./notifications/config";
import type { PushDevice } from "./notifications/device";
import {
  createPushRegistrar,
  type PushRegistrar,
} from "./notifications/registrar";
import {
  createAuthService,
  createGoTrueClient,
  createSecureStore,
  type AuthService,
  type DataLayerPort,
} from "./auth";

let service: AuthService | null = null;

/** The one auth service of the app process (tests install a fake-backed one). */
export function getAuthService(): AuthService {
  service ??= createDefaultService();
  return service;
}

export function setAuthServiceForTests(next: AuthService | null): void {
  service = next;
}

function createDefaultService(): AuthService {
  const config = readConfig();
  logBackendOnce(readVariant(), config);
  return createAuthService({
    client: createGoTrueClient({
      supabaseUrl: config.supabaseUrl,
      supabaseAnonKey: config.supabaseAnonKey,
    }),
    store: createSecureStore(),
    // Sign-out of an Admin removes this phone's push token row (best effort, #61).
    onAdminSignOut: () => getPushRegistrar().unregister(),
    createDataLayer: (session: AuthSession): DataLayerPort => {
      // Loaded on first use only: it pulls in the native SDK (not available in Jest).
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const sdk: typeof import("./db/powersync") = require("./db/powersync");
      return sdk.createPowerSyncDataLayer(session, config);
    },
  });
}

let adminApi: AdminApi | null = null;

/** The one REST helper of the Admin screens (the user's own token, never the local database). */
export function getAdminApi(): AdminApi {
  if (!adminApi) {
    const config = readConfig();
    adminApi = createAdminApi({
      supabaseUrl: config.supabaseUrl,
      supabaseAnonKey: config.supabaseAnonKey,
      session: getAuthService().session,
    });
  }
  return adminApi;
}

export function setAdminApiForTests(next: AdminApi | null): void {
  adminApi = next;
}

/** A phone (or build) without the native notification module: asks for nothing, shows nothing. */
const UNSUPPORTED_DEVICE: PushDevice = {
  prepare: async () => undefined,
  getPermission: async () => "denied",
  requestPermission: async () => "denied",
  getToken: async () => {
    throw new Error("Push notifications are not available in this build");
  },
  onTap: () => () => undefined,
  takeLaunchTap: async () => null,
};

/**
 * The real device, loaded on first use: expo-notifications is a native module that Jest does not
 * have, and a build made before it was added must keep working, so a failed load is an
 * unsupported device and never an error.
 */
function createLazyPushDevice(): PushDevice {
  let real: PushDevice | null = null;
  const get = (): PushDevice => {
    if (real === null) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const mod: typeof import("./notifications/expo") = require("./notifications/expo");
        real = mod.createExpoPushDevice();
      } catch {
        real = UNSUPPORTED_DEVICE;
      }
    }
    return real;
  };
  const device: PushDevice = {
    prepare: () => get().prepare(),
    getPermission: () => get().getPermission(),
    requestPermission: () => get().requestPermission(),
    getToken: (projectId) => get().getToken(projectId),
    // A broken notification module must never break the app: no taps, no launch tap.
    onTap: (handler) => {
      try {
        return get().onTap(handler);
      } catch {
        return () => undefined;
      }
    },
    takeLaunchTap: () =>
      get()
        .takeLaunchTap()
        .catch(() => null),
  };
  // The local notifications of #163 exist only when the native module loaded: without it the
  // stale-upload scheduler never starts (no watch, no prompt, nothing scheduled).
  if (get().scheduleLocal) {
    device.prepareStaleChannel = () =>
      get().prepareStaleChannel?.() ?? Promise.resolve();
    device.scheduleLocal = (n) => get().scheduleLocal?.(n) ?? Promise.resolve();
    device.cancelLocal = (id) => get().cancelLocal?.(id) ?? Promise.resolve();
  }
  return device;
}

let pushDevice: PushDevice | null = null;
let pushRegistrar: PushRegistrar | null = null;

export function getPushDevice(): PushDevice {
  pushDevice ??= createLazyPushDevice();
  return pushDevice;
}

export function setPushDeviceForTests(next: PushDevice | null): void {
  pushDevice = next;
  pushRegistrar = null;
}

/** Registers the Admin's phone for the low-stock push (#61), through the Admin REST helper. */
export function getPushRegistrar(): PushRegistrar {
  pushRegistrar ??= createPushRegistrar({
    device: getPushDevice(),
    api: {
      request: (method, path, opts) =>
        getAdminApi().request(method, path, opts),
    },
    store: createSecureStore(),
    projectId: readEasProjectId,
  });
  return pushRegistrar;
}

export function setPushRegistrarForTests(next: PushRegistrar | null): void {
  pushRegistrar = next;
}
