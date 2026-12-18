import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StringDecoder } from 'string_decoder';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';

import type { PrismaService } from '../../common/prisma/prisma.service';
import type { BackupCheck, BackupShape, BackupSinks, BackupSummary } from './backup.service';
import { DecryptSecrets, openBackupFile } from './backup-crypto';

/**
 * نسخة الإيصالات والصور: ملف ثانٍ بجانب النسخة الكاملة.
 *
 * جدول `uploads` يحفظ الصور نفسها (bytea): إيصالات التحويل التي يرفعها الزبائن، وإثباتات دفع
 * USDT، وشعارات وسائل الدفع. الصورة حتى 4MB، والجدول قد يبلغ مئات الميغابايت، والخادم 512MB؛
 * لذلك لها ملف خاص لا يُثقل النسخة الكاملة، ويُصدَّر كمجرى بالطريقة نفسها: لقطة REPEATABLE READ
 * واحدة، وصفحات بالمفتاح الأساسي (keyset). أعمدة الصفوف (دون الصورة) تُقرأ 500 في الصفحة، ثم
 * تُقرأ الصور نفسها في دفعات صغيرة لا يتجاوز مجموع أحجامها UPLOADS_PAGING.maxBytes (4MB) ولا
 * عددها maxRows؛ صورة أكبر من الحد تُقرأ وحدها. فلا يكون في الذاكرة إلا صورة أو صورتان في وقت واحد.
 *
 * الصيغة JSON صالح (فيفحصه «تحقق من نسخة» كما يفحص النسخة الكاملة)، مكتوب صفًا في كل سطر:
 *
 *   {"kind":"patron-uploads","version":1,"exportedAt":"…","counts":{"upload":N},"tables":{"upload":[
 *   {…صف، والصورة base64 في data…}
 *   ,{…}
 *   ]}}
 *
 * فتُقرأ عند الاستعادة سطرًا سطرًا (صورة واحدة في الذاكرة). يمرّ الملف بالضغط والتشفير نفسيهما
 * (`.patronbak`: عبارة المالك أو BACKUP_ENCRYPTION_KEY).
 *
 * الاستعادة لا تكتب فوق شيء: تُدرج الصفوف التي لا يوجد معرّفها بعد (ON CONFLICT DO NOTHING)، فيمكن
 * تشغيلها بعد استعادة النسخة الكاملة، أو مرة ثانية، دون أن تمسّ صورة موجودة. المعرّفات نفسها تعود،
 * فتبقى روابطها: إيصال الدفع (uploads.paymentId) وإثبات USDT (usdt_orders.proofUploadId).
 */
export const UPLOADS_BACKUP_KIND = 'patron-uploads';
export const UPLOADS_BACKUP_VERSION = 1;
/** كل إصدار من نسخة الإيصالات يمكن لهذا الكود استعادته. */
export const UPLOADS_RESTORABLE_VERSIONS = [1];
/** الجدول الوحيد في الملف. */
export const UPLOADS_TABLE = 'upload';

/** كيف تُقرأ الصور: أعمدة الصفحة، ثم الصور في دفعات صغيرة بحدّ عدد وحدّ حجم. */
export interface UploadsPaging {
  /** صفوف الصفحة الواحدة (المعرّف والحجم فقط، دون الصورة). */
  idsPerPage: number;
  /** أكثر عدد من الصور يُقرأ في طلب واحد. */
  maxRows: number;
  /** أكبر مجموع أحجام صور يُقرأ في طلب واحد (صورة أكبر منه تُقرأ وحدها). */
  maxBytes: number;
}

export const UPLOADS_PAGING: UploadsPaging = { idsPerPage: 500, maxRows: 8, maxBytes: 4 * 1024 * 1024 };
/** حدّا كل إدراج عند الاستعادة (عدد الصفوف ومجموع أحجام الصور): صور قليلة في الذاكرة في وقت واحد. */
export const UPLOADS_RESTORE_BATCH = 8;
export const UPLOADS_RESTORE_BATCH_BYTES = 4 * 1024 * 1024;
/** أطول سطر يُقبل عند الاستعادة: صورة 4MB بعد base64 مع أعمدتها أقصر منه بكثير. */
const MAX_LINE_CHARS = 16 * 1024 * 1024;
/** بداية كل ملف إيصالات؛ غيرها (النسخة الكاملة سطر واحد طويل) يُرفض قبل أن يُقرأ. */
const HEADER_START = `{"kind":${JSON.stringify(UPLOADS_BACKUP_KIND)}`;
/** أقصى مدة لمعاملة التصدير: الصور أثقل من بقية الجداول. */
const EXPORT_TIMEOUT_MS = 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

type Row = Record<string, unknown>;
type UploadMeta = { id: string; size: number };
type Tx = Pick<Prisma.TransactionClient, 'upload'>;

