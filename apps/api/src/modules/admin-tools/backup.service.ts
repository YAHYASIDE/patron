import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { PrismaService } from '../../common/prisma/prisma.service';
import { toAuditJson } from '../../common/audit/audit.service';
import { DecryptSecrets } from './backup-crypto';
import {
  exportUploadsTo, inspectUploadsShape, restoreUploadsFile, UPLOADS_BACKUP_KIND, UploadsPaging, UploadsRestoreResult,
} from './uploads-backup';

/**
 * A full backup the shop can be rebuilt from, and the restore that does it.
 *
 * Render's free database is deleted after about 30 days, so the backup has to
 * hold everything money depends on: customers and their wallets with the whole
 * ledger, orders with payments and refunds, the catalogue, and the codes the
 * owner paid for — unsold stock and delivered ones — plus what customers keep in
 * their account (favourites, saved player IDs, price alerts). Codes travel as the
 * ciphertext already stored (AES-256-GCM): the file never holds a readable
 * code, and only the same ENCRYPTION_KEY can open them after a restore.
 *
 * Platform V2 adds passkeys (public keys only: a passkey cannot sign anyone in
 * without the phone that holds its private half), account-recovery requests,
 * USDT orders with their history, agents with their payouts and commissions,
 * and the bank notifications the owner's phone read.
 *
 * سجل العمليات (audit_logs) يُحفظ أيضًا منذ الإصدار 4: من فعل ماذا ومتى (موافقة على دفع، استرجاع،
 * تعديل سعر…)، والقيم الحساسة فيه محجوبة أصلًا عند كتابته وتُحجب مرة أخرى عند التصدير.
 *
 * إيصالات الدفع والصور المرفوعة (جدول uploads) لها ملف ثانٍ خاص، «نسخة الإيصالات والصور»
 * (uploads-backup.ts)، يُؤخذ بالجدول نفسه ويُشفَّر بالطريقة نفسها: الصور ثقيلة ولا تُحمَّل مع هذا
 * الملف. معرّفاتها تبقى كما هي، فيعود رابط إثبات USDT (proofUploadId) وإيصال كل دفعة بعد استعادة
 * الملفين.
 *
 * Left out on purpose: password hashes, 2FA secrets, sessions, verification
 * codes and WebAuthn challenges, provider API keys, notifications (customer and
 * staff), the backup log itself, the outbox and other event queues, and
 * settings whose name says they are secret. After a restore staff set a new
 * password (the restore sets the seeded owner's one) and customers sign in with
 * their WhatsApp number as before.
 *
 * The markets and intelligence center travel too: countries with the payment
 * methods and product rules research found and the owner's decisions on them,
 * discoveries with their decision log, and the agents' run log.
 *
 * Version 3 only adds tables: a version-2 file still restores (the new tables
 * stay empty), and so does a version-3 file from before the markets tables (the
 * countries the migration seeded stay as they are).
 *
 * الإصدار 4 يضيف سجل العمليات (auditLog) ويُبقي proofUploadId في طلبات USDT (كان يُفرَّغ). ملفات
 * الإصدارين 2 و3 تُستعاد كما كانت: سجل العمليات يبقى فارغًا، وروابط الإثبات فارغة.
 *
 * الذاكرة (الخادم 512MB): التصدير لا يحمّل جدولًا كاملًا ولا يبني النسخة نصًا واحدًا. يُقرأ كل
 * جدول صفحات من EXPORT_PAGE_SIZE صف بالمفتاح الأساسي (keyset)، ويُكتب JSON قطعة قطعة إلى مجرى
 * (ملف مؤقت، ضغط وتشفير). كل ذلك داخل معاملة REPEATABLE READ واحدة: الأعداد المكتوبة في رأس
 * الملف والصفوف التي تليها من اللحظة نفسها، فلا يصل طلب جديد دون عناصره. صيغة الملف لم تتغير
 * (المفاتيح نفسها بالترتيب نفسه)؛ الذي تغيّر ترتيب الصفوف داخل الجدول: بالمفتاح الأساسي لا
 * بتاريخ الإنشاء، والاستعادة لا تعتمد عليه إلا في الأقسام (الأب قبل الفرع) فتُقرأ كاملة بترتيبها.
 */
