"use client";

import { useEffect, useState } from "react";

const visible = () =>
  typeof document === "undefined" || document.visibilityState !== "hidden";

/** True while the browser tab is visible; polling runs only then. */
export function useTabVisible(): boolean {
  const [state, setState] = useState(visible);
  useEffect(() => {
    const onChange = () => setState(visible());
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return state;
}
