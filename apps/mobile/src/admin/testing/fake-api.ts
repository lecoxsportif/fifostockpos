import { AdminApiError, type AdminApi } from "../api";

export type FakeCount = number | AdminApiError;

export interface FakeAdminApi extends AdminApi {
  /** What the next answers are: a count, or an error to throw. */
  pending: FakeCount;
  flags: FakeCount;
  /** While set, answers wait for it (a request "in flight"). */
  hold: Promise<void> | null;
  /** Every count call as `table?filter`, in order. */
  calls: string[];
  count: jest.Mock<Promise<number>, [string, string]>;
  request: jest.Mock;
}

/** A stand-in for `getAdminApi()` in tests: no network, answers are set by the test. */
export function makeFakeAdminApi(
  initial: { pending?: FakeCount; flags?: FakeCount } = {},
): FakeAdminApi {
  const api: FakeAdminApi = {
    pending: initial.pending ?? 0,
    flags: initial.flags ?? 0,
    hold: null,
    calls: [],
    count: jest.fn(async (table: string, filter: string) => {
      api.calls.push(`${table}?${filter}`);
      const hold = api.hold;
      if (hold) await hold;
      const v = table === "flags" ? api.flags : api.pending;
      if (v instanceof AdminApiError) throw v;
      return v;
    }),
    request: jest.fn(async () => {
      throw new AdminApiError("server");
    }),
  };
  return api;
}