export const BACKUP_VERSION = 4;
/** Every version this code can restore. */
export const RESTORABLE_VERSIONS = [2, 3, 4];

/**
 * Settings that never leave the database: names that say they hold a secret,
 * and this deployment's Google Drive connection (a restored shop reconnects).
 */
const SECRET_SETTING = /secret|password|token|api[_-]?key|private|^backup\.gdrive\./i;
export const isSecretSetting = (key: string) => SECRET_SETTING.test(key);
/** صفوف عمل مؤقتة (أقفال) لا معنى لها في نسخة: استعادتها كانت ستُوقف المزامنة حتى تنتهي مهلتها. */
// قفل «كل منتجات الشحن من المورّدين» مثله؛ ولقطة عروض المورّدين (supplier_offers) لا تدخل النسخة أصلًا: تُعاد من المورّدين
const TRANSIENT_SETTINGS = new Set(['supplier.intl_airtime.lock', 'supplier.topups_import.lock', 'supplier.topups_import.pending']);

/** صفوف الصفحة الواحدة عند التصدير: هذا أقصى ما يُحمَّل من جدول في الذاكرة في وقت واحد. */
export const EXPORT_PAGE_SIZE = 500;
/** صفوف القطعة الواحدة التي تُكتب إلى المجرى. */
const ROWS_PER_CHUNK = 100;
/** أقصى مدة لمعاملة التصدير: متجر كبير على 0.2 vCPU يحتاج دقائق، لا ساعات. */
const EXPORT_TIMEOUT_MS = 30 * 60_000;

type Row = Record<string, unknown>;

/** قيمة JSON من سجل العمليات بعد حجب الحقول السرية (null تبقى null). */
const redacted = (v: unknown) => (v === null || v === undefined ? null : toAuditJson(v));

/** One table: how to read it for the backup, and the columns it must not carry. */
interface TableSpec {
  /** Prisma model delegate name. */
  model: string;
  omit?: string[];
  /** Columns cleared on export: they point at tables the backup does not hold. */
  clear?: string[];
  where?: Row;
  /** المفتاح الأساسي الذي تُقرأ به الصفحات (id إن لم يُذكر). */
  key?: string[];
  /**
   * جدول صغير يُقرأ دفعة واحدة بترتيب orderBy: حين يهمّ ترتيب صفوفه في الاستعادة (الأقسام)، أو
   * حين يُصفّى في الكود (`keep`) فلا يُعدّ إلا بعد قراءته.
   */
  whole?: { orderBy: Row | Row[] };
  /** الصفوف التي تخرج في النسخة (والبقية تبقى في القاعدة). للجداول `whole` فقط. */
  keep?: (row: Row) => boolean;
  /** Rows to change before they leave (e.g. drop a sensitive value, or turn bytes into text). */
  map?: (row: Row) => Row;
  /** The way back for `map` when a value had to change form to fit in JSON. */
  unmap?: (row: Row) => Row;
  /**
   * Columns that point at a table restored later (users.referredByAgentId →
   * agents, while agents point back at users). They are written as null with
   * the row and set once every table is in, inside the same transaction.
   */
  deferred?: string[];
}

