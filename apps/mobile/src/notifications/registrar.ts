import type { AdminApi } from "../admin/api";
import type { KeyValueStore } from "../auth/types";
import { PUSH_TOKEN_KEY, REGISTER_PATH, UNREGISTER_PATH } from "./constants";
import type { PushDevice } from "./device";

/**
 * - registered: the server has a row for this device
 * - unavailable: no EAS project id yet; nothing was asked or sent
 * - denied: the Admin did not allow notifications; the app works as before, nothing is stored
 * - failed: offline or a server error; tried again the next time the Admin screens open
 */
export type RegisterResult = "registered" | "unavailable" | "denied" | "failed";

export interface PushRegistrar {
  /** Admin only: the caller (PushRegistration) never calls this for anyone else. */
  register(): Promise<RegisterResult>;
  /** Removes this device's server row (sign-out). Never throws. */
  unregister(): Promise<void>;
}

export interface RegistrarOptions {
  device: PushDevice;
  api: Pick<AdminApi, "request">;
  store: KeyValueStore;
  /** null when the EAS project id is not set yet. */
  projectId: () => string | null;
}

export function createPushRegistrar(opts: RegistrarOptions): PushRegistrar {
  const { device, api, store } = opts;
  let inflight: Promise<RegisterResult> | null = null;

  async function doRegister(): Promise<RegisterResult> {
    const projectId = opts.projectId();
    if (projectId === null) return "unavailable";
    try {
      await device.prepare();
      let permission = await device.getPermission();
      if (permission === "undetermined")
        permission = await device.requestPermission();
      if (permission !== "granted") return "denied";
      const token = await device.getToken(projectId);
      await api.request("POST", REGISTER_PATH, { body: { p_token: token } });
      await store.setItem(PUSH_TOKEN_KEY, token);
      return "registered";
    } catch (e) {
      // Never log the token or a response body; the error name is enough.
      console.warn(
        `Push registration failed (${e instanceof Error ? e.name : "error"})`,
      );
      return "failed";
    }
  }

  return {
    register() {
      inflight ??= doRegister().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    async unregister() {
      try {
        const token = await store.getItem(PUSH_TOKEN_KEY);
        if (token === null) return;
        try {
          await api.request("POST", UNREGISTER_PATH, {
            body: { p_token: token },
          });
        } finally {
          await store.deleteItem(PUSH_TOKEN_KEY);
        }
      } catch (e) {
        console.warn(
          `Push unregistration failed (${e instanceof Error ? e.name : "error"})`,
        );
      }
    },
  };
}
