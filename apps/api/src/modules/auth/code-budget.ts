import { ConfigService } from '@nestjs/config';
import { VerificationPurpose } from '@prisma/client';

import { CODE_BUDGET_DEFAULTS } from '../../config/configuration';
import type { Destination } from './codes.service';
import { maskContact } from './identifier';

/**
 * سقف رموز التحقق لكل حساب، لا يعتمد على عنوان IP.
 *
 * حدود (معرّف، IP) في LoginGuardService لا توقف مهاجمًا يملك عناوين كثيرة: كان يكرر
 * «اطلب رمزًا ← 5 تخمينات» على حساب واحد بلا نهاية. هنا يُعدّ لكل حساب، ولكل مجموعة
 * أغراض، ما صدر له من رموز وما خُمّن عليه خطأً خلال نافذة متحركة:
 * - سقف التخمينات الخاطئة وسقف الرموز: عند بلوغ أحدهما لا يصدر رمز جديد حتى تخرج
 *   القيود القديمة من النافذة؛
 * - مهلة متصاعدة بين رمزين لم يُستعمل ما قبلهما بنجاح (وضع المالك يرسل الرمز أيضًا).
 * القيد يمنع إصدار الرموز فقط: الدخول بكلمة المرور أو البصمة لا يمر من هنا.
 */
export type CodeGroup = 'access' | 'verify';

/** من يخمّن رمز الدخول يستطيع تخمين رمز إعادة التعيين أيضًا: الدخول والاستعادة مجموعة واحدة. */
const GROUPS: Record<CodeGroup, VerificationPurpose[]> = {
  access: [VerificationPurpose.PHONE_LOGIN, VerificationPurpose.PASSWORD_RESET, VerificationPurpose.ACCOUNT_RECOVERY],
  verify: [VerificationPurpose.PHONE_VERIFY, VerificationPurpose.EMAIL_VERIFY, VerificationPurpose.TWO_FACTOR],
};

export const GROUP_LABEL: Record<CodeGroup, string> = {
  access: 'رموز الدخول واستعادة كلمة المرور',
  verify: 'رموز توثيق الرقم أو البريد',
};

export const groupOf = (purpose: VerificationPurpose): CodeGroup =>
  GROUPS.access.includes(purpose) ? 'access' : 'verify';

export const purposesOf = (group: CodeGroup) => GROUPS[group];

/** معرّف سجلات الحساب في login_attempts (تخمين خاطئ = فشل، استعمال صحيح = نجاح). */
export const budgetIdentifier = (group: CodeGroup, userId: string) => `otp:${group}:${userId}`;

/** ipAddress لتلك السجلات: ليس عنوانًا حقيقيًا، فلا يدخل في عدّ أقفال IP ولا أزواج (معرّف، IP). */
export const ACCOUNT_SCOPE = 'account';

export interface CodeBudget {
  windowMs: number;
  maxCodes: number;
  maxWrong: number;
  gapBaseS: number;
  gapMaxS: number;
}

/** القيم من `security.codeBudget.*`؛ إن غابت (اختبارات بإعداد جزئي) فالقيم الافتراضية نفسها. */
export function budgetSettings(config: ConfigService): CodeBudget {
  const get = (k: keyof typeof CODE_BUDGET_DEFAULTS) => config.get<number>(`security.codeBudget.${k}`) ?? CODE_BUDGET_DEFAULTS[k];
  return {
    windowMs: get('windowHours') * 3_600_000,
    maxCodes: get('maxCodes'),
    maxWrong: get('maxWrongGuesses'),
    gapBaseS: get('gapBaseSeconds'),
    gapMaxS: get('gapMaxSeconds'),
  };
}

/** ثوانٍ يجب أن تمر بعد آخر رمز حين صدر `pending` رمزًا بلا استعمال ناجح: 0، ثم الأساس مضاعفًا حتى الحد. */
export function gapSeconds(pending: number, b: Pick<CodeBudget, 'gapBaseS' | 'gapMaxS'>) {
  return pending < 1 ? 0 : Math.min(b.gapBaseS * 2 ** (pending - 1), b.gapMaxS);
}

export type BudgetVerdict = { ok: true } | { ok: false; reason: 'cap' | 'gap'; retryAfter: number };

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1000));

/**
 * هل يصدر رمز جديد الآن لهذا الغرض؟
 * - `codes`: الرموز الصادرة في النافذة لمجموعة الغرض، الأحدث أولًا (يكفي أول `maxCodes`)؛
 * - `wrong`: أوقات التخمينات الخاطئة في النافذة، الأحدث أولًا (يكفي أول `maxWrong`)؛
 * - `lastOk`: آخر استعمال ناجح لرمز في النافذة (يعيد المهلة إلى الصفر، لا السقف).
 * المهلة تتصاعد بعدد رموز المجموعة التي لم يتبعها نجاح، وتُحسب من آخر رمز للغرض نفسه:
 * رمز توثيق البريد عند التسجيل لا يؤخر رمز توثيق الرقم بعده مباشرة.
 */
export function judgeBudget(
  b: CodeBudget,
  now: number,
  purpose: VerificationPurpose,
  codes: Array<{ createdAt: Date; purpose: VerificationPurpose }>,
  wrong: Date[],
  lastOk?: Date | null,
): BudgetVerdict {
  const releases: number[] = [];
  if (codes.length >= b.maxCodes) releases.push(codes[b.maxCodes - 1].createdAt.getTime() + b.windowMs);
  if (wrong.length >= b.maxWrong) releases.push(wrong[b.maxWrong - 1].getTime() + b.windowMs);
  if (releases.length) return { ok: false, reason: 'cap', retryAfter: seconds(Math.max(...releases) - now) };

  const after = lastOk?.getTime() ?? Number.NEGATIVE_INFINITY;
  const pending = codes.filter((c) => c.createdAt.getTime() > after).length;
  const last = codes.find((c) => c.purpose === purpose);
  const gap = gapSeconds(pending, b);
  if (gap > 0 && last) {
    const ready = last.createdAt.getTime() + gap * 1000;
    if (ready > now) return { ok: false, reason: 'gap', retryAfter: seconds(ready - now) };
  }
  return { ok: true };
}

/** للتنبيه: رمز الدولة وآخر رقمين فقط («+222******78»)، والبريد كما في maskContact. */
export function maskForAlert(dest: Destination | null): string {
  if (!dest) return 'بلا وسيلة اتصال';
  if (dest.kind === 'email') return maskContact(dest);
  return dest.to.length > 6 ? `${dest.to.slice(0, 4)}${'*'.repeat(dest.to.length - 6)}${dest.to.slice(-2)}` : '****';
}