/** In restore order: every table after the ones it points to. */
const TABLES: TableSpec[] = [
  { model: 'currency', key: ['code'] },
  { model: 'fxRate' },
  { model: 'role' },
  { model: 'permission' },
  { model: 'rolePermission', key: ['roleId', 'permissionId'] },
  // parents before their sub-categories (جدول صغير: يُقرأ كاملًا بهذا الترتيب)
  { model: 'category', whole: { orderBy: [{ parentId: { sort: 'asc', nulls: 'first' } }, { sortOrder: 'asc' }, { id: 'asc' }] } },
  { model: 'game' },
  // آلاف مفاتيح الألعاب وبطاقات الدول الأخرى ورصيد الدول تُعاد من المورّد تلقائيًا (BulkCatalogService،
  // IntlAirtimeService)، فلا تدخل
  // النسخة إلا إن ارتبط بها شيء (طلب، تنبيه سعر، تقييم، مخزون، سعر يدوي): الخادم ذاكرته 512MB
  {
    model: 'product',
    where: {
      NOT: {
        category: { slug: { in: ['pc-keys', 'intl-cards', 'intl-airtime'] } },
        orderItems: { none: {} }, watches: { none: {} }, reviews: { none: {} }, codes: { none: {} }, prices: { none: {} },
      },
    },
  },
  { model: 'productPrice' },
  // سر التحقق بخطوتين لا يدخل النسخة، فلا تدخلها حالته ولا رموزه الاحتياطية: الحساب المستعاد يبدأ بلا تحقق بخطوتين
  {
    model: 'user',
    omit: ['passwordHash', 'twoFaSecretEnc', 'twoFaEnabled', 'twoFaBackupHashes', 'twoFaLastStep'],
    deferred: ['referredByAgentId'],
  },
  { model: 'userRole', key: ['userId', 'roleId'] },
  // سجل العمليات بعد المستخدمين (يشير إليهم). القيم الحساسة حُجبت عند كتابته؛ تُحجب مرة أخرى هنا احتياطًا
  { model: 'auditLog', map: (row) => ({ ...row, before: redacted(row.before), after: redacted(row.after) }) },
  // the public half of a fingerprint/face sign-in; bytes and the counter travel as text
  {
    model: 'passkey',
    map: (row) => ({ ...row, publicKey: Buffer.from(row.publicKey as Uint8Array).toString('base64'), counter: String(row.counter) }),
    unmap: (row) => ({ ...row, publicKey: Buffer.from(String(row.publicKey), 'base64'), counter: BigInt(String(row.counter)) }),
  },
  { model: 'accountRecoveryRequest' },
  // before orders: an order may name the agent who brought the customer
  { model: 'agent' },
  // what customers keep in their account: favourite brands, saved player IDs (never a
  // password: only non-sensitive fields are ever saved) and price alerts
  { model: 'favorite', key: ['userId', 'brandKey'] },
  { model: 'savedInput' },
  { model: 'priceWatch' },
  { model: 'wallet' },
  { model: 'walletTransaction' },
  // طلبات شحن المحفظة بعد الحركة التي أضافتها (walletTransactionId) والمستخدم وموظف المراجعة؛
  // إيصالاتها في نسخة الإيصالات (uploads.walletTopupId يشير إليها، فتُستعاد تلك بعد هذه)
  { model: 'walletTopup' },
  { model: 'coupon' },
  { model: 'order', clear: ['quoteId'] },
  { model: 'orderItem' },
  {
    model: 'orderInput',
    // a password or PIN the customer typed stays out; the backup keeps only that one was given
    map: (row) => (row.isSensitive ? { ...row, value: '' } : row),
  },
  { model: 'orderResult' },
  // أكواد مورّد وصلت بعد حسم البند (اشتباه دفع مزدوج): مشفّرة كما هي، بعد البند والمورّد
  { model: 'supplierHeldResult' },
  { model: 'productCode' },
  { model: 'payment' },
  { model: 'refund' },
  { model: 'agentPayout' },
  // after the order it is earned on and the payout that settled it
  { model: 'commission' },
  // إثبات الدفع صورة في نسخة الإيصالات والصور؛ المعرّف يبقى فيعود الرابط عند استعادة الملفين
  // (ليس مفتاحًا أجنبيًا: بلا تلك النسخة يبقى الرابط بلا صورة، ولا تفشل الاستعادة)
  { model: 'usdtOrder' },
  { model: 'usdtOrderEvent' },
  // evidence the owner's phone read from bank apps (ids of payments, no foreign keys)
  { model: 'bankNotification' },
  { model: 'review' },
  { model: 'supportTicket' },
  { model: 'banner' },
  // markets: each country before the methods and rules researched for it (a method's accountId is
  // the id of a manual account inside the payments setting, not a foreign key)
  { model: 'marketCountry', key: ['code'] },
  { model: 'marketPaymentMethod' },
  { model: 'productMarketRule' },
  // the intelligence center: discoveries with the owner's decisions, and the agents' run log
  { model: 'discovery' },
  { model: 'discoveryDecision' },
  { model: 'agentRun' },
  // الإعدادات السرية لا تخرج (تُصفّى هنا، لذا يُقرأ الجدول كاملًا: هو صغير)
  { model: 'systemSetting', whole: { orderBy: { key: 'asc' } }, keep: (row) => !isSecretSetting(String(row.key)) && !TRANSIENT_SETTINGS.has(String(row.key)) },
];

