// Stand-ins for `next/headers` and `next/navigation` in the tests. Use them with
//   vi.mock("next/headers", async () => (await import("../test/next-mocks")).headersMock);
//   vi.mock("next/navigation", async () => (await import("../test/next-mocks")).navigationMock);

export class Redirect extends Error {
  /** The same shape as Next's own redirect error */
  public readonly digest: string;
  constructor(public readonly url: string) {
    super(`NEXT_REDIRECT ${url}`);
    this.digest = `NEXT_REDIRECT;replace;${url};307;`;
  }
}

export interface CookieWrite {
  name: string;
  value: string;
  options: Record<string, unknown>;
}

export const store = {
  cookies: new Map<string, string>(),
  writes: [] as CookieWrite[],
  headers: new Headers(),
  /** The addresses `useRouter().push` and `replace` were called with */
  navigations: [] as string[],
};

export function resetStore(): void {
  store.cookies.clear();
  store.navigations.length = 0;
  store.writes.length = 0;
  store.headers = new Headers();
}

export const headersMock = {
  cookies: async () => ({
    get: (name: string) =>
      store.cookies.has(name)
        ? { name, value: store.cookies.get(name) as string }
        : undefined,
    set: (
      name: string,
      value: string,
      options: Record<string, unknown> = {},
    ) => {
      store.writes.push({ name, value, options });
      if (options.maxAge === 0) store.cookies.delete(name);
      else store.cookies.set(name, value);
    },
  }),
  headers: async () => store.headers,
};

export const navigationMock = {
  redirect: (url: string) => {
    throw new Redirect(url);
  },
  usePathname: () => store.headers.get("x-test-pathname") ?? "/",
  useRouter: () => ({
    push: (url: string) => void store.navigations.push(url),
    replace: (url: string) => void store.navigations.push(url),
    back: () => void store.navigations.push("back"),
  }),
};

/** The URL a promise redirects to; fails if it does anything else. */
export async function redirectOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof Redirect) return e.url;
    throw e;
  }
  throw new Error("Expected a redirect, but there was none");
}
