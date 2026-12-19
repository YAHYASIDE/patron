'use client';

import { useT } from '@/lib/i18n';
import { DEFERRED_NOTICE } from '@/lib/deferred';
import { ClockIcon } from './discovery-icons';

/** تنبيه التسليم المؤجَّل: يظهر حين يختار الزبون منتجًا «يُسلَّم خلال ساعة» أو يضيفه، وفي صفحة الدفع. */
export default function DeferredNotice({ text = DEFERRED_NOTICE }: { text?: string }) {
  const t = useT();
  return (
    <p role="note" className="flex items-start gap-2 rounded-xl border border-warn/40 bg-warn/10 p-3 text-sm font-semibold leading-relaxed">
      <ClockIcon size={16} className="mt-0.5 flex-none" />
      <span>{t(text)}</span>
    </p>
  );
}
