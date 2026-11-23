"use client";

import { ADJUST_REASON_MAX } from "../../../../lib/constants";
import {
  CATEGORIES,
  CATEGORY_LABEL,
  validateAdjustment,
  type Category,
} from "../../../../lib/stock/change";
import type { Preview } from "../../../../lib/stock/preview";
import {
  batchLabel,
  type Batch,
  type BatchStatus,
} from "../../../../lib/stock/rows";

export interface FormState {
  batchId: string;
  category: Category | null;
  change: string;
  reason: string;
  /** `Review change` was pressed once: errors now update while typing. */
  submitted: boolean;
  step: "fields" | "preview";
  /** Made once when the form opens and sent again by every retry of this form. */
  adjustmentId: string;
  /** A call got no answer: it may have worked. */
  unknown: boolean;
  /** Failure texts from the last call. */
  errors: string[];
  notice: string | null;
  /** The batch as it was when the preview opened. */
  snapshot: { remaining: number; status: BatchStatus } | null;
  /** The checked change of the preview. */
  value: number | null;
  /** The lines of the preview, fixed when it opened (a retry shows what was confirmed). */
  preview: Preview | null;
}

export const STATUS_WORD: Record<BatchStatus, string> = {
  active: "Active",
  queued: "Queued",
  depleted: "Depleted",
};

export function AdjustForm({
  form,
  batch,
  busy,
  onChange,
  onReview,
  onEdit,
  onCancel,
  onConfirm,
}: {
  form: FormState;
  batch: Batch;
  busy: boolean;
  onChange: (patch: Partial<FormState>) => void;
  onReview: () => void;
  onEdit: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const id8 = batchLabel(batch.id);
  const checked = validateAdjustment(
    form,
    batch.quantityRemaining,
    batch.quantityPurchased,
  );
  const errors = form.submitted ? checked.errors : {};
  const failures = form.errors.map((m) => (
    <p key={m} role="alert">
      {m}
    </p>
  ));

  if (form.step === "preview" && form.value !== null && form.preview) {
    const p = form.preview;
    return (
      <div
        className="confirm-box"
        role="group"
        aria-label={`Adjust batch ${id8}`}
      >
        <p>{`Batch ${id8}: remaining changes from ${p.before} to ${p.after}`}</p>
        <p>{`Category: ${form.category ? CATEGORY_LABEL[form.category] : ""}`}</p>
        <p>{`Reason: ${form.reason.trim()}`}</p>
        <p>{`Status after: ${STATUS_WORD[p.statusAfter]}`}</p>
        <p>{`Active batch after: ${p.activeAfter === null ? "none" : batchLabel(p.activeAfter)}`}</p>
        {failures}
        <div className="actions">
          <button type="button" disabled={busy} onClick={onConfirm}>
            {busy ? "Adjusting..." : "Confirm adjustment"}
          </button>
          {form.unknown ? null : (
            <button type="button" disabled={busy} onClick={onEdit}>
              Edit
            </button>
          )}
          <button type="button" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    );
  }

  const key = (name: string) => `adjust-${batch.id}-${name}`;
  return (
    <form
      className="confirm-box"
      aria-label={`Adjust batch ${id8}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onReview();
      }}
    >
      {form.notice ? <p className="notice">{form.notice}</p> : null}
      <fieldset className="radio-row">
        <legend>Category</legend>
        {CATEGORIES.map((c) => (
          <label key={c} className="radio">
            <input
              type="radio"
              name={key("category")}
              checked={form.category === c}
              onChange={() => onChange({ category: c, errors: [] })}
            />
            {CATEGORY_LABEL[c]}
          </label>
        ))}
      </fieldset>
      {errors.category ? (
        <p role="alert" className="field-error">
          {errors.category}
        </p>
      ) : null}
      <label htmlFor={key("change")}>Change (for example -2 or +5)</label>
      <input
        id={key("change")}
        type="text"
        value={form.change}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={errors.change ? true : undefined}
        onChange={(e) => onChange({ change: e.target.value, errors: [] })}
      />
      {errors.change ? (
        <p role="alert" className="field-error">
          {errors.change}
        </p>
      ) : null}
      <label htmlFor={key("reason")}>Reason</label>
      <textarea
        id={key("reason")}
        value={form.reason}
        maxLength={ADJUST_REASON_MAX}
        aria-invalid={errors.reason ? true : undefined}
        onChange={(e) => onChange({ reason: e.target.value, errors: [] })}
      />
      {errors.reason ? (
        <p role="alert" className="field-error">
          {errors.reason}
        </p>
      ) : null}
      {failures}
      <div className="actions">
        <button type="submit" disabled={busy}>
          Review change
        </button>
        <button type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
