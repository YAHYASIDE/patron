import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { AuditService } from '../../common/audit/audit.service';
import { StaffNotificationsService } from '../staff-notifications/staff-notifications.service';
import { RetentionService } from './retention.service';

/** سعة قرص قاعدة البيانات بالميغابايت، يعدّلها المالك من لوحة الإدارة. */
export const CAPACITY_KEY = 'ops.db_capacity_mb';
/** آخر فحص: متى، وكم كانت النسبة، وأي مستوى أُبلغ به المالك. */
export const LAST_CHECK_KEY = 'ops.db_size.last_check';
/** إشعار امتلاء القرص: واحد دائمًا يُحدَّث ولا يتكرر. */
export const DB_SIZE_NOTICE = 'ops.db_size';
/** إشعار تعذّر الفحص نفسه، يُغلق بأول فحص ينجح. */
export const DB_SIZE_FAILED_NOTICE = 'ops.db_size.check_failed';

/** حجم قرص Postgres على Northflank اليوم (4 غ.ب). */
export const DEFAULT_CAPACITY_MB = 4096;
export const MIN_CAPACITY_MB = 256;
export const MAX_CAPACITY_MB = 1_048_576;

/** النِّسب: تحذير، ثم عاجل، ويُغلق الإشعار فقط تحت 65% كي لا يتأرجح حول 70%. */
export const WARN_PERCENT = 70;
export const URGENT_PERCENT = 85;
export const RESOLVE_PERCENT = 65;
/** إن بقي المستوى نفسه يُعاد الإشعار فقط إذا كبرت النسبة 5 نقاط منذ آخر إشعار. */
export const RENOTIFY_GROWTH = 5;

/** الفحص كل 6 ساعات؛ النبضة كل ساعة تلحق ما فات إن نام الخادم. */
export const CHECK_EVERY_MS = 6 * 3600_000;
const SLACK_MS = 5 * 60_000;

export type DbSizeLevel = 'ok' | 'warning' | 'urgent';

export interface LastCheck {
  at: string;
  sizeBytes: number;
  capacityMb: number;
  percent: number;
  level: DbSizeLevel;
  /** آخر إشعار أُرسل: النسبة يومها، لنعرف إن كبرت بما يستحق إشعارًا جديدًا. */
  notifiedPercent: number | null;
}

export interface TableSize {
  table: string;
  label: string | null;
  bytes: number;
  size: string;
  rows: number;
}

/** أسماء عربية للجداول التي يفهمها المالك؛ ما سواها يظهر باسمه التقني. */
export const TABLE_LABELS: Record<string, string> = {
  uploads: 'المرفقات والإيصالات',
  products: 'المنتجات',
  product_codes: 'أكواد المنتجات',
  product_prices: 'أسعار المنتجات',
  orders: 'الطلبات',
  order_items: 'بنود الطلبات',
  order_results: 'نتائج التسليم',
  payments: 'المدفوعات',
  refunds: 'الاسترجاعات',
  users: 'الحسابات',
  wallets: 'المحافظ',
  wallet_transactions: 'حركات المحافظ',
  notifications: 'إشعارات الزبائن',
  staff_notifications: 'إشعارات الإدارة',
  audit_logs: 'سجل العمليات',
  store_events: 'أحداث المتجر',
  provider_calls: 'طلبات المورّد',
  outbox_events: 'أحداث النظام',
  login_attempts: 'محاولات الدخول',
  support_tickets: 'رسائل الدعم',
  reviews: 'التقييمات',
  bank_notifications: 'إشعارات البنك',
  usdt_orders: 'طلبات USDT',
  backup_runs: 'سجل النسخ الاحتياطي',
  discoveries: 'الاكتشافات',
  banners: 'اللافتات',
  categories: 'الأقسام',
  games: 'الألعاب',
};

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** رقم بخانة عشرية واحدة، بلا «.0». */
const one = (n: number) => String(Math.round(n * 10) / 10);

/** حجم بالعربية: «2.9 غ.ب»، «350 م.ب». */
export function arBytes(n: number): string {
  if (n >= GB) return `${one(n / GB)} غ.ب`;
  if (n >= MB) return `${Math.round(n / MB)} م.ب`;
  return `${Math.max(1, Math.round(n / 1024))} ك.ب`;
}

/** المستوى من النسبة وحدها (ما تعرضه اللوحة). */
export function levelOf(percent: number): DbSizeLevel {
  if (percent >= URGENT_PERCENT) return 'urgent';
  if (percent >= WARN_PERCENT) return 'warning';
  return 'ok';
}

/**
 * المستوى بعد الفحص، مع مراعاة ما قبله: بين 65% و70% يبقى الإشعار المفتوح مفتوحًا
 * (ينزل من عاجل إلى تحذير)، ولا يُغلق إلا تحت 65%.
 */
