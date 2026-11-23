import Link from "next/link";
import { MSG_SESSION_ENDED } from "../constants";

/** Shown when the server says the session is over. What the Admin typed stays on the page. */
export function SessionEnded() {
  return (
    <div role="alert" className="notice notice-error">
      <span>{MSG_SESSION_ENDED}</span> <Link href="/sign-in">Sign in</Link>
    </div>
  );
}
