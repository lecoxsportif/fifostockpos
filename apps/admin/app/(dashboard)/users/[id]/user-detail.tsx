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
  validatePassword,
  type AdminUser,
  type UserRole,
} from "../../../lib/users/model";
import { useUserList } from "../../../lib/users/use-user-list";

/** What the Admin is about to confirm. */
type Pending =
  | { kind: "role"; role: UserRole }
  | { kind: "reset"; password: string }
  | { kind: "deactivate" }
  | { kind: "reactivate" };

type Mode = "idle" | "choose-role" | "reset-form";

/** `/users/<id>`. The user comes from the same `list` call as the list page. */
export function UserDetail({ id }: { id: string }) {
  const { data, loading, failure, load } = useUserList();
  const found = data?.users.find((u) => u.id === id);
  if (data && found)
    return <UserActions key={found.id} initial={found} self={data.self} />;
  return (
    <main>
      <h1>User</h1>
      <p>
        <Link href="/users">Back to users</Link>
      </p>
      {loading ? <p role="status">Loading...</p> : null}
      {data && !found ? <p>This user could not be found</p> : null}
      {failure !== null ? (
        <div>
          {failure === "unauthorized" ? <SessionEnded /> : null}
          <p role="alert">Could not load the user</p>
          <button type="button" onClick={() => void load()}>
            Try again
          </button>
        </div>
      ) : null}
    </main>
  );
}

const requestBody = (id: string, p: Pending): Record<string, unknown> => {
  switch (p.kind) {
    case "role":
      return { action: "set_role", id, role: p.role };
    case "reset":
      return { action: "reset_password", id, password: p.password };
    case "deactivate":
      return { action: "set_active", id, active: false };
    case "reactivate":
      return { action: "set_active", id, active: true };
  }
};

const successText = (p: Pending): string => {
  switch (p.kind) {
    case "role":
      return `Role changed to ${ROLE_LABEL[p.role]}`;
    case "reset":
      return "Password reset";
    case "deactivate":
      return "Deactivated";
    case "reactivate":
      return "Reactivated";
  }
};

const confirmText = (email: string, p: Pending): string => {
  switch (p.kind) {
    case "role":
      return `Change ${email} to ${ROLE_LABEL[p.role]}? Their access changes at once.`;
    case "reset":
      return `Reset the password of ${email}? The old password stops working.`;
    case "deactivate":
      return `Deactivate ${email}? They will not be able to read data or sync.`;
    case "reactivate":
      return `Reactivate ${email}? They will be able to read data and sync again.`;
  }
};

function UserActions({ initial, self }: { initial: AdminUser; self: string }) {
  const [user, setUser] = useState<AdminUser>(initial);
  const [mode, setMode] = useState<Mode>("idle");
  const [password, setPassword] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const isSelf = user.id === self;

  async function confirm() {
    // A ref, not state: two clicks in the same frame send one request
    if (!pending || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    setResult(null);
    const sent = pending;
    try {
      const res = await callApi<{ role?: string }>(
        "POST",
        "/api/admin/users",
        requestBody(user.id, sent),
      );
      if (res.ok) {
        setSessionEnded(false);
        setUser((u) => ({
          ...u,
          role:
            sent.kind === "role"
              ? sent.role
              : typeof res.data?.role === "string"
                ? (res.data.role as UserRole)
                : u.role,
          active:
            sent.kind === "deactivate"
              ? false
              : sent.kind === "reactivate"
                ? true
                : u.active,
        }));
        setResult(successText(sent));
        setPending(null);
        setMode("idle");
        // The password is cleared after the answer
        if (sent.kind === "reset") {
          setPassword("");
          setSubmitted(false);
        }
        return;
      }
      const mapped = mapUserError(res);
      if (mapped.session) {
        setSessionEnded(true);
        return;
      }
      if (mapped.noAnswer) {
        // The screen stays exactly as it was (confirmation, role choice, typed password)
        setError(mapped.message);
        return;
      }
      setError(mapped.message);
      setPending(null);
      setMode("idle");
      if (sent.kind === "reset") {
        setPassword("");
        setSubmitted(false);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const clearMessages = () => {
    setResult(null);
    setError(null);
  };

  const passwordError = submitted ? validatePassword(password) : null;
  const otherRoles = ROLES.filter((r) => r !== user.role);

  return (
    <main>
      <h1>User</h1>
      <p>
        <Link href="/users">Back to users</Link>
      </p>
      {sessionEnded ? <SessionEnded /> : null}
      <section aria-label="User">
        <p className="label">{user.email}</p>
        <p>{`${roleText(user.role)} - ${user.active ? "Active" : "Inactive"}`}</p>
        {isSelf ? <p className="tag">You</p> : null}
      </section>
      <div role="status" aria-live="polite">
        {result ? <p className="label">{result}</p> : null}
      </div>
      {error ? <p role="alert">{error}</p> : null}

      {pending ? (
        <div className="confirm-box" role="group" aria-label="Confirm">
          <p className="label">{confirmText(user.email, pending)}</p>
          <div className="actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => void confirm()}
            >
              {busy ? "Working..." : "Confirm"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setPending(null);
                setError(null);
              }}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div>
          <div className="actions">
            {isSelf ? null : (
              <button
                type="button"
                aria-expanded={mode === "choose-role"}
                onClick={() => {
                  clearMessages();
                  setMode(mode === "choose-role" ? "idle" : "choose-role");
                }}
              >
                Change role
              </button>
            )}
            <button
              type="button"
              aria-expanded={mode === "reset-form"}
              onClick={() => {
                clearMessages();
                setMode(mode === "reset-form" ? "idle" : "reset-form");
              }}
            >
              Reset password
            </button>
            {isSelf ? null : user.active ? (
              <button
                type="button"
                onClick={() => {
                  clearMessages();
                  setPending({ kind: "deactivate" });
                }}
              >
                Deactivate
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  clearMessages();
                  setPending({ kind: "reactivate" });
                }}
              >
                Reactivate
              </button>
            )}
          </div>
          {isSelf ? (
            <p>
              You cannot change your own role or deactivate yourself. If you
              reset your own password, you will be signed out afterwards.
            </p>
          ) : null}
          {mode === "choose-role" && !isSelf ? (
            <div className="actions" role="group" aria-label="New role">
              {otherRoles.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setPending({ kind: "role", role: r })}
                >
                  {`Make ${ROLE_LABEL[r]}`}
                </button>
              ))}
            </div>
          ) : null}
          {mode === "reset-form" ? (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                setSubmitted(true);
                if (validatePassword(password)) return;
                setPending({ kind: "reset", password });
              }}
            >
              <PasswordField
                id="user-new-password"
                label="New temporary password"
                value={password}
                onChange={setPassword}
                error={passwordError}
              />
              <div className="actions">
                <button type="submit">Continue</button>
              </div>
            </form>
          ) : null}
        </div>
      )}
    </main>
  );
}