/**
 * Tables a fresh, migrated database already has rows in; the backup's rows replace them (the
 * markets migration seeds the countries the store serves).
 */
const REPLACED_ON_RESTORE = ['systemSetting', 'fxRate', 'currency', 'marketCountry'];

/**
 * Roles and permissions are seeded by migrations too (Platform V2 adds the agent
 * role and permissions such as backup.manage). The backup's rows replace them,
 * but whatever the migrations know and the backup does not (a backup taken
 * before those migrations) is put back with its grants, so a restored shop
 * keeps every feature of the code it runs.
 */
interface SeededAccess {
  roles: Row[];
  permissions: Row[];
  grants: Array<{ role: string; key: string }>;
}

/** Json columns per model: a null there must be written as DbNull, not as a JSON null. */
const JSON_FIELDS: Record<string, string[]> = Object.fromEntries(
  Prisma.dmmf.datamodel.models.map((m) => [
    m.name.charAt(0).toLowerCase() + m.name.slice(1),
    m.fields.filter((f) => f.type === 'Json').map((f) => f.name),
  ]),
);

function restorable(model: string, row: Row): Row {
  const out: Row = { ...row };
  for (const f of JSON_FIELDS[model] ?? []) if (out[f] === null) out[f] = Prisma.DbNull;
  return out;
}

export interface BackupFile {
  version: number;
  exportedAt: string;
  counts: Record<string, number>;
  tables: Record<string, Row[]>;
}

/** رأس النسخة دون صفوفها: ما يُسجَّل في سجل النسخ بعد كتابتها كمجرى. */
export type BackupSummary = Pick<BackupFile, 'version' | 'exportedAt' | 'counts'>;

/** مراحل المجرى التي يُكتب إليها نص النسخة، وآخرها يكتب (ملف، استجابة…). */
export type BackupSinks = [...Array<NodeJS.ReadWriteStream>, NodeJS.WritableStream];

type Delegate = {
  findMany(args: Row): Promise<Row[]>;
  count(args?: Row): Promise<number>;
};

/** صفوف بعد آخر صف قُرئ، بترتيب المفتاح (مركّبًا كان أو بسيطًا). */
function after(key: string[], last: Row): Row {
  const branches = key.map((k, i) => ({
    ...Object.fromEntries(key.slice(0, i).map((prev) => [prev, last[prev]])),
    [k]: { gt: last[k] },
  }));
  return branches.length === 1 ? branches[0] : { OR: branches };
}

/** صف كما يخرج في النسخة: دون الأعمدة السرية، ومع ما يلزم تفريغه أو تحويله. */
function outgoing(spec: TableSpec, row: Row): Row {
  const out: Row = { ...row };
  for (const k of spec.omit ?? []) delete out[k];
  for (const k of spec.clear ?? []) out[k] = null;
  return spec.map ? spec.map(out) : out;
}

/** What a dry run found in a backup file: nothing is written. */
export interface BackupCheck {
  ok: boolean;
  /** النسخة الكاملة (main) أو نسخة الإيصالات والصور (uploads). */
  kind: 'main' | 'uploads';
  version: number | null;
  exportedAt: string | null;
  /** Rows per table as found in the file. */
  counts: Record<string, number>;
  totalRows: number;
  /** Plain-language problems; empty when the file would restore. */
  problems: string[];
}

/** The tables a backup holds, in restore order. */
export const BACKUP_TABLES: readonly string[] = TABLES.map((t) => t.model);

