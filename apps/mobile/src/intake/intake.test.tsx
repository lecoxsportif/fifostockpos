import {
  act,
  fireEvent,
  renderRouter,
  screen,
  testRouter,
} from "expo-router/testing-library";
import { AuthError } from "../auth/types";
import {
  ACCOUNTS,
  makeEnv,
  seedStore,
  type Account,
  type Env,
} from "../auth/testing/harness";
import {
  resetCameraMock,
  setPermission,
} from "../components/LiveCamera/testing/camera-mock";
import { setAdminApiForTests, setAuthServiceForTests } from "../runtime";
import { makeFakeAdminApi } from "../admin/testing/fake-api";

/* eslint-disable @typescript-eslint/no-require-imports */
// #28: /intake/melchior is the scanner now, and #29: /intake/makola is the live
// camera, so both need the camera mock (and the LiveCamera file and location mocks).
jest.mock(
  "expo-camera",
  () => require("../components/LiveCamera/testing/camera-mock").expoCameraMock,
);
jest.mock(
  "expo-location",
  () =>
    require("../components/LiveCamera/testing/location-mock").expoLocationMock,
);
jest.mock(
  "expo-file-system",
  () =>
    require("../components/LiveCamera/testing/files-mock").expoFileSystemMock,
);
jest.mock(
  "expo-image-manipulator",
  () =>
    require("../components/LiveCamera/testing/manipulator-mock")
      .expoManipulatorMock,
);
/* eslint-enable @typescript-eslint/no-require-imports */
beforeEach(() => {
  resetCameraMock();
  setPermission("granted");
});

/** Waits for the screen of a route: a camera (Melchior, Makola), or a placeholder. */
const arrived = (path: string) =>
  path === "/intake/melchior" || path === "/intake/makola"
    ? screen.findByTestId("camera-preview")
    : path === "/intake/submissions"
      ? screen.findByText("No submissions yet.")
      : screen.findByText("This screen is not built yet.");

async function mount(env: Env, url = "/intake") {
  setAuthServiceForTests(env.service);
  return renderRouter("./app", { initialUrl: url });
}

async function mountAs(
  who: Account | null,
  setup?: (env: Env) => void,
  url = "/intake",
) {
  const env = makeEnv();
  if (who) seedStore(env.store, who);
  setup?.(env);
  await mount(env, url);
  return env;
}

const mountBuyer = (setup?: (env: Env) => void, url = "/intake") =>
  mountAs(ACCOUNTS.buyer, setup, url);

beforeEach(() => setAdminApiForTests(makeFakeAdminApi()));
afterEach(() => {
  setAuthServiceForTests(null);
  setAdminApiForTests(null);
});

const press = (name: string) =>
  fireEvent.press(screen.getByRole("button", { name }));
const buttons = () =>
  screen.getAllByRole("button").map((b) => b.props.accessibilityLabel);
const minHeightOf = (el: { props: { style?: unknown } }) => {
  const flat = ([] as unknown[])
    .concat(el.props.style)
    .flat(5)
    .filter(Boolean) as { minHeight?: number }[];
  return Math.max(0, ...flat.map((s) => s.minHeight ?? 0));
};

/** Makes the fake layer emit through handles the test controls. */
function controlled(env: Env) {
  const h = {
    pending: null as null | ((n: number) => void),
    failed: null as null | ((rows: unknown[]) => void),
    unsubPending: jest.fn(),
    unsubFailed: jest.fn(),
  };
  env.layer.watchPendingCount.mockImplementation((cb) => {
    h.pending = cb;
    return h.unsubPending;
  });
  env.layer.failedUploads.watch.mockImplementation((cb) => {
    h.failed = cb;
    return h.unsubFailed;
  });
  return h;
}
const emit = (fn: null | ((n: number) => void), n: number) =>
  act(async () => fn?.(n));
const emitFailed = (fn: null | ((r: unknown[]) => void), n: number) =>
  act(async () => fn?.(Array.from({ length: n }, (_, i) => ({ id: `f${i}` }))));

