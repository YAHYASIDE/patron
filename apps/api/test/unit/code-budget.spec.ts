import { VerificationPurpose } from '@prisma/client';
import {
  ACCOUNT_SCOPE, PURPOSE_TAG, budgetIdentifier, budgetSettings, gapSeconds, groupOf, judgeBudget, maskForAlert,
} from '../../src/modules/auth/code-budget';
import { CODE_BUDGET_DEFAULTS } from '../../src/config/configuration';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const ago = (s: number) => new Date(NOW - s * 1000);
const B = budgetSettings({ get: () => undefined } as any);
const login = (s: number) => ({ createdAt: ago(s), purpose: VerificationPurpose.PHONE_LOGIN });

/** سقف رموز الحساب (الأمر 003): منطق صافٍ بلا قاعدة بيانات. */
describe('code budget', () => {
  it('reads security.codeBudget.* and falls back to the same defaults', () => {
    expect(B).toEqual({
      windowMs: 24 * 3_600_000, maxCodes: 8, maxWrong: 20, gapBaseS: 60, gapMaxS: 3600, alertAccountsPerDay: 5, globalWrongPerHour: 200,
    });
    expect(CODE_BUDGET_DEFAULTS.maxWrongGuesses).toBe(20);
    const custom = budgetSettings({ get: (k: string) => ({ 'security.codeBudget.maxWrongGuesses': 10, 'security.codeBudget.windowHours': 12 })[k] } as any);
    expect(custom).toMatchObject({ maxWrong: 10, windowMs: 12 * 3_600_000, maxCodes: 8 });
  });

  it('staff accounts get the stricter budget (5 wrong guesses, 3 codes a day), from config too', () => {
    expect(budgetSettings({ get: () => undefined } as any, { staff: true })).toMatchObject({ maxWrong: 5, maxCodes: 3, windowMs: 24 * 3_600_000 });
    const custom = budgetSettings({ get: (k: string) => ({ 'security.codeBudget.staffMaxWrongGuesses': 3 })[k] } as any, { staff: true });
    expect(custom.maxWrong).toBe(3);
  });

  it('each purpose has a short neutral tag for the key, one per purpose, none naming a password', () => {
    const tags = Object.values(VerificationPurpose).map((p) => PURPOSE_TAG[p]);
    expect(new Set(tags).size).toBe(tags.length);
    tags.forEach((t) => expect(t).toMatch(/^[a-z]{2}$/));
    expect(tags.join(' ')).not.toMatch(/pass|pw/i);
  });

  it('login, reset and recovery share one budget; verification has its own', () => {
    expect(groupOf('PHONE_LOGIN')).toBe('access');
    expect(groupOf('PASSWORD_RESET')).toBe('access');
    expect(groupOf('ACCOUNT_RECOVERY')).toBe('access');
    expect(groupOf('PHONE_VERIFY')).toBe('verify');
    expect(groupOf('EMAIL_VERIFY')).toBe('verify');
    expect(budgetIdentifier('access', 'u1')).toBe('otp:access:u1');
    // ليس عنوان IP حقيقيًا: لا يختلط بأقفال IP
    expect(ACCOUNT_SCOPE).not.toMatch(/^\d/);
  });

  it('the wait between codes doubles from 1 minute up to 1 hour', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => gapSeconds(n, B))).toEqual([0, 60, 120, 240, 480, 960, 1920, 3600, 3600]);
  });

  it('first code and a code after a successful one go out at once', () => {
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [], [])).toEqual({ ok: true });
    // الرمز السابق استُعمل بنجاح: لا مهلة
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [login(5)], [], ago(2))).toEqual({ ok: true });
  });

  it('escalates with each unused code and says how long to wait', () => {
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [login(30)], [])).toEqual({ ok: false, reason: 'gap', retryAfter: 30 });
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [login(61)], [])).toEqual({ ok: true });
    // رمزان بلا نجاح: دقيقتان من آخرهما
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [login(90), login(400)], [])).toEqual({ ok: false, reason: 'gap', retryAfter: 30 });
    // نجاح بين الرمزين: يُعدّ ما بعده فقط
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [login(90), login(400)], [], ago(200))).toEqual({ ok: true });
  });

  it('the wait counts from the last code of the same purpose (sign-up email code, then the number code)', () => {
    const emailCode = { createdAt: ago(5), purpose: VerificationPurpose.EMAIL_VERIFY };
    expect(judgeBudget(B, NOW, 'PHONE_VERIFY', [emailCode], [])).toEqual({ ok: true });
    expect(judgeBudget(B, NOW, 'EMAIL_VERIFY', [emailCode], [])).toMatchObject({ ok: false, reason: 'gap' });
  });

  it('stops new codes once the wrong guesses reach the cap, until the oldest counted one leaves the window', () => {
    const wrong = Array.from({ length: 20 }, (_, i) => ago(3600 * (i + 1) / 2));
    const verdict = judgeBudget(B, NOW, 'PHONE_LOGIN', [], wrong);
    // أقدم تخمين معدود قبل 10 ساعات: يخرج من نافذة 24 ساعة بعد 14 ساعة
    expect(verdict).toEqual({ ok: false, reason: 'cap', retryAfter: 14 * 3600 });
    // نجاح لاحق لا يمحو السقف
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [], wrong, ago(1))).toMatchObject({ ok: false, reason: 'cap' });
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', [], wrong.slice(0, 19))).toEqual({ ok: true });
  });

  it('stops new codes once the account has had the daily number of codes', () => {
    const codes = Array.from({ length: 8 }, (_, i) => login(7200 * (i + 1)));
    expect(judgeBudget(B, NOW, 'PHONE_LOGIN', codes, [], ago(1))).toEqual({ ok: false, reason: 'cap', retryAfter: 8 * 3600 });
  });

  it('a whole day of attack stays within a few dozen guesses', () => {
    // كل رمز يقبل 5 تخمينات؛ السقف يوقف الإصدار عند 20 خطأ، فآخر رمز يضيف 4 على الأكثر
    const perCode = 5;
    expect(B.maxWrong - 1 + perCode).toBeLessThanOrEqual(30);
    expect(Math.min(B.maxCodes * perCode, B.maxWrong - 1 + perCode)).toBe(24);
  });

  it('alerts show the country code and the last two digits only', () => {
    expect(maskForAlert({ kind: 'phone', to: '+22222123456' })).toBe('+222******56');
    expect(maskForAlert({ kind: 'email', to: 'owner@shop.mr' })).toBe('o***@shop.mr');
    expect(maskForAlert(null)).toBe('بلا وسيلة اتصال');
  });
});
