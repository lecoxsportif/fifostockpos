import { redirect } from "next/navigation";
import { requireAdmin } from "../lib/auth/access";
import { DEFAULT_NEXT } from "../lib/auth/constants";

export default async function Home() {
  await requireAdmin();
  redirect(DEFAULT_NEXT);
}
