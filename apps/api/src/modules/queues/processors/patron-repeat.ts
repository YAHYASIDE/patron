import type { RepeatStrategy } from 'bullmq';
import { CronExpressionParser } from 'cron-parser';

/** توحيد حساب الموعد في الطابور والعامل مع إبقاء معرّفات المهام وبيانات Redis كما هي. */
export const patronRepeatStrategy: RepeatStrategy = (millis, opts) => {
  if (opts.every !== undefined) {
    if (opts.pattern || !Number.isFinite(opts.every) || opts.every <= 0) {
      throw new Error('فاصل التكرار غير صالح');
    }
    return Math.floor(millis / opts.every) * opts.every + (opts.immediately ? 0 : opts.every);
  }
  if (!opts.pattern) throw new Error('نمط الجدولة مطلوب');
  const currentDate = new Date(Math.max(millis, opts.startDate == null ? millis : new Date(opts.startDate).getTime()));
  if (opts.endDate != null && currentDate.getTime() > new Date(opts.endDate).getTime()) return undefined;
  const interval = CronExpressionParser.parse(opts.pattern, {
    currentDate, tz: opts.tz, endDate: opts.endDate,
  });
  if (opts.immediately) return Date.now();
  return interval.hasNext() ? interval.next().getTime() : undefined;
};
