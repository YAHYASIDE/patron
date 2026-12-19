'use client';

import { useEffect, useState } from 'react';
import { ApiError, request } from './api';
import { useMe } from './session';

/**
 * سعر الجملة للمندوب: POST /agent/prices (صلاحية agents.self). سعر خاص بالحساب، فلا يمرّ بقوائم الكتالوج
 * العامة ولا يُخزَّن في ذاكرة المتصفح الوسيطة. يُرجع سعر الجملة وسعر البيع المقترح (سعر الزبون) والربح بينهما،
 * ولا يُرجع التكلفة أبدًا.
 */
export type WholesalePrice = { productId: string; currency: string; wholesale: string; retail: string; profit: string };

/** أقصى عدد منتجات في طلب واحد (كما يقبل الخادم). */
const BATCH = 60;
/** مدة حفظ الأسعار في الذاكرة: تكفي للتنقّل بين الفئات دون طلب جديد لكل نقرة. */
const TTL_MS = 60_000;

const cache = new Map<string, { value: WholesalePrice; until: number }>();
/** المندوب الذي لم يُفعَّل له سعر الجملة (WHOLESALE_OFF): لا نسأل مجددًا حتى إعادة تحميل الصفحة. */
let off = false;

const keyOf = (currency: string, productId: string) => `${currency}:${productId}`;

async function fetchPrices(productIds: string[], currency: string): Promise<WholesalePrice[]> {
  const out: WholesalePrice[] = [];
  for (let i = 0; i < productIds.length; i += BATCH) {
    const rows = await request<WholesalePrice[]>('/agent/prices', {
      method: 'POST',
      auth: true,
      body: { productIds: productIds.slice(i, i + BATCH), currency },
    });
    out.push(...rows);
  }
  return out;
}

/**
 * أسعار الجملة لمنتجات صفحة، لجلسة مندوب فقط. لغير المندوب (أو مندوب لم يُفعَّل له سعر الجملة) خريطة فارغة،
 * فتبقى الصفحة كما يراها الزبون.
 */
export function useWholesalePrices(productIds: string[], currency: string): Map<string, WholesalePrice> {
  const { me } = useMe();
  const isAgent = !!me?.roles?.includes('agent');
  const ids = productIds.join(',');
  const [prices, setPrices] = useState<Map<string, WholesalePrice>>(() => new Map());

  useEffect(() => {
    if (!isAgent || off || !ids || !currency) {
      setPrices(new Map());
      return;
    }
    let alive = true;
    const wanted = ids.split(',');
    const now = Date.now();
    const known = new Map<string, WholesalePrice>();
    const missing: string[] = [];
    for (const id of wanted) {
      const hit = cache.get(keyOf(currency, id));
      if (hit && hit.until > now) known.set(id, hit.value);
      else missing.push(id);
    }
    setPrices(new Map(known));
    if (missing.length === 0) return;
    fetchPrices(missing, currency)
      .then((rows) => {
        const until = Date.now() + TTL_MS;
        for (const r of rows) {
          cache.set(keyOf(currency, r.productId), { value: r, until });
          known.set(r.productId, r);
        }
        if (alive) setPrices(new Map(known));
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 403) off = true;
      });
    return () => {
      alive = false;
    };
  }, [isAgent, ids, currency]);

  return prices;
}
