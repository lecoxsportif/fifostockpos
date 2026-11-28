"use client";

import { useActionState } from "react";
import { changePassword } from "../../lib/auth/actions";
import {
  PASSWORD_MSG,
  type ChangePasswordState,
} from "../../lib/auth/password-change";

const INITIAL: ChangePasswordState = {};

function Field({
  id,
  label,
  autoComplete,
  error,
}: {
  id: string;
  label: string;
  autoComplete: string;
  error?: string;
}) {
  return (
    <div>
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        name={id}
        type="password"
        autoComplete={autoComplete}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

/** A plain form with a server action: it also works without client JavaScript. */
export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePassword, INITIAL);
  return (
    <form action={action} noValidate>
      <h2>Change password</h2>
      {state.done && <p role="status">{PASSWORD_MSG.changed}</p>}
      {state.formError && <p role="alert">{state.formError}</p>}
      <Field
        id="current_password"
        label="Current password"
        autoComplete="current-password"
        error={state.currentError}
      />
      <Field
        id="new_password"
        label="New password"
        autoComplete="new-password"
        error={state.newError}
      />
      <Field
        id="repeat_password"
        label="Repeat new password"
        autoComplete="new-password"
        error={state.repeatError}
      />
      <button type="submit" disabled={pending}>
        Change password
      </button>
    </form>
  );
}