describe("A. screen content", () => {
  it("A: heading, email, prompt, buttons in order, hints", async () => {
    await mountBuyer();
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(
      screen.getByText("Signed in as buyer@fifostockpos.test"),
    ).toBeTruthy();
    expect(screen.getByText("Choose how you are buying")).toBeTruthy();
    expect(buttons()).toEqual([
      "Melchior",
      "Makola",
      "My submissions",
      "Change password",
      "Sign out",
    ]);
    expect(screen.getByText("Scan a barcode at a retail store")).toBeTruthy();
    expect(screen.getByText("Take a photo at the market")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Melchior" }).props.accessibilityHint,
    ).toBe("Scan a barcode at a retail store");
    expect(
      screen.getByRole("button", { name: "Makola" }).props.accessibilityHint,
    ).toBe("Take a photo at the market");
    expect(screen.getByRole("header", { name: "Intake home" })).toBeTruthy();
  });

  it("A: touch targets and accessibility roles", async () => {
    await mountBuyer();
    await screen.findByText("Intake home");
    for (const b of screen.getAllByRole("button")) {
      expect(b.props.accessibilityLabel).toBeTruthy();
      expect(minHeightOf(b)).toBeGreaterThanOrEqual(48);
    }
    for (const name of ["Melchior", "Makola"])
      expect(
        minHeightOf(screen.getByRole("button", { name })),
      ).toBeGreaterThanOrEqual(96);
  });

  it("A: shows no price, cost, stock or other user's data", async () => {
    await mountBuyer();
    await screen.findByText("Intake home");
    expect(screen.queryByText(/price|cost|bstockb|margin|GHS/i)).toBeNull();
    expect(screen.queryByText(/buyer2|cashier|admin@/i)).toBeNull();
  });
});

describe("B. navigation", () => {
  it.each([
    ["Melchior", "/intake/melchior"],
    ["Makola", "/intake/makola"],
    ["My submissions", "/intake/submissions"],
  ])("B: %s opens its screen and leaving returns", async (name, path) => {
    await mountBuyer();
    await screen.findByText("Intake home");
    await press(name);
    expect(await arrived(path)).toBeTruthy();
    if (path === "/intake/melchior") {
      await press("Close scanner");
    }
    // Makola opens its live camera, which has no heading (#29).
    if (path !== "/intake/makola")
      expect(screen.getByRole("header", { name })).toBeTruthy();
    expect(screen).toHavePathname(path);
    await press(path === "/intake/makola" ? "Cancel" : "Back");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
  });

  it.each(["/intake/melchior", "/intake/makola", "/intake/submissions"])(
    "B: hardware back from %s returns to /intake",
    async (path) => {
      await mountBuyer();
      await screen.findByText("Intake home");
      await testRouter.push(path);
      await arrived(path);
      await testRouter.back();
      expect(await screen.findByText("Intake home")).toBeTruthy();
      expect(screen).toHavePathname("/intake");
    },
  );

  it("B: a cold start on the Makola camera, Cancel lands on /intake", async () => {
    await mountBuyer(undefined, "/intake/makola");
    await screen.findByTestId("camera-preview");
    await press("Cancel");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
  });

  it("B: a cold start on My submissions, Back lands on /intake", async () => {
    await mountBuyer(undefined, "/intake/submissions");
    await screen.findByText("No submissions yet.");
    await press("Back");
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
  });

  it("B: two quick taps push one entry", async () => {
    await mountBuyer();
    await screen.findByText("Intake home");
    const b = screen.getByRole("button", { name: "Melchior" });
    await fireEvent.press(b);
    await fireEvent.press(b);
    await arrived("/intake/melchior");
    await testRouter.back();
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen).toHavePathname("/intake");
  });

  it("B: after returning, the count line shows the current value", async () => {
    let h!: ReturnType<typeof controlled>;
    await mountBuyer((env) => (h = controlled(env)));
    await screen.findByText("Intake home");
    await emit(h.pending, 2);
    await press("Melchior");
    await arrived("/intake/melchior");
    await emit(h.pending, 5);
    await testRouter.back();
    await screen.findByText("Intake home");
    expect(screen.getByText("5 waiting to upload")).toBeTruthy();
  });
});