/** بايتات القطعة الواحدة من الصورة عند كتابتها: مضاعف 3، فتتصل قطع base64 دون حشو في وسطها. */
const BASE64_SLICE_BYTES = 3 * 64 * 1024;
const DATA_KEY = ',"data":"';

/**
 * الصورة نصًا base64 قطعة قطعة (192KB في كل قطعة) دون نسخ البايتات ودون بناء نص الصورة كاملًا
 * (5.4MB لصورة 4MB) ولا نص السطر كاملًا.
 */
function* base64Slices(data: Uint8Array): Generator<string> {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  for (let at = 0; at < bytes.length; at += BASE64_SLICE_BYTES) yield bytes.subarray(at, at + BASE64_SLICE_BYTES).toString('base64');
}

/** يقسم صفحة الأعمدة إلى دفعات قراءة: حدّ عدد وحدّ مجموع أحجام. */
export function readGroups(page: UploadMeta[], paging: UploadsPaging = UPLOADS_PAGING): string[][] {
  const groups: string[][] = [];
  let group: string[] = [];
  let bytes = 0;
  for (const { id, size } of page) {
    const s = Math.max(0, Number(size) || 0);
    if (group.length && (group.length >= paging.maxRows || bytes + s > paging.maxBytes)) {
      groups.push(group);
      group = [];
      bytes = 0;
    }
    group.push(id);
    bytes += s;
  }
  if (group.length) groups.push(group);
  return groups;
}

/** نص الملف قطعًا: الرأس، ثم صف في كل سطر، ثم الخاتمة. */
async function* uploadChunks(tx: Tx, summary: BackupSummary, paging: UploadsPaging): AsyncGenerator<string> {
  yield `{"kind":${JSON.stringify(UPLOADS_BACKUP_KIND)},"version":${summary.version},"exportedAt":${JSON.stringify(summary.exportedAt)},` +
    `"counts":${JSON.stringify(summary.counts)},"tables":{"${UPLOADS_TABLE}":[\n`;
  let written = 0;
  let last: string | null = null;
  for (;;) {
    const page: UploadMeta[] = await tx.upload.findMany({
      ...(last && { where: { id: { gt: last } } }),
      orderBy: { id: 'asc' },
      take: paging.idsPerPage,
      select: { id: true, size: true },
    });
    for (const ids of readGroups(page, paging)) {
      const rows = await tx.upload.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } });
      for (let i = 0; i < rows.length; i++) {
        const { data, ...rest } = rows[i];
        // الصورة آخر الحقول: أعمدة الصف في أول السطر، ثم نص الصورة قطعًا ({...,"data":"…"})
        yield `${written ? ',' : ''}${JSON.stringify(rest).slice(0, -1)}${DATA_KEY}`;
        yield* base64Slices(data);
        yield '"}\n';
        // لا يبقى مرجع إلى الصورة بعد كتابتها
        (rows as unknown as Array<Row | null>)[i] = null;
        written++;
      }
    }
    if (page.length < paging.idsPerPage) break;
    last = page[page.length - 1].id;
  }
  // داخل لقطة واحدة لا يتغير العدد؛ إن اختلف فالملف لن يمرّ بالتحقق، فالأفضل أن تفشل النسخة الآن
  if (written !== summary.counts[UPLOADS_TABLE]) {
    throw new Error(`Table ${UPLOADS_TABLE} changed while it was read (${summary.counts[UPLOADS_TABLE]} counted, ${written} read)`);
  }
  yield ']}}\n';
}

/**
 * يكتب نسخة الإيصالات والصور إلى `sinks` كمجرى ويعيد رأسها. `paging` للاختبارات فقط.
 */
export async function exportUploadsTo(prisma: PrismaService, sinks: BackupSinks, paging: UploadsPaging = UPLOADS_PAGING): Promise<BackupSummary> {
  return prisma.$transaction(
    async (tx) => {
      const summary: BackupSummary = {
        version: UPLOADS_BACKUP_VERSION,
        exportedAt: new Date().toISOString(),
        counts: { [UPLOADS_TABLE]: await tx.upload.count() },
      };
      // highWaterMark 1: لا تُقرأ صورة جديدة قبل أن تُكتب السابقة
      await pipeline([Readable.from(uploadChunks(tx, summary, paging), { highWaterMark: 1 }), ...sinks]);
      return summary;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: EXPORT_TIMEOUT_MS, maxWait: 30_000 },
  );
}

