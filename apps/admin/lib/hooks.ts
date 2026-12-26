'use client';

import { useEffect, useState, useCallback } from 'react';
import { api, ApiError } from './api';

type State<T> = { data: T | null; error: string | null; loading: boolean };

/** كل كم تتحدّث الشاشة وحدها، ما دامت ظاهرة أمام المالك. */
export const LIVE_MS = 15_000;

/** نفس المحتوى؟ عندها تبقى البيانات نفس الكائن، فلا يُعاد ملء نموذج يكتب فيه المالك. */
export const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * يستدعي `tick` كل `every` ملّي ثانية ما دامت الصفحة ظاهرة، وفور العودة إليها
 * (تبديل التبويب أو فتح الهاتف). لا شيء يعمل والصفحة مخفية.
 */
export function useLive(tick: () => void, every: number | false = LIVE_MS) {
  useEffect(() => {
    if (!every) return;
    const run = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const t = setInterval(run, every);
    document.addEventListener('visibilitychange', run);
    window.addEventListener('focus', run);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', run);
      window.removeEventListener('focus', run);
    };
  }, [tick, every]);
}

/**
 * Fetch a GET endpoint on mount; re-run with reload(). The screen also refreshes
 * itself quietly (no spinner, errors ignored) every LIVE_MS while it is visible;
 * pass `{ live: false }` for a page that must not.
 */
export function useFetch<T>(path: string | null, opts: { live?: number | false } = {}): State<T> & { reload: () => void } {
  const [state, setState] = useState<State<T>>({ data: null, error: null, loading: !!path });

  const run = useCallback(() => {
    if (!path) return;
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    api
      .get<T>(path)
      .then((data) => alive && setState({ data, error: null, loading: false }))
      .catch((e: unknown) =>
        alive &&
        setState({
          data: null,
          loading: false,
          error: e instanceof ApiError ? e.message : 'تعذّر جلب البيانات',
        }),
      );
    return () => {
      alive = false;
    };
  }, [path]);

  useEffect(() => run(), [run]);

  // تحديث صامت: لا مؤشر تحميل، ولا يمحو الصفحة إن فشل مرة
  const quiet = useCallback(() => {
    if (!path) return;
    api
      .get<T>(path)
      .then((data) => setState((s) => (sameJson(s.data, data) && !s.error ? s : { data, error: null, loading: false })))
      .catch(() => undefined);
  }, [path]);
  useLive(quiet, path ? (opts.live ?? LIVE_MS) : false);

  return { ...state, reload: run };
}

/** A list endpoint may answer a bare array or a page ({ data: [...] }). */
export function rowsOf<T>(r: T[] | { data: T[] } | null | undefined): T[] {
  if (!r) return [];
  return Array.isArray(r) ? r : (r.data ?? []);
}