/**
 * ما يلزم للتحقق من ملف دون صفوفه: يُبنى من كائن محمَّل (inspectBackup) أو أثناء قراءة الملف
 * كمجرى (backup-scan.ts) فلا يُحمَّل ملف كبير في الذاكرة.
 */
export interface BackupShape {
  /** نوع الملف كما يعلنه (نسخة الإيصالات تعلن "patron-uploads"؛ النسخة الكاملة لا تعلن شيئًا). */
  kind?: unknown;
  version: unknown;
  exportedAt: unknown;
  /** كائن الأعداد الذي يعلنه الملف (undefined إن لم يكن كائنًا). */
  counts: unknown;
  /** صفوف كل جدول؛ null للجدول = ليس قائمة صفوف، وnull كلها = لا كائن جداول. */
  tables: Map<string, number | null> | null;
}

/** شكل ملف محمَّل في الذاكرة. */
export function shapeOf(file: unknown): BackupShape {
  const f = (file && typeof file === 'object' ? file : {}) as Partial<BackupFile> & { kind?: unknown };
  const raw = f.tables && typeof f.tables === 'object' ? (f.tables as Record<string, unknown>) : null;
  const tables = raw
    ? new Map(Object.entries(raw).map(([name, rows]): [string, number | null] => [
        name,
        Array.isArray(rows) && !rows.some((r) => !r || typeof r !== 'object') ? rows.length : null,
      ]))
    : null;
  const counts = f.counts && typeof f.counts === 'object' ? f.counts : undefined;
  return { kind: f.kind, version: f.version, exportedAt: f.exportedAt, counts, tables };
}

/**
 * Check a parsed file the way restore() would, without a database: the version,
 * that every table is a list of rows, that the counts it announces match the rows
 * it carries, and that it holds no table this code does not know.
 */
export function inspectBackup(file: unknown): BackupCheck {
  return inspectShape(shapeOf(file));
}

/** الفحص نفسه من الشكل وحده (ملف قُرئ كمجرى). */
export function inspectShape(shape: BackupShape): BackupCheck {
  if (shape.kind === UPLOADS_BACKUP_KIND) return inspectUploadsShape(shape);
  const problems: string[] = [];
  if (shape.kind !== undefined) problems.push(`Unknown kind of backup file (${String(shape.kind).slice(0, 40)})`);
  const version = typeof shape.version === 'number' ? shape.version : null;
  if (version === null || !RESTORABLE_VERSIONS.includes(version)) {
    problems.push(`Not a patron backup this version can restore (found version ${version ?? 'none'}, expected ${RESTORABLE_VERSIONS.join(' or ')})`);
  }
  const { tables } = shape;
  if (!tables) problems.push('The file has no tables');
  const announcedAll = (shape.counts && typeof shape.counts === 'object' ? shape.counts : {}) as Record<string, unknown>;
  const counts: Record<string, number> = {};
  for (const model of BACKUP_TABLES) {
    const rows = tables?.get(model);
    if (rows === undefined) {
      counts[model] = 0;
      continue;
    }
    if (rows === null) {
      problems.push(`Table ${model} is not a list of rows`);
      counts[model] = 0;
      continue;
    }
    counts[model] = rows;
    const announced = announcedAll[model];
    if (typeof announced === 'number' && announced !== rows) {
      problems.push(`Table ${model} announces ${announced} rows but holds ${rows}`);
    }
  }
  for (const name of tables?.keys() ?? []) {
    if (!BACKUP_TABLES.includes(name)) problems.push(`Unknown table ${name}`);
  }
  if (tables && !(counts.currency > 0)) problems.push('The file holds no currencies: a real shop always has some');
  return {
    ok: problems.length === 0,
    kind: 'main',
    version,
    exportedAt: typeof shape.exportedAt === 'string' ? shape.exportedAt : null,
    counts,
    totalRows: Object.values(counts).reduce((a, b) => a + b, 0),
    problems,
  };
}

@Injectable()
export class BackupService {
  constructor(private prisma: PrismaService) {}

  private delegate(model: string) {
    return (this.prisma as unknown as Record<string, {
      findMany(args: Row): Promise<Row[]>;
      createMany(args: Row): Promise<{ count: number }>;
      deleteMany(args?: Row): Promise<{ count: number }>;
      count(args?: Row): Promise<number>;
    }>)[model];
  }

