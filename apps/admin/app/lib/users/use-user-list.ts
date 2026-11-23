"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { callApi } from "../data/client";
import type { Fail } from "../data/types";
import type { AdminUser } from "./model";

export interface UserListAnswer {
  users: AdminUser[];
  /** The id of the signed-in Admin. */
  self: string;
}

/** The answer of `/api/admin/users`, checked, or the failure. */
export async function fetchUsers(): Promise<
  { ok: true; data: UserListAnswer } | ({ ok: false } & Fail)
> {
  const res = await callApi<UserListAnswer>("GET", "/api/admin/users");
  if (!res.ok) return res;
  if (!Array.isArray(res.data?.users) || typeof res.data.self !== "string")
    return { ok: false, kind: "bad_response" };
  return res;
}

/** Loads the user list; the newest call wins and a failure never keeps an old list. */
export function useUserList() {
  const [data, setData] = useState<UserListAnswer | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<Fail["kind"] | null>(null);
  const gen = useRef(0);
  const mounted = useRef(true);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    setLoading(true);
    setFailure(null);
    setData(null);
    const res = await fetchUsers();
    if (!mounted.current || mine !== gen.current) return;
    setLoading(false);
    if (res.ok) setData(res.data);
    else setFailure(res.kind);
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  return { data, loading, failure, load };
}
