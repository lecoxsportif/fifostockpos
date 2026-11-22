import { redirect } from "next/navigation";
import { getAccess } from "../lib/auth/access";
import {
  DEFAULT_NEXT,
  SIGN_IN_PATH,
  UNAVAILABLE_PATH,
} from "../lib/auth/constants";
import { SignOutButton } from "../lib/auth/sign-out-button";

export default async function AdminOnlyPage() {
  const access = await getAccess();
  if (access.kind === "signed-out") redirect(SIGN_IN_PATH);
  if (access.kind === "unavailable") redirect(UNAVAILABLE_PATH);
  if (access.kind === "admin") redirect(DEFAULT_NEXT);
  return (
    <main>
      <p>This area is for Admins.</p>
      <SignOutButton />
    </main>
  );
}