  /**
   * The whole backup as one object. يجمع النص كله في الذاكرة: للاختبارات والأدوات الصغيرة فقط؛
   * التنزيل والنسخ المجدولة تستعمل exportTo.
   */
  async export(): Promise<BackupFile> {
    const parts: string[] = [];
    await this.exportTo([
      new Writable({
        write(chunk: Buffer, _enc, done) {
          parts.push(chunk.toString('utf8'));
          done();
        },
      }),
    ]);
    return JSON.parse(parts.join('')) as BackupFile;
  }

  /**
   * يكتب النسخة (JSON بالصيغة نفسها) إلى `sinks` قطعة قطعة، ويعيد رأسها (الإصدار والوقت
   * والأعداد). الذاكرة محدودة بصفحة واحدة من جدول واحد، مهما كبر المتجر.
   */
  async exportTo(sinks: BackupSinks): Promise<BackupSummary> {
    return this.prisma.$transaction(
      async (tx) => {
        const db = tx as unknown as Record<string, Delegate>;
        const counts: Record<string, number> = {};
        const whole = new Map<string, Row[]>();
        for (const spec of TABLES) {
          if (spec.whole) {
            const rows = (await db[spec.model].findMany({ ...(spec.where && { where: spec.where }), orderBy: spec.whole.orderBy }))
              .filter((r) => !spec.keep || spec.keep(r));
            whole.set(spec.model, rows);
            counts[spec.model] = rows.length;
          } else {
            counts[spec.model] = await db[spec.model].count(spec.where ? { where: spec.where } : undefined);
          }
        }
        const summary: BackupSummary = { version: BACKUP_VERSION, exportedAt: new Date().toISOString(), counts };
        // highWaterMark 1: لا تُقرأ صفحة جديدة قبل أن تُكتب السابقة (الافتراضي 16 صفحة في الطابور)
        await pipeline([Readable.from(this.chunks(db, summary, whole), { highWaterMark: 1 }), ...sinks]);
        return summary;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: EXPORT_TIMEOUT_MS, maxWait: 30_000 },
    );
  }

  /** نص النسخة قطعًا: الرأس، ثم كل جدول صفحة صفحة، بالبايتات نفسها التي كان JSON.stringify يكتبها. */
  private async *chunks(db: Record<string, Delegate>, summary: BackupSummary, whole: Map<string, Row[]>): AsyncGenerator<string> {
    yield `{"version":${summary.version},"exportedAt":${JSON.stringify(summary.exportedAt)},"counts":${JSON.stringify(summary.counts)},"tables":{`;
    for (const [i, spec] of TABLES.entries()) {
      yield `${i ? ',' : ''}${JSON.stringify(spec.model)}:[`;
      let written = 0;
      const pages = whole.has(spec.model) ? [whole.get(spec.model) ?? []] : this.pages(db, spec);
      for await (const page of pages) {
        // مئة صف في كل قطعة: لا يُبنى نص الصفحة كلها مرة واحدة
        for (let at = 0; at < page.length; at += ROWS_PER_CHUNK) {
          const rows = page.slice(at, at + ROWS_PER_CHUNK);
          yield `${written ? ',' : ''}${rows.map((r) => JSON.stringify(outgoing(spec, r))).join(',')}`;
          written += rows.length;
        }
      }
      whole.delete(spec.model);
      // داخل لقطة واحدة لا يتغير العدد؛ إن اختلف فالملف لن يمرّ بالتحقق، فالأفضل أن تفشل النسخة الآن
      if (written !== summary.counts[spec.model]) {
        throw new Error(`Table ${spec.model} changed while it was read (${summary.counts[spec.model]} counted, ${written} read)`);
      }
      yield ']';
    }
    yield '}}';
  }

  /** نسخة الإيصالات والصور كمجرى (انظر uploads-backup.ts). `paging` للاختبارات فقط. */
  exportUploadsTo(sinks: BackupSinks, paging?: UploadsPaging): Promise<BackupSummary> {
    return exportUploadsTo(this.prisma, sinks, paging);
  }