export function nextLevel(percent: number, previous: DbSizeLevel | null): DbSizeLevel {
  const now = levelOf(percent);
  if (now !== 'ok') return now;
  if (percent >= RESOLVE_PERCENT && previous && previous !== 'ok') return 'warning';
  return 'ok';
}

/** يُرسل إشعار جديد؟ عند تغيّر المستوى، أو إن كبرت النسبة 5 نقاط منذ آخر إشعار. */
export function shouldNotify(level: DbSizeLevel, percent: number, last: LastCheck | null): boolean {
  if (level === 'ok') return false;
  if (!last || last.level !== level || last.notifiedPercent === null) return true;
  return percent - last.notifiedPercent >= RENOTIFY_GROWTH;
}

/**
 * مراقبة مساحة قاعدة البيانات. إن امتلأ القرص يتوقف Postgres عن الكتابة ويتوقف المتجر عن
 * قبول الطلبات، فنُنبّه المالك قبل ذلك بوقت: تحذير عند 70%، عاجل عند 85%، ويُغلق الإشعار
 * تحت 65%. لا نحذف أي بيانات تلقائيًا أبدًا: نخبر المالك بأكبر الجداول وبما يفعله.
 *
 * الفحص يُسجَّل في إعداد النظام (LAST_CHECK_KEY)، والنبضة كل ساعة تشغّله إن مرّت 6 ساعات على
 * آخره، فيلحق ما فاته إن نام الخادم. تكراره آمن.
 */
@Injectable()
export class DbSizeService {
  private readonly log = new Logger(DbSizeService.name);

  constructor(
    private prisma: PrismaService,
    private retention: RetentionService,
    private notices: StaffNotificationsService,
    private audit: AuditService,
  ) {}

  // ─── القراءة ───

