"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { callApi } from "../../../lib/data/client";
import { PasswordField } from "../../../lib/ui/password-field";
import { SessionEnded } from "../../../lib/ui/session-ended";
import { mapUserError } from "../../../lib/users/errors";
import {
  ROLES,
  ROLE_LABEL,
  roleText,
  validateEmail,
  validatePassword,
  validateRole,
  type UserRole,
} from "../../../lib/users/model";

/** `/users/new`. The typed text lives here, so a failed request never clears it. */
export function NewUser() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [emailTaken, setEmailTaken] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const emailError = emailTaken
    ? "A user with this email already exists"
    : submitted
      ? validateEmail(email)
      : null;
  const passwordError = submitted ? validatePassword(password) : null;
  const roleError = submitted ? validateRole(role) : null;

  async function create() {
    // A ref, not state: two clicks in the same frame send one request
    if (busyRef.current) return;
    setSubmitted(true);
    setFormError(null);
    setCreated(null);
    if (
      validateEmail(email) ||
      validatePassword(password) ||
      validateRole(role)
    )
      return;
    busyRef.current = true;
    setBusy(true);
    const sent = email.trim();
    try {
      const res = await callApi<{ email?: string; role?: string }>(
        "POST",
        "/api/admin/users",
        { action: "create", email: sent, password, role },
      );
      if (res.ok) {
        const made = res.data ?? {};
        const madeRole = (made.role ?? role) as UserRole;
        setSessionEnded(false);
        setCreated(
          `User created: ${made.email ?? sent.toLowerCase()}, ${roleText(madeRole)}`,
        );
        setPassword("");
        setSubmitted(false);
        setEmailTaken(false);
        return;
      }
      const mapped = mapUserError(res);
      if (mapped.session) setSessionEnded(true);
      else if (mapped.duplicate) setEmailTaken(true);
      else setFormError(mapped.message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>New user</h1>
      <p>
        <Link href="/users">Back to users</Link>
      </p>
      {sessionEnded ? <SessionEnded /> : null}
      {formError ? <p role="alert">{formError}</p> : null}
      <div role="status" aria-live="polite">
        {created ? <p className="label">{created}</p> : null}
      </div>
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <div>
          <label htmlFor="user-email">Email</label>
          <input
            id="user-email"
            type="email"
            value={email}
            autoComplete="off"
            autoCapitalize="none"
            aria-invalid={emailError ? true : undefined}
            aria-describedby={emailError ? "user-email-error" : undefined}
            onChange={(e) => {
              setEmail(e.target.value);
              setEmailTaken(false);
              setCreated(null);
            }}
          />
          {emailError ? (
            <p id="user-email-error" role="alert" className="field-error">
              {emailError}
            </p>
          ) : null}
        </div>
        <PasswordField
          id="user-password"
          label="Temporary password"
          value={password}
          onChange={(v) => {
            setPassword(v);
            setCreated(null);
          }}
          error={passwordError}
        />
        <fieldset className="radio-row">
          <legend>Role</legend>
          {ROLES.map((r) => (
            <label key={r} className="radio">
              <input
                type="radio"
                name="user-role"
                checked={role === r}
                onChange={() => {
                  setRole(r);
                  setCreated(null);
                }}
              />
              {ROLE_LABEL[r]}
            </label>
          ))}
        </fieldset>
        {roleError ? (
          <p role="alert" className="field-error">
            {roleError}
          </p>
        ) : null}
        <div className="actions">
          <button type="submit" disabled={busy}>
            {busy ? "Creating..." : "Create"}
          </button>
        </div>
      </form>
    </main>
  );
}
