import Link from "next/link";
import type { ReactNode } from "react";
import { requireAdmin } from "../lib/auth/access";
import { SignOutButton } from "../lib/auth/sign-out-button";
import { MainNav } from "./main-nav";

export default async function DashboardLayout({
  children,
}: {
  children: ReactNode;
}) {
  // A layout does not re-render on client navigation, so every page calls this too
  const { email } = await requireAdmin();
  return (
    <div>
      <header className="no-print">
        <MainNav />
        {email && <p>{email}</p>}
        <Link href="/account">Change password</Link>
        <SignOutButton />
      </header>
      {children}
    </div>
  );
}
