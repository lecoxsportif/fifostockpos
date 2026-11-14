export interface ValidationIssue {
  path: PropertyKey[];
  message: string;
}

/** A write was refused before anything was stored. */
export class ValidationError extends Error {
  readonly issues: readonly ValidationIssue[];
  constructor(issues: readonly ValidationIssue[]) {
    super(
      `Invalid data: ${issues.map((i) => `${i.path.map(String).join(".") || "(input)"}: ${i.message}`).join("; ")}`,
    );
    this.name = "ValidationError";
    this.issues = issues;
  }
}

/** Sign-out was refused because records are still waiting to upload. */
export class PendingUploadsError extends Error {
  readonly pending: number;
  constructor(pending: number) {
    super(`${pending} record(s) have not been uploaded yet`);
    this.name = "PendingUploadsError";
    this.pending = pending;
  }
}

/** The local database belongs to another user; only clearLocalData gets past this. */
export class DifferentUserError extends Error {
  constructor() {
    super("This phone holds data of another user. Clear it before signing in.");
    this.name = "DifferentUserError";
  }
}

/** A retryable upload failure: thrown from uploadData so the SDK calls it again. */
export class TransientUploadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientUploadError";
  }
}

/** The local photo file of a failed Makola submission is gone, so it cannot be retried. */
export class PhotoFileMissingError extends Error {
  constructor() {
    super("The photo file is no longer on this phone");
    this.name = "PhotoFileMissingError";
  }
}