  async capacityMb(): Promise<number> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: CAPACITY_KEY } });
    const v = Number(row?.value);
    return Number.isInteger(v) && v >= MIN_CAPACITY_MB && v <= MAX_CAPACITY_MB ? v : DEFAULT_CAPACITY_MB;
  }

  async lastCheck(): Promise<LastCheck | null> {
    const row = await this.prisma.systemSetting.findUnique({ where: { key: LAST_CHECK_KEY } });
    const v = row?.value as Partial<LastCheck> | null | undefined;
    return v && typeof v === 'object' && typeof v.at === 'string' ? (v as LastCheck) : null;
  }

  /** حجم القاعدة بالبايت. */
  async databaseBytes(): Promise<number> {
    const [row] = await this.prisma.$queryRaw<Array<{ size: bigint }>>`
      SELECT pg_database_size(current_database())::bigint AS size
    `;
    return Number(row.size);
  }

  async largestTables(limit = 10): Promise<TableSize[]> {
    const rows = await this.retention.tableSizes();
    return rows.slice(0, limit).map((t) => ({
      table: t.table,
      label: TABLE_LABELS[t.table] ?? null,
      bytes: Number(t.bytes),
      size: t.size,
      // reltuples = -1 لجدول لم يُحلَّل بعد
      rows: Math.max(0, Number(t.rows)),
    }));
  }

  /** ما تعرضه بطاقة «مساحة قاعدة البيانات» في اللوحة. */
  async overview() {
    const [sizeBytes, capacityMb, tables, lastCheck] = await Promise.all([
      this.databaseBytes(),
      this.capacityMb(),
      this.largestTables(10),
      this.lastCheck(),
    ]);
    const percent = percentOf(sizeBytes, capacityMb);
    return {
      sizeBytes,
      size: arBytes(sizeBytes),
      capacityMb,
      capacityBytes: capacityMb * MB,
      capacity: arBytes(capacityMb * MB),
      percent,
      level: levelOf(percent),
      thresholds: { warn: WARN_PERCENT, urgent: URGENT_PERCENT, resolve: RESOLVE_PERCENT },
      tables,
      lastCheck,
    };
  }

  // ─── التعديل ───

  /** يغيّر السعة (بعد زيادة القرص من Northflank مثلًا) ثم يفحص فورًا كي يُغلق الإشعار أو يُحدَّث. */
  async setCapacity(capacityMb: number, actorId?: string) {
    const before = await this.capacityMb();
    await this.prisma.systemSetting.upsert({
      where: { key: CAPACITY_KEY },
      create: { key: CAPACITY_KEY, value: capacityMb, group: 'ops', description: 'سعة قرص قاعدة البيانات (م.ب)' },
      update: { value: capacityMb },
    });
    await this.audit.recordAsync({
      action: 'ops.db_capacity.update', entityType: 'SystemSetting', entityId: CAPACITY_KEY, actorId,
      before: { capacityMb: before }, after: { capacityMb },
    });
    await this.check();
    return this.overview();
  }

  // ─── الفحص المجدول ───

  /** النبضة كل ساعة: تفحص إن مرّت 6 ساعات على آخر فحص (أو لم يُفحص قط). */
  async tick(now = new Date()) {
    const last = await this.lastCheck();
    if (last && now.getTime() - new Date(last.at).getTime() < CHECK_EVERY_MS - SLACK_MS) {
      return { skipped: 'not_due', lastAt: last.at };
    }
    return this.check(now);
  }

  /**
   * يقرأ الحجم، يقارنه بالسعة، ويُبلغ المالك أو يُغلق الإشعار. لا يرمي: الفشل يرفع إشعارًا
   * واحدًا (DB_SIZE_FAILED_NOTICE) ويُغلقه أول فحص ينجح.
   */
  async check(now = new Date()) {
    let sizeBytes: number;
    let capacityMb: number;
    let tables: TableSize[];
    let last: LastCheck | null;
    try {
      [sizeBytes, capacityMb, tables, last] = await Promise.all([
        this.databaseBytes(),
        this.capacityMb(),
        this.largestTables(3),
        this.lastCheck(),
      ]);
    } catch (e) {
      const reason = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').slice(0, 300);
      this.log.error(`فحص مساحة قاعدة البيانات فشل: ${reason}`);
      await this.notices.notify({
        type: 'ops.db_size_check',
        priority: 'NORMAL',
        title: 'تعذّر فحص مساحة قاعدة البيانات',
        body: `لم نستطع قراءة حجم قاعدة البيانات، فلن يصلك تنبيه إن اقترب القرص من الامتلاء. السبب: ${reason}`,
        link: '/settings#db-size',
        dedupeKey: DB_SIZE_FAILED_NOTICE,
      });
      return { ok: false as const, error: reason };
    }
    await this.notices.resolve(DB_SIZE_FAILED_NOTICE);

    const percent = percentOf(sizeBytes, capacityMb);
    const level = nextLevel(percent, last?.level ?? null);
    const notify = shouldNotify(level, percent, last);

    if (level === 'ok') {
      await this.notices.resolve(DB_SIZE_NOTICE);
    } else if (notify) {
      await this.notices.notify({
        type: 'ops.db_size',
        priority: level === 'urgent' ? 'URGENT' : 'HIGH',
        ...dbSizeText(percent, sizeBytes, capacityMb, tables, level),
        link: '/settings#db-size',
        dedupeKey: DB_SIZE_NOTICE,
        data: { percent, sizeBytes, capacityMb, tables: tables.map((t) => ({ table: t.table, bytes: t.bytes })) },
      });
    }

    const record: LastCheck = {
      at: now.toISOString(),
      sizeBytes,
      capacityMb,
      percent,
      level,
      notifiedPercent: level === 'ok' ? null : notify ? percent : (last?.notifiedPercent ?? percent),
    };
    await this.prisma.systemSetting.upsert({
      where: { key: LAST_CHECK_KEY },
      create: { key: LAST_CHECK_KEY, value: record as unknown as Prisma.InputJsonValue, group: 'ops' },
      update: { value: record as unknown as Prisma.InputJsonValue },
    });
    if (notify) this.log.warn(`قاعدة البيانات ممتلئة بنسبة ${percent}%: أُبلغ المالك`);
    return { ok: true as const, percent, level, notified: notify };
  }
}

/** النسبة المئوية بخانة عشرية واحدة. */
export function percentOf(sizeBytes: number, capacityMb: number): number {
  return Math.round((sizeBytes / (capacityMb * MB)) * 1000) / 10;
}

/** نص الإشعار: النسبة والحجم، وأكبر ثلاثة جداول، وما يفعله المالك. */
export function dbSizeText(
  percent: number, sizeBytes: number, capacityMb: number, tables: TableSize[], level: DbSizeLevel,
) {
  const title = `قاعدة البيانات ممتلئة بنسبة ${Math.round(percent)}% (${one(sizeBytes / GB)} من ${one(capacityMb / 1024)} غ.ب)`;
  const top = tables
    .slice(0, 3)
    .map((t) => `${t.label ?? t.table} ${arBytes(t.bytes)}`)
    .join('، ');
  const lines = [
    level === 'urgent'
      ? 'عاجل: إن امتلأ القرص يتوقف المتجر عن قبول الطلبات.'
      : 'القرص يقترب من الامتلاء.',
    top ? `أكبر الجداول: ${top}.` : '',
    'زد مساحة القرص من Northflank، ثم حدّث السعة في الإعدادات. لا يُحذف شيء تلقائيًا، والإيصالات محفوظة دائمًا.',
  ];
  return { title, body: lines.filter(Boolean).join('\n') };
}
