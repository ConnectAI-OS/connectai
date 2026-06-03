/**
 * useAsync: a minimal data-fetching hook for the M5a surfaces.
 *
 * react-query was considered (the M5 plan recommends it for the freshness-aware
 * refetch + cache invalidation in M5b). For M5a the only data surface is a single
 * `GET /connections`, so a small hook avoids the dependency. M5b can revisit
 * adopting react-query for the feed / query / brain refetch story.
 *
 * Returns { data, error, loading, reload }. The async fn is captured in a ref so
 * a re-render that passes a new inline closure does not retrigger the effect; an
 * explicit `deps` array controls refetching, and `reload()` forces a refetch.
 *
 * No em dashes (CLAUDE.md).
 */

import { useCallback, useEffect, useRef, useState } from "react";

export interface AsyncState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
}

export function useAsync<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  deps: ReadonlyArray<unknown> = [],
): AsyncState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  const fnRef = useRef(fn);
  fnRef.current = fn;

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);
    fnRef
      .current(controller.signal)
      .then((result) => {
        if (!active) return;
        setData(result);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active || controller.signal.aborted) return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [nonce, ...deps]);

  return { data, error, loading, reload };
}
