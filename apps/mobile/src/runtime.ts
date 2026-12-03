import type { AuthSession } from "./db";
import { createAdminApi, type AdminApi } from "./admin/api";
import type { PushSource } from "./admin/realtime/push";
import { createRealtimeTransport } from "./admin/realtime/transport";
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

let pushSource: PushSource | null | undefined;

/**
 * The push source of the Admin lists (#165), or null when Realtime is off
 * (`EXPO_PUBLIC_REALTIME=off`) or the backend is not configured: the screens then poll every 10 s.
 * It opens a socket only for a signed-in, active Admin, and closes it when the session ends or
 * stops being Admin.
 */
export function getPushSource(): PushSource | null {
  if (pushSource !== undefined) return pushSource;
  // Expo inlines this only when written out literally.
  if (process.env.EXPO_PUBLIC_REALTIME === "off") return (pushSource = null);
  let config: ReturnType<typeof readConfig>;
  try {
    config = readConfig();
  } catch {
    return (pushSource = null);
  }
  const auth = getAuthService();
  const isAdmin = () => {
    const state = auth.getState();
    return state.status === "signedIn" && state.access === "admin";
  };
  const transport = createRealtimeTransport({
    supabaseUrl: config.supabaseUrl,
    supabaseAnonKey: config.supabaseAnonKey,
    getAccessToken: () => auth.session.getAccessToken(),
  });
  auth.subscribe(() => {
    if (!isAdmin()) transport.closeAll();
  });
  pushSource = {
    subscribe(onSignal, onConnected) {
      // A Buyer or Cashier never opens a socket; the screen stays on its poll.
      if (!isAdmin()) throw new Error("Realtime is for Admin sessions only");
      return transport.subscribe(onSignal, onConnected);
    },
  };
  return pushSource;
}

/** `undefined` restores the default; `null` turns push off. */
export function setPushSourceForTests(
  next: PushSource | null | undefined,
): void {
  pushSource = next;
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
  return {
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