/** فحص شكل ملف الإيصالات كما ستفعل الاستعادة (من backup.service: inspectShape). */
export function inspectUploadsShape(shape: BackupShape): BackupCheck {
  const problems: string[] = [];
  const version = typeof shape.version === 'number' ? shape.version : null;
  if (version === null || !UPLOADS_RESTORABLE_VERSIONS.includes(version)) {
    problems.push(`Not a receipts backup this version can restore (found version ${version ?? 'none'}, expected ${UPLOADS_RESTORABLE_VERSIONS.join(' or ')})`);
  }
  const { tables } = shape;
  if (!tables) problems.push('The file has no tables');
  const announced = (shape.counts && typeof shape.counts === 'object' ? shape.counts : {}) as Record<string, unknown>;
  const rows = tables?.get(UPLOADS_TABLE);
  let count = 0;
  if (rows === null) problems.push(`Table ${UPLOADS_TABLE} is not a list of rows`);
  else if (rows !== undefined) count = rows;
  if (typeof announced[UPLOADS_TABLE] === 'number' && announced[UPLOADS_TABLE] !== count && rows !== null) {
    problems.push(`Table ${UPLOADS_TABLE} announces ${String(announced[UPLOADS_TABLE])} rows but holds ${count}`);
  }
  for (const name of tables?.keys() ?? []) if (name !== UPLOADS_TABLE) problems.push(`Unknown table ${name}`);
  return {
    ok: problems.length === 0,
    kind: 'uploads',
    version,
    exportedAt: typeof shape.exportedAt === 'string' ? shape.exportedAt : null,
    counts: { [UPLOADS_TABLE]: count },
    totalRows: count,
    problems,
  };
}

const notUploads = (why: string) => new BadRequestException(`Not a receipts backup this version can restore: ${why}`);
const FULL_BACKUP = 'this is not a receipts backup (restore it as a full backup)';

/**
 * يقرأ السطر: الأعمدة بـ JSON.parse، والصورة (آخر السطر كما يكتبها التصدير) تُؤخذ مقطعًا من السطر
 * نفسه دون نسخة ثانية من نصها. سطر بغير هذا الترتيب يُقرأ كله بـ JSON.parse.
 */
function parseRow(line: string): Row {
  const at = line.lastIndexOf(DATA_KEY);
  try {
    if (at > 0 && line.endsWith('"}')) {
      const data = line.slice(at + DATA_KEY.length, -2);
      if (BASE64.test(data)) return { ...(JSON.parse(`${line.slice(0, at)}}`) as Row), data };
    }
    return JSON.parse(line) as Row;
  } catch {
    throw notUploads('a row is not valid JSON');
  }
}

/** صف من الملف كما يُدرج: كل عمود بنوعه، والصورة بايتات. */
function incoming(line: string): Prisma.UploadCreateManyInput {
  const r = parseRow(line);
  const str = (v: unknown) => typeof v === 'string';
  const optUuid = (v: unknown) => v === null || v === undefined || (str(v) && UUID.test(v as string));
  if (
    !r || typeof r !== 'object' || !str(r.id) || !UUID.test(r.id as string) || !str(r.kind) || !str(r.mime) ||
    !Number.isInteger(r.size) || !str(r.data) || !BASE64.test(r.data as string) || typeof r.isPublic !== 'boolean' ||
    !optUuid(r.userId) || !optUuid(r.paymentId) || !str(r.createdAt) || Number.isNaN(Date.parse(r.createdAt as string))
  ) {
    throw notUploads('a row is missing a column or has one of the wrong type');
  }
  return {
    id: r.id as string,
    kind: r.kind as string,
    mime: r.mime as string,
    size: r.size as number,
    data: Buffer.from(r.data as string, 'base64'),
    isPublic: r.isPublic as boolean,
    userId: (r.userId as string | null | undefined) ?? null,
    paymentId: (r.paymentId as string | null | undefined) ?? null,
    createdAt: new Date(r.createdAt as string),
  };
}

export interface UploadsRestoreResult {
  exportedAt: string;
  /** الصفوف في الملف. */
  total: number;
  /** ما أُدرج لأن معرّفه لم يكن موجودًا. */
  inserted: number;
  /** ما كان موجودًا فتُرك كما هو. */
  skipped: number;
}

/**
 * يستعيد نسخة الإيصالات سطرًا سطرًا: يُدرج ما لا يوجد معرّفه ولا يكتب فوق شيء. صور قليلة في الذاكرة
 * في وقت واحد (UPLOADS_RESTORE_BATCH).
 */
export class UploadsRestorer {
  private header: { kind?: unknown; version?: unknown; exportedAt?: unknown; counts?: Record<string, unknown> } | null = null;
  private ended = false;
  private total = 0;
  private inserted = 0;
  private batch: Prisma.UploadCreateManyInput[] = [];
  private batchBytes = 0;

  constructor(
    private readonly prisma: Pick<PrismaService, 'upload'>,
    private readonly batchSize = UPLOADS_RESTORE_BATCH,
    private readonly batchMaxBytes = UPLOADS_RESTORE_BATCH_BYTES,
  ) {}

