/**
 * A one-shot message handed from a form to the list (`Created <name>`, `Saved <name>`). The
 * list takes it when it gains focus.
 */
let message: string | null = null;

export function setFlash(next: string): void {
  message = next;
}

export function takeFlash(): string | null {
  const m = message;
  message = null;
  return m;
}
