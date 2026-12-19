'use client';

import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n';
import { badgeText, noticeText } from '@/lib/deferred';
import { request } from '@/lib/api';
import { ClockIcon } from './discovery-icons';

/**
 * تنبيه التسليم المؤجَّل: يظهر حين يختار الزبون منتجًا «يُسلَّم خلال …» أو يضيفه، وفي صفحة الدفع. `minutes`: المهلة التي
 * ضبطها المالك (من صفحة المنتج أو من الإعداد العام)؛ `text`: نص آخر بالشكل نفسه.
 */
export default function DeferredNotice({ minutes, text }: { minutes?: number | null; text?: string }) {
  const t = useT();
  const n = noticeText(minutes);
  return (
    <p role="note" className="flex items-start gap-2 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm font-semibold leading-relaxed">
      <ClockIcon size={16} className="mt-0.5 flex-none" />
      <span>{text ? t(text) : t(n.ar, n.vars)}</span>
    </p>
  );
}

/** نص الشارة «يُسلَّم خلال …» مترجمًا، بالمهلة المضبوطة. */
export function useDeferredBadge() {
  const t = useT();
  return (minutes?: number | null) => {
    const b = badgeText(minutes);
    return t(b.ar, b.vars);
  };
}

/** مهلة التسليم المؤجَّل من الإعداد العام (للدفع، حيث لا تصل صفحة المنتج). null حتى تصل. */
export function useDeferredMinutes(active: boolean) {
  const [minutes, setMinutes] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    request<{ enabled: boolean; timeoutMinutes: number }>('/catalog/deferred-delivery')
      .then((r) => alive && setMinutes(r.timeoutMinutes))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [active]);
  return minutes;
}