  async line(raw: string): Promise<void> {
    const line = raw.trim();
    if (!line) return;
    if (!this.header) {
      try {
        this.header = JSON.parse(`${line}]}}`) as UploadsRestorer['header'];
      } catch {
        throw notUploads('the first line is not its header');
      }
      if (this.header?.kind !== UPLOADS_BACKUP_KIND) throw notUploads(FULL_BACKUP);
      if (typeof this.header.version !== 'number' || !UPLOADS_RESTORABLE_VERSIONS.includes(this.header.version)) {
        throw notUploads(`version ${String(this.header.version)}`);
      }
      return;
    }
    if (this.ended) throw notUploads('content after the end');
    if (line === ']}}') {
      this.ended = true;
      return;
    }
    const row = incoming(line.startsWith(',') ? line.slice(1) : line);
    this.batch.push(row);
    this.batchBytes += (row.data as Buffer).length;
    this.total++;
    if (this.batch.length >= this.batchSize || this.batchBytes >= this.batchMaxBytes) await this.flush();
  }

  private async flush() {
    if (!this.batch.length) return;
    const data = this.batch;
    this.batch = [];
    this.batchBytes = 0;
    const { count } = await this.prisma.upload.createMany({ data, skipDuplicates: true });
    this.inserted += count;
  }

  async end(): Promise<UploadsRestoreResult> {
    await this.flush();
    if (!this.header || !this.ended) throw notUploads('the file is cut short');
    const announced = this.header.counts?.[UPLOADS_TABLE];
    if (typeof announced === 'number' && announced !== this.total) {
      throw notUploads(`it announces ${announced} rows but holds ${this.total}`);
    }
    return { exportedAt: String(this.header.exportedAt ?? ''), total: this.total, inserted: this.inserted, skipped: this.total - this.inserted };
  }
}

/** مجرى يُكتب إليه نص الملف ويُعطي الأسطر للمستعيد واحدًا بعد الآخر (مع ضغط عكسي). */
class LineSink extends Writable {
  private readonly decoder = new StringDecoder('utf8');
  /** أجزاء السطر الذي لم يكتمل بعد (لا تُدمج حتى يكتمل: صورة 5MB تصل في عشرات القطع). */
  private parts: string[] = [];
  private partChars = 0;
  private started = false;

  constructor(private readonly onLine: (line: string) => Promise<void>) {
    super();
  }

  private async take(text: string, last: boolean) {
    let from = 0;
    for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', from)) {
      this.add(text.slice(from, nl));
      from = nl + 1;
      const line = this.parts.join('');
      this.parts = [];
      this.partChars = 0;
      this.started = true;
      await this.onLine(line);
    }
    this.add(text.slice(from));
    if (last && this.partChars) {
      const line = this.parts.join('');
      this.parts = [];
      this.partChars = 0;
      await this.onLine(line);
    }
  }

  private add(part: string) {
    if (!part) return;
    this.parts.push(part);
    this.partChars += part.length;
    if (!this.started && this.partChars >= HEADER_START.length) {
      this.started = true;
      if (!this.parts.join('').startsWith(HEADER_START)) throw notUploads(FULL_BACKUP);
    }
    if (this.partChars > MAX_LINE_CHARS) throw notUploads('a line is longer than any receipts backup writes');
  }

  _write(chunk: Buffer, _enc: BufferEncoding, done: (e?: Error | null) => void) {
    this.take(this.decoder.write(chunk), false).then(() => done(), (e: Error) => done(e));
  }

  _final(done: (e?: Error | null) => void) {
    this.take(this.decoder.end(), true).then(() => done(), (e: Error) => done(e));
  }
}

/**
 * يفتح ملف نسخة الإيصالات (JSON أو `.patronbak`) من القرص كمجرى ويستعيده. على من يستدعيه أن يفحص
 * الملف كاملًا قبل ذلك (restore-runner يفعل: scanBackupFile) فلا يُكتب شيء من ملف تالف أو مقفل
 * بعبارة خاطئة، لأن GCM لا يتحقق من الملف إلا في آخره.
 */
export async function restoreUploadsFile(
  prisma: Pick<PrismaService, 'upload'>,
  path: string,
  secrets: DecryptSecrets = {},
): Promise<UploadsRestoreResult> {
  const { stages, damaged } = await openBackupFile(path, secrets);
  const restorer = new UploadsRestorer(prisma);
  try {
    await pipeline([...stages, new LineSink((line) => restorer.line(line))]);
  } catch (e) {
    // خطأ في محتوى الملف يبقى كما هو؛ غيره في ملف مشفّر = عبارة خاطئة أو ملف تالف
    if (e instanceof BadRequestException || !damaged) throw e;
    throw damaged;
  }
  return restorer.end();
}
