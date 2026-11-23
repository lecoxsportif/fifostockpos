"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { formatClock } from "../../lib/approvals/format";
import { FLAG_TYPES, TYPE_LABEL, type FlagType } from "../../lib/flags/model";
import { useFlagList, type FlagList } from "../../lib/flags/use-flag-list";
import { useResolve } from "../../lib/flags/use-resolve";
import { useTabVisible } from "../../lib/use-tab-visible";
import { SessionEnded } from "../../lib/ui/session-ended";
import { FlagCard, ResolveSection } from "./flag-card";

type Mode = "open" | "history";

const emptyText = (view: Mode, filtered: boolean) =>
  view === "open"
    ? filtered
      ? "No open flags of this type"
      : "No open flags"
    : filtered
      ? "No resolved flags of this type"
      : "No resolved flags yet";

/** A choice that is marked by a tick and a state as well as by colour. */
function Choice({
  label,
  selected,
  role,
  onClick,
}: {
  label: string;
  selected: boolean;
  role: "tab" | "button";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role={role === "tab" ? "tab" : undefined}
      aria-selected={role === "tab" ? selected : undefined}
      aria-pressed={role === "button" ? selected : undefined}
      aria-current={selected ? "true" : undefined}
      className={selected ? "choice choice-on" : "choice"}
      onClick={onClick}
    >
      {selected ? <span aria-hidden="true">{"✓ "}</span> : null}
      {label}
    </button>
  );
}

/** `/flags`: Open and History, with a type filter, polling and the Resolve form. */
export function FlagsView() {
  const visible = useTabVisible();
  const [view, setView] = useState<Mode>("open");
  const [type, setType] = useState<FlagType | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [sessionEnded, setSessionEnded] = useState(false);

  const list = useFlagList({
    status: view === "open" ? "open" : "resolved",
    type,
    enabled: visible && !sessionEnded,
    onFail: (f) => {
      if (f.kind === "unauthorized") setSessionEnded(true);
    },
  });

  const resolver = useResolve({
    onSessionEnded: () => setSessionEnded(true),
    onDone: (message, change) => {
      setResult(message);
      if (change.resolved) list.drop(change.flagId);
      if (change.reload) list.reload();
    },
  });

  return (
    <main>
      <h1>Flags</h1>
      {sessionEnded ? <SessionEnded /> : null}
      <div aria-live="polite">
        {result === null ? null : (
          <div className="notice">
            <span>{result}</span>{" "}
            <button type="button" onClick={() => setResult(null)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      <div role="tablist" aria-label="Flag views" className="choices">
        <Choice
          role="tab"
          label="Open"
          selected={view === "open"}
          onClick={() => setView("open")}
        />
        <Choice
          role="tab"
          label="History"
          selected={view === "history"}
          onClick={() => setView("history")}
        />
      </div>
      <div role="group" aria-label="Type" className="choices">
        <Choice
          role="button"
          label="All"
          selected={type === null}
          onClick={() => setType(null)}
        />
        {FLAG_TYPES.map((t) => (
          <Choice
            key={t}
            role="button"
            label={TYPE_LABEL[t]}
            selected={type === t}
            onClick={() => setType(t)}
          />
        ))}
      </div>
      <FlagListView
        list={list}
        view={view}
        filtered={type !== null}
        renderActions={(id) =>
          view === "open" ? (
            <ResolveSection flagId={id} resolver={resolver} />
          ) : null
        }
      />
    </main>
  );
}

function FlagListView({
  list,
  view,
  filtered,
  renderActions,
}: {
  list: FlagList;
  view: Mode;
  filtered: boolean;
  renderActions: (id: string) => ReactNode;
}) {
  if (list.phase === "loading") return <p role="status">Loading...</p>;
  if (list.phase === "error")
    return (
      <div>
        <p role="alert">Could not load flags</p>
        <button type="button" onClick={list.retry}>
          Try again
        </button>
      </div>
    );
  return (
    <div className="stack">
      {list.refreshFailed && list.lastOk ? (
        <p role="alert">{`Could not refresh. Showing the list from ${formatClock(list.lastOk)}.`}</p>
      ) : null}
      {list.rows.length === 0 ? <p>{emptyText(view, filtered)}</p> : null}
      {list.rows.map((flag) => (
        <FlagCard key={flag.id} flag={flag}>
          <p>
            <Link href={`/flags/${flag.id}`}>View record</Link>
          </p>
          {renderActions(flag.id)}
        </FlagCard>
      ))}
      {list.moreError ? <p role="alert">Could not load more flags</p> : null}
      {list.hasMore ? (
        <div className="actions">
          <button
            type="button"
            disabled={list.loadingMore}
            onClick={list.loadMore}
          >
            {list.loadingMore ? "Loading..." : "Load more"}
          </button>
        </div>
      ) : null}
      {list.lastOk ? <p>{`Updated ${formatClock(list.lastOk)}`}</p> : null}
    </div>
  );
}
