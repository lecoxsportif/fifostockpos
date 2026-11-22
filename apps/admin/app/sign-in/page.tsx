import { redirect } from "next/navigation";
import { getAccess } from "../lib/auth/access";
import { DEFAULT_NEXT } from "../lib/auth/constants";
import { safeNext } from "../lib/auth/safe-next";
import { SignInForm } from "./sign-in-form";

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  // Cookies that fail the Admin check just show the form, so there is no redirect loop
  if ((await getAccess()).kind === "admin") redirect(DEFAULT_NEXT);
  const { next } = await searchParams;
  return (
    <main>
      <h1>Sign in</h1>
      <SignInForm next={safeNext(next)} />
    </main>
  );
}
