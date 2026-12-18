import { Prisma } from '@prisma/client';

/**
 * «وضع التجربة: إظهار كل منتجات الموردين» (طلب المالك، 18 ديسمبر 2026: «أريد أن تكون كل المنتجات لدى
 * الموردين ظاهرة على متجرنا، كل شيء بدون استثناء» والمتجر ما زال قيد التجربة قبل طرحه).
 *
 * لا يغيّر هذا الوضع أي صف في قاعدة البيانات: الأنظمة الآلية تبقى تضع علاماتها وتُخفي كما كانت، والمتجر
 * وحده يقرأ الظهور بطريقة أخرى ما دام الوضع مفعّلًا. فإيقافه يعيد كل شيء كما كان فورًا، ولا يمسّ إلا ما فتحه.
 * دوال صافية؛ القراءة والحفظ في TrialModeService.
 */
export const TRIAL_KEY = 'store.trial_show_all';

/**
 * علامات «أخفاه نظام آليًا» التي يتجاوزها وضع التجربة. منتج مخفي بلا أي منها أخفاه المالك (أو حزمة
 * منتجات بانتظار قراره) فلا يظهر أبدًا.
 * - airtimeHeld: بوابة «رصيد الهاتف للدول» (رصيد Reloadly أقل من 10$ أو مجهول، تكلفة فوق نصف الرصيد، رمز PIN لم يُجرَّب)
 * - airtimeStopped / airtimeGone: مبلغ لم يعد المشغّل يعرضه
 * - keyPaused: نفد أو اختفى عند المورّد (الأقسام الكبيرة)
 * - keyPruned: مفتاح لعبة مجهولة بسعر شاذ أُخفي آليًا
 * - autoFrozen: القاعدة القديمة لهامش الربح الضعيف
 * - lockedStop: سعر مجمّد وتكلفة المورّد بلغته
 * - priceJumpStop: قفز سعر المورّد أكثر من 3 أضعاف
 * - gamesdropDraft: مسودة استيراد لم يفعّلها المالك بعد
 * - trialOnly: منتج أضافه وضع التجربة نفسه (لا يظهر إلا معه)
 */
export const TRIAL_FLAGS = [
  'airtimeHeld', 'airtimeStopped', 'airtimeGone', 'keyPaused', 'keyPruned', 'autoFrozen', 'lockedStop', 'priceJumpStop',
  'gamesdropDraft', 'trialOnly',
] as const;

/**
 * علامات تعني «لا يمكن شراؤه الآن» (نفد عند المورّد أو لم يعد يُعرض، أو سعر شرائه بلغ سعر بيعنا):
 * يظهر في وضع التجربة بعبارة «غير متوفّر حاليًا» ولا يُقبل في السلة، فلا يدفع زبون ثمن ما لا يُسلَّم.
 */
export const UNAVAILABLE_FLAGS = ['keyPaused', 'airtimeStopped', 'airtimeGone', 'lockedStop', 'priceJumpStop'] as const;

/** علامة يضعها إخفاء المالك بيده: لا يتجاوزها وضع التجربة أبدًا، ولو بقيت على المنتج علامة آلية قديمة. */
export const OWNER_HIDDEN = 'ownerHidden';

export type TrialSetting = { enabled: boolean; at: string | null; by: string | null };

/** قيمة الإعداد كما حُفظت. غياب الصف = الوضع مطفأ (الترحيل يضعه مفعّلًا في الإنتاج). */
export function readTrial(value: unknown): TrialSetting {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  return {
    enabled: v.enabled === true,
    at: typeof v.at === 'string' ? v.at : null,
    by: typeof v.by === 'string' ? v.by : null,
  };
}

const objectOf = (metadata: unknown): Record<string, unknown> | null =>
  metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? (metadata as Record<string, unknown>) : null;
const has = (m: Record<string, unknown>, k: string) => m[k] !== undefined && m[k] !== null;

/** هل يُظهر وضع التجربة هذا المنتج المخفي؟ (عليه علامة آلية، ولم يخفه المالك بيده) */
export function trialOpens(metadata: unknown): boolean {
  const m = objectOf(metadata);
  if (!m || has(m, OWNER_HIDDEN)) return false;
  return TRIAL_FLAGS.some((k) => has(m, k));
}

/** هل المنتج «غير متوفّر حاليًا» بسبب علامة آلية (نفاد أو سعر)؟ */
export function trialUnavailable(metadata: unknown): boolean {
  const m = objectOf(metadata);
  return !!m && UNAVAILABLE_FLAGS.some((k) => has(m, k));
}

/** ظهور منتج للزبائن: مفعّل، أو مخفي آليًا والوضع مفعّل. */
export function visibleToCustomers(p: { isActive: boolean; metadata?: unknown }, trial: boolean): boolean {
  return p.isActive || (trial && trialOpens(p.metadata));
}

/**
 * ما يراه حساب التوفّر (catalog/availability.ts): المنتج الذي فتحه الوضع يُعامل مفعّلًا، إلا إن كان
 * نافدًا أو سعره بلغ سعر بيعنا فيبقى «غير متوفّر».
 */
export function forAvailability<T extends { isActive: boolean; metadata?: unknown }>(p: T, trial: boolean): T {
  if (p.isActive || !trial || !trialOpens(p.metadata)) return p;
  return { ...p, isActive: !trialUnavailable(p.metadata) };
}

const keyPresent = (k: string): Prisma.ProductWhereInput => ({ metadata: { path: [k], not: Prisma.AnyNull } });

/** شرط Prisma لظهور المنتج في المتجر. */
export function visibleWhere(trial: boolean): Prisma.ProductWhereInput {
  if (!trial) return { isActive: true };
  return {
    OR: [
      { isActive: true },
      { isActive: false, AND: [{ OR: TRIAL_FLAGS.map(keyPresent) }, { NOT: keyPresent(OWNER_HIDDEN) }] },
    ],
  };
}

/** الشرط نفسه لاستعلامات SQL المباشرة (alias الجدول p). */
export function visibleSql(trial: boolean): Prisma.Sql {
  if (!trial) return Prisma.sql`p."isActive" = true`;
  return Prisma.sql`(p."isActive" = true OR (COALESCE(p.metadata, '{}'::jsonb) ?| ${[...TRIAL_FLAGS]}::text[]
    AND NOT (COALESCE(p.metadata, '{}'::jsonb) ? ${OWNER_HIDDEN})))`;
}
