import Link from "next/link";
import type { ReactNode } from "react";
import { formatClock } from "../approvals/format";
import { SessionEnded } from "../ui/session-ended";
import type { StockList } from "./use-stock-list";

const PAGES = [
  { href: "/stock", name: "Low stock" },
  { href: "/stock/shopping-list", name: "Shopping list" },
] as const;

/** The two stock pages link to each other; the current one has `aria-current="page"`. */
export function StockLinks({ current }: { current: string }) {
  return (
    <nav aria-label="Stock pages" className="no-print">
      <ul className="inline-list">
        {PAGES.map((p) => (
          <li key={p.href}>
            <Link
              href={p.href}
              aria-current={p.href === current ? "page" : undefined}
            >
              {p.name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export const countLine = (n: number) =>
  n === 0 ? "no items" : n === 1 ? "1 item" : `${n} items`;

/** Loading, first-load error, and the results with their notices around `children`. */
export function ListFrame<T>({
  list,
  failText,
  children,
}: {
  list: StockList<T>;
  failText: string;
  children: ReactNode;
}) {
  return (
    <>
      {list.sessionEnded ? <SessionEnded /> : null}
      {list.phase === "loading" ? <p role="status">Loading...</p> : null}
      {list.phase === "error" ? (
        <div>
          <p role="alert">{failText}</p>
          <button type="button" onClick={list.retry} className="no-print">
            Try again
          </button>
        </div>
      ) : null}
      {list.phase === "ready" ? (
        <>
          {list.refreshFailed ? (
            <p role="alert">Could not refresh. Showing the last list</p>
          ) : null}
          {children}
          {list.lastOk ? (
            <p className="no-print">{`Updated ${formatClock(list.lastOk)}`}</p>
          ) : null}
        </>
      ) : null}
    </>
  );
}
