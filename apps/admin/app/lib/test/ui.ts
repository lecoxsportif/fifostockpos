import { act, screen, within } from "@testing-library/react";
import { vi } from "vitest";

/**
 * With fake timers (`vi.useFakeTimers({ toFake: FAKE })`) Testing Library's `findBy` and
 * `waitFor` cannot wait, so a test lets the pending promises run with this.
 */
export const FAKE = ["setTimeout", "clearTimeout", "Date"] as const;

export async function settle(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++)
    await act(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    });
}

/** Moves the fake clock forward and lets the answers of the requests it started arrive. */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await settle();
}

/** The card (article) of the row whose item text is `text`. */
export function cardOf(text: string | RegExp): HTMLElement {
  const el = screen.getByText(text);
  const article = el.closest("article");
  if (!article) throw new Error(`No card around ${String(text)}`);
  return article;
}

export const inCard = (card: HTMLElement) => within(card);

/** Sets `document.visibilityState` and tells the page. */
export function setTabVisible(visible: boolean): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** Everything the page wrote to the console while `run` ran. */
export async function captureConsole(
  run: () => Promise<void>,
): Promise<string> {
  const lines: string[] = [];
  const spies = (["log", "info", "warn", "error", "debug"] as const).map(
    (level) =>
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(
          args
            .map((a) => (typeof a === "string" ? a : JSON.stringify(a)))
            .join(" "),
        );
      }),
  );
  try {
    await run();
  } finally {
    for (const s of spies) s.mockRestore();
  }
  return lines.join("\n");
}
