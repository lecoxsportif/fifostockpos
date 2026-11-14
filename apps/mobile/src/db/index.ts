export { createDataLayer, type DataLayer } from "./data-layer";
export type { DataLayerOptions } from "./data-layer";
export type { FailedUploadRow } from "./connector";
export {
  DifferentUserError,
  PendingUploadsError,
  TransientUploadError,
  ValidationError,
} from "./errors";
export { readConfig, type DbConfig } from "./config";
export type { AuthSession, LocalDatabase, SyncStatusInfo } from "./types";
export { SCHEMA_DEF } from "./schema-def";
// createPowerSyncDataLayer lives in ./powersync (it loads the native SDK).