  /** يستعيد ملف نسخة الإيصالات من القرص: يُدرج ما لا يوجد معرّفه فقط، ولا يكتب فوق شيء. */
  restoreUploads(path: string, secrets?: DecryptSecrets, opts?: { allowPlain?: boolean }): Promise<UploadsRestoreResult> {
    return restoreUploadsFile(this.prisma, path, secrets, opts);
  }

  /** صفحات جدول بالمفتاح الأساسي (keyset): كل صفحة تبدأ بعد آخر صف في سابقتها. */
  private async *pages(db: Record<string, Delegate>, spec: TableSpec): AsyncGenerator<Row[]> {
    const key = spec.key ?? ['id'];
    const orderBy = key.map((k) => ({ [k]: 'asc' }));
    let last: Row | null = null;
    for (;;) {
      const where: Row | undefined = last ? { AND: [spec.where ?? {}, after(key, last)] } : spec.where;
      const rows = await db[spec.model].findMany({ ...(where && { where }), orderBy, take: EXPORT_PAGE_SIZE });
      yield rows;
      if (rows.length < EXPORT_PAGE_SIZE) return;
      last = rows[rows.length - 1];
    }
  }

  /**
   * Load a backup into a freshly migrated, empty database (no customers, no
   * orders). Refuses anything else: restoring over live data would mix two
   * shops. Runs in one transaction, so a bad file leaves the database as it was.
   * Returns the rows written per table.
   */
  async restore(file: BackupFile, opts: { ownerEmail?: string; ownerPasswordHash?: string } = {}) {
    if ((file as { kind?: unknown } | null)?.kind === UPLOADS_BACKUP_KIND) {
      throw new BadRequestException('This is the receipts and images backup: restore the full backup first, then this file');
    }
    if (!file || !RESTORABLE_VERSIONS.includes(file.version) || typeof file.tables !== 'object' || !file.tables) {
      throw new BadRequestException(`Not a patron backup this version can restore (expected version ${RESTORABLE_VERSIONS.join(' or ')})`);
    }
    const [orders, customers] = await Promise.all([
      this.prisma.order.count(),
      this.prisma.user.count(),
    ]);
    if (orders > 0 || customers > 0) {
      throw new BadRequestException('Restore only into an empty database: this one already has customers or orders');
    }

    const written: Record<string, number> = {};
    await this.prisma.$transaction(
      async (tx) => {
        type Delegate = {
          createMany(a: Row): Promise<{ count: number }>;
          deleteMany(a?: Row): Promise<unknown>;
          updateMany(a: Row): Promise<unknown>;
        };
        const db = tx as unknown as Record<string, Delegate>;
        // rows a migration seeded are replaced (rates first: they point at currencies), then everything is inserted in order
        for (const model of REPLACED_ON_RESTORE) {
          if (file.tables[model]?.length) await db[model].deleteMany({});
        }
        const replacesAccess = !!(file.tables.role?.length || file.tables.permission?.length);
        const seeded = replacesAccess ? await this.seededAccess(tx) : null;
        if (replacesAccess) {
          await tx.rolePermission.deleteMany({});
          await tx.permission.deleteMany({});
          await tx.role.deleteMany({});
        }
        // column → value → ids, set once the table they point at is in
        const later: Array<{ model: string; column: string; byValue: Map<string, string[]> }> = [];
        for (const spec of TABLES) {
          const rows = file.tables[spec.model] ?? [];
          if (!rows.length) {
            written[spec.model] = 0;
            continue;
          }
          const data = rows.map((r) => {
            const row = restorable(spec.model, spec.unmap ? spec.unmap(r) : r);
            for (const column of spec.deferred ?? []) row[column] = null;
            return row;
          });
          for (const column of spec.deferred ?? []) {
            const byValue = new Map<string, string[]>();
            for (const r of rows) {
              const v = r[column];
              if (typeof v === 'string') byValue.set(v, [...(byValue.get(v) ?? []), String(r.id)]);
            }
            if (byValue.size) later.push({ model: spec.model, column, byValue });
          }
          const { count } = await db[spec.model].createMany({ data });
          written[spec.model] = count;
        }
        for (const { model, column, byValue } of later) {
          for (const [value, ids] of byValue) {
            await db[model].updateMany({ where: { id: { in: ids } }, data: { [column]: value } });
          }
        }
        if (seeded) await this.keepSeededAccess(tx, seeded);
        // the owner signs in again with the seeded password; everyone else resets theirs
        if (opts.ownerEmail && opts.ownerPasswordHash) {
          await tx.user.updateMany({
            where: { email: opts.ownerEmail, passwordHash: null },
            data: { passwordHash: opts.ownerPasswordHash },
          });
        }
      },
      { timeout: 300_000, maxWait: 30_000 },
    );
    return written;
  }

