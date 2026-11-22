"use client";

import { useActionState } from "react";
import { signIn } from "../lib/auth/actions";
import type { SignInState } from "../lib/auth/sign-in-state";

const INITIAL: SignInState = { email: "" };

export function SignInForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signIn, INITIAL);
  return (
    <form action={action} noValidate>
      <input type="hidden" name="next" value={next} />
      {state.formError && <p role="alert">{state.formError}</p>}
      <div>
        <label htmlFor="email">Email</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          defaultValue={state.email}
          aria-describedby={state.emailError ? "email-error" : undefined}
        />
        {state.emailError && (
          <p id="email-error" role="alert">
            {state.emailError}
          </p>
        )}
      </div>
      <div>
        <label htmlFor="password">Password</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          aria-describedby={state.passwordError ? "password-error" : undefined}
        />
        {state.passwordError && (
          <p id="password-error" role="alert">
            {state.passwordError}
          </p>
        )}
      </div>
      <button type="submit" disabled={pending}>
        Sign in
      </button>
    </form>
  );
}
