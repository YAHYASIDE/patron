'use client';

import { useEffect, useRef, useState } from 'react';
import { useT, tNow } from '@/lib/i18n';
import { catalog } from '@/lib/api';
import { play } from '@/lib/sounds';
import { isSingleCode, redeemLink, regionOf, type RedeemSource } from '@/lib/redeem-links';
import { BoltIcon, CheckIcon } from '@/components/icons';
import { WhatsAppMark } from '@/components/WhatsAppHelp';

export type Revealed = { resultType: string; value: string };

/** A short gift note with the code, in the customer's language, for WhatsApp's contact picker. */
export function giftLink(product: string, code: string): string {
  const text = [tNow('هدية لك 🎁'), product, tNow('الكود: {code}', { code })].join('\n');
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/**
 * Revealed codes of one order item: each one copyable, and (a code, not a
 * message from the shop) sendable to a friend on WhatsApp as a gift (#24).
 * مع productId: زر «فعّل في …» يفتح صفحة التفعيل الرسمية للعلامة (lib/redeem-links.ts).
 */
export default function CodeList({ values, product, productId }: { values: Revealed[]; product: string; productId?: string }) {
  const t = useT();
  const [copied, setCopied] = useState<number | null>(null);
  const [source, setSource] = useState<RedeemSource | null>(null);
  const [toast, setToast] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // علامة المنتج ودولته من الكتالوج العام (يُطلب برقم المنتج فقط، والكود لا يغادر الصفحة)
  const hasCode = values.some((r) => r.resultType !== 'message' && isSingleCode(r.value));
  useEffect(() => {
    if (!productId || !hasCode) return;
    let live = true;
    catalog
      .product(productId)
      .then((p) => {
        if (!live) return;
        const meta = (p.metadata ?? {}) as { cardBrand?: { key?: unknown }; area?: { code?: unknown } };
        setSource({
          sku: p.sku,
          gameSlug: p.game?.slug ?? null,
          cardBrand: typeof meta.cardBrand?.key === 'string' ? meta.cardBrand.key : null,
          area: typeof meta.area?.code === 'string' ? meta.area.code : null,
        });
      })
      // منتج أُخفي من المتجر: يبقى زر النسخ وحده
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [productId, hasCode]);
  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  // ينسخ الكود دون انتظار، فيبقى فتح الرابط داخل لمسة الزبون (وإلا منعه المتصفح)
  function copyForRedeem(value: string) {
    navigator.clipboard?.writeText(value).catch(() => undefined);
    play('success');
    setToast(true);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(false), 3500);
  }

  async function copy(i: number, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      play('success');
      setCopied(i);
      setTimeout(() => setCopied((c) => (c === i ? null : c)), 1800);
    } catch {
      /* no clipboard (http, old browser): the code stays selectable */
    }
  }

  return (
    <div className="mt-3 space-y-2">
      {values.map((r, i) => {
        const message = r.resultType === 'message';
        const link = !message && source ? redeemLink(source, r.value) : null;
        return (
          <div key={i} className="surface-2 rounded-xl px-3 py-2.5">
            {/* a code reads left to right in a monospace face; a message from the shop is plain text */}
            <div
              dir={message ? undefined : 'ltr'}
              className={'select-all break-all text-[15px] font-bold ' + (message ? 'break-words' : 'font-mono')}
            >
              {r.value}
            </div>
            {!message && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  onClick={() => copy(i, r.value)}
                  className="surface inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-bold"
                >
                  {copied === i ? <CheckIcon size={14} className="text-ok" /> : null}
                  {copied === i ? t('تم النسخ') : t('نسخ')}
                </button>
                {link && (
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    referrerPolicy="no-referrer"
                    onClick={() => copyForRedeem(r.value.trim())}
                    data-redeem={link.brand}
                    className="btn-brand inline-flex min-h-10 items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-bold"
                  >
                    <BoltIcon size={14} />
                    {t('فعّل في {app}', { app: link.app })}
                  </a>
                )}
                <a
                  href={giftLink(product, r.value)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#1FA855] px-3 py-1.5 text-xs font-bold text-white"
                >
                  <WhatsAppMark size={14} />
                  {t('أرسله لصديق')}
                </a>
              </div>
            )}
            {link && regionOf(source ?? {}) && (
              <p className="mt-1.5 text-xs text-muted">{t('البطاقة تعمل فقط بحساب من نفس دولة البطاقة')}</p>
            )}
          </div>
        );
      })}
      {toast && (
        <div
          role="status"
          className="fixed inset-x-4 bottom-24 z-50 mx-auto max-w-sm rounded-xl bg-[rgb(var(--text))] px-4 py-3 text-center text-sm font-bold text-[rgb(var(--bg))] shadow-float"
        >
          {t('نُسخ الكود. الصقه إن لم يظهر تلقائيًا')}
        </div>
      )}
    </div>
  );
}
