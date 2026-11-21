import type { AuthSession } from "./db";
import { createAdminApi, type AdminApi } from "./admin/api";
import { logBackendOnce } from "./db/backend-line";
import { readConfig } from "./db/config";
import { readVariant } from "./db/variant";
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
