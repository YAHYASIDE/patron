'use client';

import { me as meApi } from '@/lib/api';
import { refreshMe } from '@/lib/session';
import { useT } from '@/lib/i18n';

// ما يقبله الخادم: حروف ومسافات وشرطة وفاصلة علوية، حتى 60
const CITY = /^[\p{L}\p{M}][\p{L}\p{M} '’-]{0,59}$/u;

/**
 * يحفظ المدينة على الحساب دون أن يعطّل التسجيل أو الطلب: الفارغ أو غير الصالح يُتجاهل،
 * وفشل الحفظ لا يظهر للزبون (يستطيع كتابتها لاحقًا من صفحة حسابه).
 */
export function saveCity(value: string) {
  const city = value.trim().replace(/\s+/g, ' ');
  if (!CITY.test(city)) return;
  void meApi.updateProfile({ city }).then(refreshMe).catch(() => undefined);
}

/** «مدينتك (اختياري)»: يرى المالك أين زبائنه. */
export default function CityField({ value, onChange, className }: {
  value: string;
  onChange: (v: string) => void;
  className: string;
}) {
  const t = useT();
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-sm font-semibold">{t('مدينتك (اختياري)')}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="address-level2"
        maxLength={60}
        placeholder={t('مثال: نواكشوط')}
        className={className}
      />
    </label>
  );
}
