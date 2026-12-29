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

/** الأسعار خاصة بالحساب: المفتاح يبدأ بمعرّف المستخدم، وتُمسح كلها حين يتغيّر الحساب أو يخرج. */
const cache = new Map<string, { value: WholesalePrice; until: number }>();
/** المندوب الذي لم يُفعَّل له سعر الجملة (WHOLESALE_OFF): لا نسأل مجددًا لهذا الحساب حتى إعادة التحميل. */
let off = false;
/** الحساب الذي تخصّه الذاكرة الحالية. */
let owner: string | null = null;

/** حساب آخر (أو خروج): تُنسى أسعار الحساب السابق وعلامة «مطفأ» معًا. */
function adoptOwner(userId: string | null) {
  if (owner !== userId) {
    cache.clear();
    off = false;
    owner = userId;
  }
}

const keyOf = (userId: string, currency: string, productId: string) => `${userId}:${currency}:${productId}`;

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
  const userId = me?.id ?? null;
  const isAgent = !!me?.roles?.includes('agent');
  const ids = productIds.join(',');
  const [prices, setPrices] = useState<Map<string, WholesalePrice>>(() => new Map());

  useEffect(() => {
    adoptOwner(userId);
    if (!userId || !isAgent || off || !ids || !currency) {
      setPrices(new Map());
      return;
    }
    let alive = true;
    const wanted = ids.split(',');
    const now = Date.now();
    const known = new Map<string, WholesalePrice>();
    const missing: string[] = [];
    for (const id of wanted) {
      const hit = cache.get(keyOf(userId, currency, id));
      if (hit && hit.until > now) known.set(id, hit.value);
      else missing.push(id);
    }
    setPrices(new Map(known));
    if (missing.length === 0) return;
    fetchPrices(missing, currency)
      .then((rows) => {
        // تغيّر الحساب أثناء الطلب: لا تُحفظ أسعاره للحساب الجديد
        if (owner !== userId) return;
        const until = Date.now() + TTL_MS;
        for (const r of rows) {
          cache.set(keyOf(userId, currency, r.productId), { value: r, until });
          known.set(r.productId, r);
        }
        if (alive) setPrices(new Map(known));
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 403 && owner === userId) off = true;
      });
    return () => {
      alive = false;
    };
  }, [userId, isAgent, ids, currency]);

  return prices;
}
