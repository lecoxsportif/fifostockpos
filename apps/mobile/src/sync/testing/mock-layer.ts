import { act } from "@testing-library/react-native";
import { DISCONNECTED_STATUS, type SyncStatusInfo } from "../../db/types";
import type { FailedUploadRow } from "../../db";
import type { Env } from "../../auth/testing/harness";

/** One watch member of the mock layer: emits on demand, hands out counted unsubscribes. */
function channel<T>(mock: jest.Mock, initial: T | undefined) {
  const callbacks = new Set<(value: T) => void>();
  const unsubs: jest.Mock[] = [];
  mock.mockImplementation((cb: (value: T) => void) => {
    callbacks.add(cb);
    if (initial !== undefined) cb(initial);
    const unsub = jest.fn(() => {
      callbacks.delete(cb);
    });
    unsubs.push(unsub);
    return unsub;
  });
  return {
    emit: (value: T) =>
      act(async () => [...callbacks].forEach((cb) => cb(value))),
    /** Calls back without act (a late value after unmount). */
    emitRaw: (value: T) => [...callbacks].forEach((cb) => cb(value)),
    unsubs,
    subscriptions: () => unsubs.length,
    active: () => callbacks.size,
    allUnsubscribed: () =>
      unsubs.length > 0 && unsubs.every((u) => u.mock.calls.length > 0),
  };
}

export const CONNECTED: SyncStatusInfo = {
  ...DISCONNECTED_STATUS,
  connected: true,
};
export const OFFLINE: SyncStatusInfo = { ...DISCONNECTED_STATUS };

export function failedRow(
  over: Partial<FailedUploadRow> = {},
): FailedUploadRow {
  return {
    id: "f1",
    tableName: "sales",
    recordId: "rec-1",
    op: "PUT",
    payload: "{}",
    errorCode: null,
    errorMessage: null,
    httpStatus: null,
    reason: "rejected",
    failedAt: "2026-11-14T10:00:00.000Z",
    ...over,
  };
}

/** Takes over the watch members of `env.layer`; status, pending, failed and oldest start as given. */
export function controlLayer(
  env: Env,
  initial: {
    status?: SyncStatusInfo;
    pending?: number | undefined;
    failed?: FailedUploadRow[] | undefined;
    oldest?: string | null | undefined;
  } = {},
) {
  let current = initial.status ?? CONNECTED;
  env.layer.status.mockImplementation(() => ({ ...current }));
  const status = channel<SyncStatusInfo>(env.layer.watchStatus, current);
  const emitStatus = (patch: Partial<SyncStatusInfo>) => {
    current = { ...current, ...patch };
    return status.emit(current);
  };
  return {
    status,
    emitStatus,
    pending: channel<number>(
      env.layer.watchPendingCount,
      "pending" in initial ? initial.pending : 0,
    ),
    failed: channel<FailedUploadRow[]>(
      env.layer.failedUploads.watch,
      "failed" in initial ? initial.failed : [],
    ),
    oldest: channel<string | null>(
      env.layer.watchOldestQueuedAt,
      "oldest" in initial ? initial.oldest : null,
    ),
    all() {
      return [this.status, this.pending, this.failed, this.oldest];
    },
  };
}
