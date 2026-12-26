import { patronRepeatStrategy } from './patron-repeat';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';

import { PriceWatchService } from '../../providers/price-watch.service';
import { BulkCatalogService } from '../../providers/bulk-catalog.service';
import { IntlAirtimeService } from '../../providers/intl-airtime.service';
import { ReloadlyGiftcardsService } from '../../providers/reloadly-giftcards.service';
import { SupplierTopupsService } from '../../providers/supplier-topups.service';
import { JOBS } from '../queue.constants';

/**
 * طابور خاص بمهام المورّد الطويلة (فحص الأسعار اليومي والأقسام الكبيرة)، مثل `watches` و`backups`:
 * كانت في `maintenance` (تزامن 2) فتشغل عاملَيه دقائق وتتأخر خلفها مهام كل دقيقة (انتهاء العروض)،
 * وقد تعملان معًا فتتضاعف الذاكرة.
 */
export const SUPPLIER_QUEUE = 'supplier-catalog';
export const SUPPLIER_JOBS = [JOBS.PRICE_WATCH, JOBS.BULK_CATALOG, JOBS.INTL_AIRTIME, JOBS.INTL_AIRTIME_GATE, JOBS.RELOADLY_GIFTCARDS, JOBS.SUPPLIER_TOPUPS, JOBS.SUPPLIER_TOPUPS_RESUME] as const;

/** جدولة مهام المورّد الطويلة: أوقاتها كما كانت، لكن في طابور supplier-catalog. */
export const SUPPLIER_SCHEDULE: ReadonlyArray<[string, string]> = [
  // فحص أسعار المورّد يوميًا 05:43 بتوقيت غرينتش (موريتانيا)، بعيدًا عن المهام الأخرى
  [JOBS.PRICE_WATCH, '43 5 * * *'],
  // أقسام المورّد الكبيرة (مفاتيح ستيم، بطاقات الدول الأخرى): فحص الأسعار من الكتالوج ودفعة جديدة، يوميًا 02:27
  [JOBS.BULK_CATALOG, '27 2 * * *'],
  // رصيد الهاتف للدول: مشغّلو Reloadly وأسعارهم يوميًا 04:13، وظهور القسم بحسب الرصيد كل نصف ساعة
  [JOBS.INTL_AIRTIME, '13 4 * * *'],
  [JOBS.INTL_AIRTIME_GATE, '7,37 * * * *'],
  // بطاقات Reloadly كمورّد ثانٍ يوميًا 04:53 (بعد رصيد الدول وقبل فحص أسعار GamesDrop)
  [JOBS.RELOADLY_GIFTCARDS, '53 4 * * *'],
  // كل منتجات الشحن من Bulk Epin وFazerCards يوميًا 06:23، بعد فحص الأسعار (يقرأ المورّدين أنفسهم)؛
  // لا يعمل قبل أول تشغيل بزر المالك، ولا أثناء تصدير أسعار الشراء
  [JOBS.SUPPLIER_TOPUPS, '23 6 * * *'],
  // استئناف استيراد الشحن إن قطعته إعادة تشغيل الخادم (لا يفعل شيئًا إن لم يوجد تشغيل منقطع)
  [JOBS.SUPPLIER_TOPUPS_RESUME, '*/10 * * * *'],
];

/**
 * يحذف من maintenance الجدولة القديمة لمهام المورّد (تبقى في Redis بعد النشر وإلا عملت مرتين)،
 * ثم يسجّلها في طابورها. آمن عند كل إقلاع: التسجيل بالمفتاح نفسه لا يكرّر.
 */
export async function moveSupplierSchedules(maintenance: Queue, supplier: Queue) {
  const moved = new Set<string>(SUPPLIER_JOBS);
  for (const r of await maintenance.getRepeatableJobs()) {
    if (moved.has(r.name)) await maintenance.removeRepeatableByKey(r.key);
  }
  for (const [name, pattern] of SUPPLIER_SCHEDULE) {
    await supplier.add(name, {}, {
      repeat: { pattern },
      jobId: `cron-${name}`,
      removeOnComplete: { count: 50 },
      removeOnFail: { count: 200 },
    });
  }
}

/**
 * تزامن 1: مهمة واحدة في كل وقت. مهلة القفل 5 دقائق: قراءة الكتالوج تشغل المعالج طويلًا على 0.2 vCPU،
 * وبالمهلة الافتراضية (30 ثانية) قد يُعدّ العمل معلّقًا فيُعاد وهو ما زال يجري. كلتاهما آمنة لإعادة التشغيل.
 */
@Processor(SUPPLIER_QUEUE, { settings: { repeatStrategy: patronRepeatStrategy }, concurrency: 1, lockDuration: 5 * 60_000 })
export class SupplierCatalogProcessor extends WorkerHost {
  constructor(
    private readonly priceWatch: PriceWatchService,
    private readonly bulkCatalog: BulkCatalogService,
    private readonly intlAirtime: IntlAirtimeService,
    private readonly reloadlyGiftcards: ReloadlyGiftcardsService,
    private readonly supplierTopups: SupplierTopupsService,
  ) {
    super();
  }

  process(job: Job) {
    switch (job.name) {
      case JOBS.PRICE_WATCH:
        return this.priceWatch.run('schedule');
      case JOBS.BULK_CATALOG:
        return this.bulkCatalog.run('schedule');
      case JOBS.INTL_AIRTIME:
        return this.intlAirtime.run('schedule');
      case JOBS.INTL_AIRTIME_GATE:
        return this.intlAirtime.gate('schedule');
      case JOBS.RELOADLY_GIFTCARDS:
        return this.reloadlyGiftcards.run('schedule');
      case JOBS.SUPPLIER_TOPUPS:
        return this.supplierTopups.run('schedule');
      case JOBS.SUPPLIER_TOPUPS_RESUME:
        return this.supplierTopups.resumeIfInterrupted();
      default:
        throw new Error(`Unknown supplier job "${job.name}"`);
    }
  }
}
