import {
  createContext,
  useMemo,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AppState } from "react-native";
import type { AuthService } from "./service";
import type { Access, AuthState, DataLayerPort } from "./types";

/** Where the "app came back to the foreground" event comes from (injected in tests). */
export interface AppStateSource {
  subscribe(onActive: () => void): () => void;
  /** Every change, true when the app is in the foreground (#163). Absent in older fakes. */
  subscribeChanges?(onChange: (active: boolean) => void): () => void;
}

export const reactNativeAppState: AppStateSource = {
  subscribe(onActive) {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") onActive();
    });
    return () => sub?.remove();
  },
  subscribeChanges(onChange) {
    const sub = AppState.addEventListener("change", (s) =>
      onChange(s === "active"),
    );
    return () => sub?.remove();
  },
};

const AuthContext = createContext<AuthService | null>(null);

export function AuthProvider({
  service,
  appState = reactNativeAppState,
  children,
}: {
  service: AuthService;
  appState?: AppStateSource;
  children: ReactNode;
}) {
  useEffect(() => {
    let alive = true;
    service.start().then(() => (alive ? service.startBackground() : undefined));
    const unsubscribe = appState.subscribe(() => {
      void service.onForeground();
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [service, appState]);

  return (
    <AuthContext.Provider value={service}>{children}</AuthContext.Provider>
  );
}

export function useAuthService(): AuthService {
  const service = useContext(AuthContext);
  if (!service) throw new Error("AuthProvider is missing");
  return service;
}

export function useAuthState(): AuthState {
  const service = useAuthService();
  return useSyncExternalStore(service.subscribe, service.getState);
}

/** The local data layer of a Cashier or Buyer; null when there is none. */
export function useDataLayer(): DataLayerPort | null {
  const service = useAuthService();
  const state = useAuthState();
  return useMemo(() => service.getDataLayer(), [service, state]);
}

/** The route a user belongs on. */
export function homeHref(state: AuthState): string {
  if (state.status !== "signedIn") return "/sign-in";
  return homeOf(state.access);
}

export function homeOf(access: Access): string {
  switch (access) {
    case "cashier":
      return "/pos";
    case "buyer":
      return "/intake";
    case "admin":
      return "/admin";
    default:
      return "/no-access";
  }
}