  private async seededAccess(tx: Prisma.TransactionClient): Promise<SeededAccess> {
    const [roles, permissions, grants] = await Promise.all([
      tx.role.findMany(),
      tx.permission.findMany(),
      tx.rolePermission.findMany({ select: { role: { select: { name: true } }, permission: { select: { key: true } } } }),
    ]);
    return {
      roles: roles as unknown as Row[],
      permissions: permissions as unknown as Row[],
      grants: grants.map((g) => ({ role: g.role.name, key: g.permission.key })),
    };
  }

  /** Put back the roles and permissions the backup does not know, with their grants. */
  private async keepSeededAccess(tx: Prisma.TransactionClient, seeded: SeededAccess) {
    const roleIds = new Map((await tx.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name, r.id]));
    const permIds = new Map((await tx.permission.findMany({ select: { id: true, key: true } })).map((p) => [p.key, p.id]));
    const newRoles = seeded.roles.filter((r) => !roleIds.has(String(r.name)));
    const newPerms = seeded.permissions.filter((p) => !permIds.has(String(p.key)));
    if (newRoles.length) await tx.role.createMany({ data: newRoles as never });
    if (newPerms.length) await tx.permission.createMany({ data: newPerms as never });
    for (const r of newRoles) roleIds.set(String(r.name), String(r.id));
    for (const p of newPerms) permIds.set(String(p.key), String(p.id));
    const added = new Set([...newRoles.map((r) => `r:${r.name}`), ...newPerms.map((p) => `p:${p.key}`)]);
    const grants = seeded.grants
      .filter((g) => added.has(`r:${g.role}`) || added.has(`p:${g.key}`))
      .map((g) => ({ roleId: roleIds.get(g.role), permissionId: permIds.get(g.key) }))
      .filter((g): g is { roleId: string; permissionId: string } => !!g.roleId && !!g.permissionId);
    if (grants.length) await tx.rolePermission.createMany({ data: grants, skipDuplicates: true });
  }

  /** Numbers that must survive a backup and restore unchanged. */
  async fingerprint() {
    const [wallets, ledger, paid, refunded, codes] = await Promise.all([
      this.prisma.wallet.aggregate({ _sum: { balance: true } }),
      this.prisma.walletTransaction.aggregate({ _sum: { amount: true }, _count: { _all: true } }),
      this.prisma.payment.aggregate({ where: { status: { in: ['CAPTURED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } }, _sum: { amount: true } }),
      this.prisma.refund.aggregate({ where: { status: 'PROCESSED' }, _sum: { amount: true } }),
      this.prisma.productCode.groupBy({ by: ['isUsed'], _count: { _all: true } }),
    ]);
    const counts: Record<string, number> = {};
    for (const spec of TABLES) counts[spec.model] = await this.delegate(spec.model).count();
    const dec = (v: Prisma.Decimal | null | undefined) => (v ?? new Prisma.Decimal(0)).toString();
    return {
      counts,
      walletBalances: dec(wallets._sum.balance),
      ledgerSum: dec(ledger._sum.amount),
      ledgerRows: ledger._count._all,
      paid: dec(paid._sum.amount),
      refunded: dec(refunded._sum.amount),
      codes: Object.fromEntries(codes.map((c) => [c.isUsed ? 'used' : 'unsold', c._count._all])),
    };
  }
}