describe("C. role guard", () => {
  const routes = ["/intake/melchior", "/intake/makola", "/intake/submissions"];
  const headings = ["Melchior", "Makola", "My submissions"];
  const users: Array<[string, Account | null, string]> = [
    ["signed out", null, "/sign-in"],
    ["cashier", ACCOUNTS.cashier, "/pos"],
    ["admin", ACCOUNTS.admin, "/admin"],
    ["no access", ACCOUNTS.inactive, "/no-access"],
  ];
  it.each(
    users.flatMap(([n, a, h]) => routes.map((r) => [n, r, h, a] as const)),
  )("C: %s opening %s ends on %s", async (_n, route, home, a) => {
    await mountAs(a, undefined, route);
    await act(async () => {});
    await act(async () => {});
    expect(screen).toHavePathname(home);
    for (const t of headings)
      expect(screen.queryByRole("header", { name: t })).toBeNull();
    expect(screen.queryByText("This screen is not built yet.")).toBeNull();
  });

  it.each(
    [ACCOUNTS.buyer, ACCOUNTS.buyer2].flatMap((a) =>
      routes.map((r) => [a.email, r, a] as const),
    ),
  )("C: buyer %s opening %s stays", async (_e, route, a) => {
    await mountAs(a, undefined, route);
    expect(await arrived(route)).toBeTruthy();
    expect(screen).toHavePathname(route);
  });

  it.each([
    ["cashier", ACCOUNTS.cashier, "POS home"],
    ["admin", ACCOUNTS.admin, "Admin home"],
  ] as const)("C: the %s home has only Sign out", async (_n, a, title) => {
    await mountAs(a, undefined, "/");
    await screen.findByText(title);
    expect(buttons()).toEqual(["Change password", "Sign out"]);
    for (const t of ["Melchior", "Makola", "My submissions"])
      expect(screen.queryByText(t)).toBeNull();
  });
});

