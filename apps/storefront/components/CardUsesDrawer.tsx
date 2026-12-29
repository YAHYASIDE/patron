'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { CARD_USES, cardUsesWith, cardsHref, loadCardBrands, type CardUse, type CardUseId } from '@/lib/card-uses';
import { SECTIONS } from '@/lib/sections';
import { useLang, useT } from '@/lib/i18n';
import { CategoriesIcon, ChevronIcon, CloseIcon } from './icons';

/**
 * زر «الأقسام» وقائمته الجانبية (طلب المالك): أقسام الاستخدام (ألعاب، اشتراكات، ترفيه، عمل…)،
 * كل قسم يفتح بطاقات الدول الأخرى المصفّاة به (/cards?use=…)، ومعه رابط القسم المقابل في المتجر.
 * تنزلق من جهة البداية (اليمين في العربية)، وتُغلق بـ Escape أو بالضغط خارجها، ويبقى التركيز داخلها.
 */

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** الأقسام التي فيها بطاقات مع عددها؛ قبل وصول القائمة تُعرض الأقسام المعروفة بلا عدد. */
export function useCardUses(enabled = true): { uses: Array<{ use: CardUse; count: number | null }>; ready: boolean } {
  const lang = useLang();
  const [counts, setCounts] = useState<Array<{ use: CardUse; count: number }> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    loadCardBrands()
      .then((list) => alive && setCounts(cardUsesWith(list)))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [enabled, lang]);
  if (counts) return { uses: counts, ready: true };
  return { uses: CARD_USES.filter((u) => u.id !== 'other').map((use) => ({ use, count: null })), ready: false };
}

function Drawer({ current, onClose, q }: { current?: CardUseId | null; onClose: () => void; q?: string }) {
  const t = useT();
  const panel = useRef<HTMLDivElement>(null);
  const { uses } = useCardUses();

  // Escape يغلق، وTab يدور داخل القائمة، والصفحة خلفها لا تتحرك
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !panel.current) return;
      const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
    };
  }, [onClose]);

  const row = (here: boolean) =>
    `flex min-h-[52px] min-w-0 flex-1 items-center gap-3 rounded-xl px-2.5 py-1.5 transition hover:bg-[rgb(var(--surface-2))] ${
      here ? 'bg-teal/10 text-teal' : ''
    }`;

  // في بوابة على الجسم: الشريط العلوي يطمس ما خلفه (backdrop-blur) فيحبس العناصر الثابتة داخله
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div aria-hidden className="uses-backdrop absolute inset-0 bg-ink-950/50" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="uses-title"
        className="uses-panel surface absolute inset-y-0 start-0 flex w-[min(22rem,88vw)] flex-col rounded-e-3xl shadow-float"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[rgb(var(--line))] px-4 py-3">
          <div className="min-w-0">
            <h2 id="uses-title" className="text-lg font-extrabold">
              {t('الأقسام')}
            </h2>
            <p className="text-xs text-muted">{t('بطاقات الدول الأخرى حسب الاستخدام')}</p>
          </div>
          <button
            data-autofocus
            onClick={onClose}
            aria-label={t('إغلاق')}
            className="grid h-10 w-10 flex-none place-items-center rounded-xl text-muted hover:bg-[rgb(var(--surface-2))]"
          >
            <CloseIcon size={20} />
          </button>
        </div>

        <nav aria-label={t('الأقسام')} className="min-h-0 flex-1 overflow-y-auto p-2">
          <ul className="grid gap-0.5">
            <li>
              <Link
                href={cardsHref(null, q)}
                onClick={onClose}
                aria-current={current === null ? 'page' : undefined}
                className={row(current === null)}
              >
                <span aria-hidden className="grid h-9 w-9 flex-none place-items-center rounded-lg bg-[rgb(var(--surface-2))] text-lg">
                  🌍
                </span>
                <span className="min-w-0 flex-1 font-bold">{t('كل البطاقات')}</span>
                <ChevronIcon size={18} className="flex-none text-muted ltr:rotate-180" />
              </Link>
            </li>
            {uses.map(({ use, count }) => {
              const here = current === use.id;
              const local = use.section ? SECTIONS.find((s) => s.id === use.section) : undefined;
              return (
                <li key={use.id} className="rounded-xl">
                  <Link
                    href={cardsHref(use.id, q)}
                    onClick={onClose}
                    aria-current={here ? 'page' : undefined}
                    className={row(here)}
                  >
                    <span aria-hidden className="grid h-9 w-9 flex-none place-items-center rounded-lg bg-[rgb(var(--surface-2))] text-lg">
                      {use.emoji}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block font-bold">{t(use.label)}</span>
                      <span className="block truncate text-xs text-muted">{t(use.hint)}</span>
                    </span>
                    {count !== null && (
                      <span className="tnum flex-none rounded-full bg-[rgb(var(--surface-2))] px-2 py-0.5 text-xs font-bold text-muted">
                        {count}
                      </span>
                    )}
                  </Link>
                  {local && (
                    // القسم المقابل في المتجر (شحن مباشر وبطاقات محلية)
                    <Link
                      href={`/products?s=${local.id}`}
                      onClick={onClose}
                      className="-mt-1 ms-[3.4rem] inline-flex min-h-9 items-center gap-1 text-xs font-bold text-teal hover:underline"
                    >
                      {t('في المتجر: {section}', { section: t(local.label) })}
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </div>,
    document.body,
  );
}

/**
 * زر «الأقسام» مع قائمته. compact: أيقونة فقط (يبقى الاسم للقارئ الصوتي).
 * q: البحث المكتوب في صفحة البطاقات، يبقى عند اختيار قسم.
 */
export default function CardUsesButton({
  className = '',
  compact = false,
  current,
  q,
}: {
  className?: string;
  compact?: boolean;
  current?: CardUseId | null;
  q?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    // التركيز يعود إلى الزر الذي فتح القائمة
    requestAnimationFrame(() => button.current?.focus());
  }, []);
  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={compact ? t('الأقسام') : undefined}
        className={className}
      >
        <CategoriesIcon size={20} className="flex-none" />
        {!compact && <span>{t('الأقسام')}</span>}
      </button>
      {open && <Drawer current={current} onClose={close} q={q} />}
    </>
  );
}
