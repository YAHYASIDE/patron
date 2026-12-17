'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError } from './api';
import { cart, type CartItem } from './cart';
import { tNow } from './i18n';

/** كل كم تتحدّث صفحات الزبون وحدها، ما دامت ظاهرة أمامه. */
export const LIVE_MS = 20_000;

/**
 * يستدعي `tick` كل `every` ملّي ثانية ما دامت الصفحة ظاهرة، وفور عودة الزبون إليها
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
 * Client-side data fetching with loading/error, and a manual reload. The page
 * also refreshes itself quietly (no spinner, errors ignored) every LIVE_MS while
 * it is visible, so a delivered order or a new balance shows without a tap.
 */
export function useFetch<T>(fn: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(fn, deps);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    run()
      .then((d) => alive && setData(d))
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : tNow('حدث خطأ غير متوقّع.')))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, tick]);

  // تحديث صامت: نفس المحتوى يبقى نفس الكائن، والفشل لا يمحو الصفحة
  const quiet = useCallback(() => {
    run()
      .then((d) => setData((prev) => (JSON.stringify(prev) === JSON.stringify(d) ? prev : d)))
      .catch(() => undefined);
  }, [run]);
  useLive(quiet);

  return { data, loading, error, reload: () => setTick((t) => t + 1) };
}

// the server snapshot must be the same reference every call, or React warns
const NO_ITEMS: CartItem[] = [];

/** Subscribe to the cart store; re-renders on any change. */
export function useCart(): { items: CartItem[]; count: number; total: { amount: number; currency: string } } {
  const items = useSyncExternalStore(
    cart.subscribe,
    () => cart.items(),
    () => NO_ITEMS,
  );
  return {
    items,
    count: items.reduce((n, i) => n + i.quantity, 0),
    total: {
      amount: items.reduce((s, i) => s + parseFloat(i.unitPrice) * i.quantity, 0),
      currency: items[0]?.currency ?? 'USD',
    },
  };
}