describe("D. waiting-to-upload count", () => {
  it("D: 0 shows All synced", async () => {
    await mountBuyer();
    expect(await screen.findByText("All synced")).toBeTruthy();
    // The sync header says "Nothing waiting to upload" (#35); no "N waiting" count.
    expect(screen.queryByText(/^\d+ waiting to upload$/)).toBeNull();
  });

  it.each([1, 2, 3, 120])("D: %i shows the exact text", async (n) => {
    await mountBuyer((env) =>
      env.layer.watchPendingCount.mockImplementation((cb) => {
        cb(n);
        return jest.fn();
      }),
    );
    // Twice now: the Intake home and the sync header (#35).
    expect(await screen.findAllByText(`${n} waiting to upload`)).toHaveLength(
      2,
    );
    expect(screen.queryByText("All synced")).toBeNull();
  });

  it("D: live changes 3, 0, 1 without remounting", async () => {
    let h!: ReturnType<typeof controlled>;
    await mountBuyer((env) => (h = controlled(env)));
    await screen.findByText("Intake home");
    await emit(h.pending, 3);
    expect(screen.getByText("3 waiting to upload")).toBeTruthy();
    await emitFailed(h.failed, 0);
    await emit(h.pending, 0);
    expect(screen.queryByText(/waiting/)).toBeNull();
    expect(screen.getByText("All synced")).toBeTruthy();
    await emit(h.pending, 1);
    expect(screen.getByText("1 waiting to upload")).toBeTruthy();
    expect(screen.queryByText("All synced")).toBeNull();
  });

  it("D: before the first value there is no count line", async () => {
    let h!: ReturnType<typeof controlled>;
    await mountBuyer((env) => (h = controlled(env)));
    await screen.findByText("Intake home");
    expect(h.pending).not.toBeNull();
    expect(screen.queryByText("All synced")).toBeNull();
    expect(screen.queryByText(/waiting to upload/)).toBeNull();
  });

  it("D: without a data layer the screen renders with no count, no alert", async () => {
    await mountBuyer((env) => {
      jest.spyOn(env.service, "getDataLayer").mockReturnValue(null);
    });
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen.queryByText("All synced")).toBeNull();
    expect(screen.queryByText(/waiting to upload/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("D: a watch that throws shows no count and no error text", async () => {
    await mountBuyer((env) => {
      env.layer.watchPendingCount.mockImplementation(() => {
        throw new Error("boom");
      });
    });
    expect(await screen.findByText("Intake home")).toBeTruthy();
    expect(screen.queryByText("All synced")).toBeNull();
    expect(screen.queryByText(/waiting to upload|error|boom/i)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("D: leaving the screen unsubscribes once; a late value is harmless", async () => {
    let h!: ReturnType<typeof controlled>;
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    await mountBuyer((env) => (h = controlled(env)));
    await screen.findByText("Intake home");
    await press("Sign out");
    await screen.findByLabelText("Email");
    // Two subscribers now: the Intake home and the sync header (#35).
    expect(h.unsubPending).toHaveBeenCalledTimes(2);
    expect(h.unsubFailed).toHaveBeenCalledTimes(2);
    await emit(h.pending, 9);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("D: the count line is a polite live region", async () => {
    await mountBuyer();
    const line = await screen.findByText("All synced");
    expect(line.props.accessibilityLiveRegion).toBe("polite");
  });
});

describe("E. failed uploads line", () => {
  it("E: 0 failed rows show nothing", async () => {
    await mountBuyer();
    await screen.findByText("All synced");
    expect(screen.queryByText(/failed to upload/)).toBeNull();
  });

  it("E: 1 failed and pending 0 shows the line, not All synced", async () => {
    await mountBuyer((env) =>
      env.layer.failedUploads.watch.mockImplementation((cb) => {
        cb([{ id: "f" }]);
        return jest.fn();
      }),
    );
    expect(
      await screen.findByText("1 failed to upload. See My submissions."),
    ).toBeTruthy();
    expect(screen.queryByText("All synced")).toBeNull();
  });

  it("E: 3 failed and pending 2 shows both lines", async () => {
    await mountBuyer((env) => {
      env.layer.watchPendingCount.mockImplementation((cb) => {
        cb(2);
        return jest.fn();
      });
      env.layer.failedUploads.watch.mockImplementation((cb) => {
        cb([{}, {}, {}]);
        return jest.fn();
      });
    });
    // Twice now: the Intake home and the sync header (#35).
    expect(await screen.findAllByText("2 waiting to upload")).toHaveLength(2);
    expect(
      screen.getByText("3 failed to upload. See My submissions."),
    ).toBeTruthy();
  });

  it("E: the line is plain text, updates live and clears", async () => {
    let h!: ReturnType<typeof controlled>;
    await mountBuyer((env) => (h = controlled(env)));
    await screen.findByText("Intake home");
    await emit(h.pending, 0);
    await emitFailed(h.failed, 1);
    const line = screen.getByText("1 failed to upload. See My submissions.");
    expect(line.props.accessibilityRole).toBeUndefined();
    expect(line.props.onPress).toBeUndefined();
    expect(buttons()).toEqual([
      "Melchior",
      "Makola",
      "My submissions",
      "Change password",
      "Sign out",
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
    await emitFailed(h.failed, 0);
    expect(screen.queryByText(/failed to upload/)).toBeNull();
    expect(screen.getByText("All synced")).toBeTruthy();
  });
});

describe("F. offline", () => {
  it("F: renders fully, no alert, no offline or error text, no network call", async () => {
    const env = await mountBuyer((e) => {
      e.client.failAll = new AuthError("offline");
      e.layer.connect.mockRejectedValue(new Error("offline"));
    });
    expect(await screen.findByText("Intake home")).toBeTruthy();
    await act(async () => {});
    const calls = env.client.calls;
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/offline|error/i)).toBeNull();
    for (const [name, path] of [
      ["Melchior", "/intake/melchior"],
      ["Makola", "/intake/makola"],
      ["My submissions", "/intake/submissions"],
    ]) {
      await press(name);
      await arrived(path);
      expect(screen).toHavePathname(path);
      await testRouter.back();
      await screen.findByText("Intake home");
    }
    expect(env.client.calls).toBe(calls);
  });
});
