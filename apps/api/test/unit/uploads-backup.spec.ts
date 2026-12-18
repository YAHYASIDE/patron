import { randomBytes, randomUUID } from 'crypto';
import { createWriteStream } from 'fs';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';

import { BackupService, inspectBackup } from '../../src/modules/admin-tools/backup.service';
import { encryptingStreams } from '../../src/modules/admin-tools/backup-crypto';
import {
  exportUploadsTo, readGroups, restoreUploadsFile, UPLOADS_PAGING, UploadsPaging, UploadsRestorer, UploadsRowSink,
} from '../../src/modules/admin-tools/uploads-backup';

type Row = Record<string, unknown>;
const MB = 1024 * 1024;
/** صورة JPEG كما يقبلها الرفع (أول بايتاتها FF D8 FF)، بطول `n`. */
const jpeg = (n: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), randomBytes(Math.max(0, n - 3))]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** صف من جدول uploads كما يعيده Prisma: الصورة Uint8Array. */
function upload(n: number, bytes: Buffer, extra: Row = {}) {
  return {
    id: id(n), kind: 'payment_proof', mime: 'image/jpeg', size: bytes.length, data: new Uint8Array(bytes), isPublic: false,
    userId: id(900), paymentId: id(800 + n), createdAt: new Date(Date.UTC(2026, 11, 1, 0, n)), ...extra,
  };
}

/**
 * جدول وهمي يجيب كما يفعل Postgres: أعمدة الصفحة (select) بالترتيب وبعد آخر معرّف، ثم الصور
 * بقائمة معرّفات. يسجّل كل قراءة: كم صورة جاءت في الطلب الواحد ومجموع أحجامها.
 */
function fakeDb(rows: ReturnType<typeof upload>[]) {
  const reads: Array<{ ids: number; bytes: number }> = [];
  const pages: Row[] = [];
  const sorted = [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));
  const upload = {
    count: jest.fn(() => Promise.resolve(rows.length)),
    findMany: jest.fn((args: { where?: { id: { gt?: string; in?: string[] } }; take?: number; select?: Row }) => {
      if (args.select) {
        pages.push(args);
        const after = args.where?.id.gt;
        return Promise.resolve(sorted.filter((r) => !after || r.id > after).slice(0, args.take).map((r) => ({ id: r.id, size: r.size })));
      }
      const want = new Set(args.where?.id.in ?? []);
      const got = sorted.filter((r) => want.has(r.id));
      reads.push({ ids: got.length, bytes: got.reduce((a, r) => a + r.size, 0) });
      return Promise.resolve(got);
    }),
  };
  const prisma = { upload, $transaction: jest.fn((fn: (tx: unknown) => unknown) => fn({ upload })) };
  return { prisma, reads, pages };
}

async function exportText(rows: ReturnType<typeof upload>[], paging?: UploadsPaging) {
  const db = fakeDb(rows);
  const chunks: Buffer[] = [];
  const summary = await exportUploadsTo(db.prisma as never, [
    new Writable({
      write(chunk: Buffer, _enc, done) {
        chunks.push(Buffer.from(chunk));
        done();
      },
    }),
  ], paging);
  return { ...db, summary, text: Buffer.concat(chunks).toString('utf8') };
}

/** جدول وهمي للاستعادة: ما يوجد معرّفه يُترك (ON CONFLICT DO NOTHING). */
function fakeTarget(existing: string[] = [], topups: string[] = []) {
  const rows = new Map<string, Row>(existing.map((i) => [i, { id: i, data: Buffer.from('old') }]));
  const batches: number[] = [];
  const upload = {
    createMany: jest.fn(({ data, skipDuplicates }: { data: Row[]; skipDuplicates: boolean }) => {
      expect(skipDuplicates).toBe(true);
      batches.push(data.length);
      let count = 0;
      for (const r of data) {
        if (rows.has(String(r.id))) continue;
        rows.set(String(r.id), r);
        count++;
      }
      return Promise.resolve({ count });
    }),
  };
  // طلبات شحن المحفظة الموجودة (إيصالاتها تشير إليها بمفتاح أجنبي)
  const walletTopup = {
    findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(where.id.in.filter((i) => topups.includes(i)).map((i) => ({ id: i })))),
  };
  return { prisma: { upload, walletTopup }, rows, batches };
}

/** ملفات الاختبار غير المشفّرة (الاستعادة الحقيقية ترفضها). */
const PLAIN = { allowPlain: true };
let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'patron-uploads-test-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('readGroups', () => {
  it('never reads more than a few images at once: a row cap and a byte cap, a big image alone', () => {
    const page = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1].map((mb, i) => ({ id: `s${i}`, size: mb * 1000 }));
    expect(readGroups(page).map((g) => g.length)).toEqual([UPLOADS_PAGING.maxRows, 10 - UPLOADS_PAGING.maxRows]);
    const big = [3, 3, 3, 9, 1, 4, 4].map((mb, i) => ({ id: `b${i}`, size: mb * MB }));
    expect(readGroups(big, { ...UPLOADS_PAGING, maxBytes: 8 * MB })).toEqual([['b0', 'b1'], ['b2'], ['b3'], ['b4', 'b5'], ['b6']]);
    // الافتراضي 4MB: صورة 4MB تُقرأ وحدها
    expect(readGroups(big).every((g) => g.length === 1)).toBe(true);
    expect(readGroups([])).toEqual([]);
  });
});

describe('exportUploadsTo', () => {
  it('writes one row per line in one snapshot, reading images in small groups', async () => {
    const images = Array.from({ length: 7 }, (_, i) => randomBytes(i === 3 ? 3 * MB : 200_000));
    const rows = images.map((b, i) => upload(7 - i, b)); // بغير ترتيب المعرّفات
    const paging = { idsPerPage: 3, maxRows: 2, maxBytes: 1 * MB };
    const { text, summary, reads, pages, prisma } = await exportText(rows, paging);

    expect((prisma.$transaction.mock.calls[0] as unknown[])[1]).toMatchObject({ isolationLevel: 'RepeatableRead' });
    // صفحات الأعمدة بالمفتاح: كل صفحة بعد آخر معرّف في سابقتها، والصور لا تُقرأ معها
    expect(pages.map((p) => (p as { where?: { id: { gt: string } } }).where?.id.gt)).toEqual([undefined, id(3), id(6)]);
    expect(pages.every((p) => JSON.stringify((p as { select: Row }).select) === '{"id":true,"size":true}')).toBe(true);
    // لا قراءة تتجاوز صورتين ولا 1MB إلا صورة واحدة أكبر منه
    expect(reads.every((r) => r.ids <= 2 && (r.bytes <= MB || r.ids === 1))).toBe(true);
    expect(reads.reduce((a, r) => a + r.ids, 0)).toBe(7);

    expect(summary).toMatchObject({ version: 1, counts: { upload: 7 } });
    const lines = text.split('\n');
    expect(lines[0]).toBe(`{"kind":"patron-uploads","version":1,"exportedAt":"${summary.exportedAt}","counts":{"upload":7},"tables":{"upload":[`);
    expect(lines.slice(-2)).toEqual([']}}', '']);
    expect(lines[2].startsWith(',{"id"')).toBe(true);
    // ملف JSON صالح يمرّ بالفحص، والصورة تعود بايتًا ببايت
    const parsed = JSON.parse(text) as { tables: { upload: Row[] } };
    expect(inspectBackup(parsed)).toMatchObject({ ok: true, kind: 'uploads', counts: { upload: 7 } });
    const first = parsed.tables.upload[0];
    expect(first).toMatchObject({ id: id(1), kind: 'payment_proof', mime: 'image/jpeg', paymentId: id(801), createdAt: '2026-12-01T00:01:00.000Z' });
    expect(Object.keys(first).pop()).toBe('data');
    expect(Buffer.from(String(first.data), 'base64').equals(images[6])).toBe(true);
  });

  it('writes an empty table as an empty list, and fails rather than write a file whose count is wrong', async () => {
    const { text } = await exportText([]);
    expect(JSON.parse(text)).toMatchObject({ counts: { upload: 0 }, tables: { upload: [] } });

    const db = fakeDb([upload(1, Buffer.from('x'))]);
    db.prisma.upload.count.mockResolvedValueOnce(2);
    await expect(exportUploadsTo(db.prisma as never, [new Writable({ write: (_c, _e, done) => done() })])).rejects.toThrow(
      'Table upload changed while it was read (2 counted, 1 read)',
    );
  });

  it('is what BackupService.exportUploadsTo runs', async () => {
    const db = fakeDb([upload(1, Buffer.from('x'))]);
    const sink = new Writable({ write: (_c, _e, done) => done() });
    await expect(new BackupService(db.prisma as never).exportUploadsTo([sink])).resolves.toMatchObject({ counts: { upload: 1 } });
  });
});

describe('restoring a receipts file', () => {
  const lines = (text: string) => text.split('\n');

  async function restore(text: string, existing: string[] = [], batch?: number) {
    const target = fakeTarget(existing);
    const r = new UploadsRestorer(target.prisma as never, batch);
    for (const line of lines(text)) await r.line(line);
    return { result: await r.end(), ...target };
  }

  it('adds what is missing, in small batches, and never writes over an image that is there', async () => {
    const images = Array.from({ length: 5 }, () => jpeg(1000));
    const { text } = await exportText(images.map((b, i) => upload(i + 1, b, i === 2 ? { userId: null, paymentId: null, isPublic: true, kind: 'logo' } : {})));

    const { result, rows, batches } = await restore(text, [id(2)], 2);
    expect(result).toMatchObject({ total: 5, inserted: 4, skipped: 1 });
    expect(batches).toEqual([2, 2, 1]);
    // الموجودة بقيت كما هي
    expect((rows.get(id(2)) as { data: Buffer }).data.toString()).toBe('old');
    const back = rows.get(id(1)) as { data: Buffer; createdAt: Date; size: number };
    expect(back.data.equals(images[0])).toBe(true);
    expect(back.createdAt).toEqual(new Date(Date.UTC(2026, 11, 1, 0, 1)));
    expect(rows.get(id(3))).toMatchObject({ kind: 'logo', isPublic: true, userId: null, paymentId: null });

    // مرة ثانية: لا شيء جديد
    const again = await restore(text, [...rows.keys()]);
    expect(again.result).toMatchObject({ total: 5, inserted: 0, skipped: 5 });
  });

  it('restores only what the upload path accepts: known kinds, real images of their declared type, true sizes up to 4 MB', async () => {
    const png = Buffer.concat([PNG, randomBytes(50)]);
    const rows = [
      upload(1, jpeg(100)),
      upload(2, png, { mime: 'image/png', kind: 'logo', isPublic: true, userId: null, paymentId: null }),
      // إيصال يدّعي أنه عام: يُستعاد خاصًّا
      upload(3, jpeg(100), { isPublic: true }),
      upload(4, jpeg(100), { kind: 'usdt_proof', isPublic: true }),
      upload(5, jpeg(100), { kind: 'avatar' }),
      upload(6, Buffer.from('<html><script>alert(1)</script>'), { mime: 'text/html' }),
      upload(7, png, { mime: 'image/jpeg' }),
      upload(8, jpeg(100), { size: 99 }),
      upload(9, jpeg(4 * MB + 1)),
      upload(10, Buffer.from('GIF89a'), { mime: 'image/gif' }),
    ];
    const { text } = await exportText(rows);
    const { result, rows: stored } = await restore(text);
    expect(result).toMatchObject({ total: 10, inserted: 4, skipped: 0, rejected: 6 });
    expect([...stored.keys()].sort()).toEqual([id(1), id(2), id(3), id(4)]);
    expect(stored.get(id(2))).toMatchObject({ isPublic: true, kind: 'logo' });
    expect(stored.get(id(3))).toMatchObject({ isPublic: false, kind: 'payment_proof' });
    expect(stored.get(id(4))).toMatchObject({ isPublic: false, kind: 'usdt_proof' });
    expect(result.rejections).toEqual([
      `${id(5)}: kind "avatar" is not one this app writes`,
      `${id(6)}: not a JPEG, PNG or WebP image`,
      `${id(7)}: declared image/jpeg but the bytes are image/png`,
      `${id(8)}: size 99 does not match its 100 bytes`,
      `${id(9)}: larger than 4194304 bytes`,
      `${id(10)}: not a JPEG, PNG or WebP image`,
    ]);
  });

  it('restores a wallet top-up receipt private and linked, but only once its top-up is back', async () => {
    const topup = id(700);
    const rows = [
      upload(1, jpeg(100), { kind: 'topup_proof', paymentId: null, walletTopupId: topup, isPublic: true }),
      upload(2, jpeg(100)),
    ];
    const { text } = await exportText(rows);

    // النسخة الكاملة لم تُستعد: الإيصال يُرفض (لا تفشل الاستعادة كلها) والباقي يُدرج
    const first = fakeTarget();
    const r1 = new UploadsRestorer(first.prisma as never);
    for (const line of lines(text)) await r1.line(line);
    const res1 = await r1.end();
    expect(res1).toMatchObject({ total: 2, inserted: 1, rejected: 1 });
    expect(res1.rejections[0]).toBe(`${id(1)}: its wallet top-up is not in the database (restore the full backup first)`);

    // بعدها: يُدرج خاصًّا ومرتبطًا بطلبه
    const second = fakeTarget([id(2)], [topup]);
    const r2 = new UploadsRestorer(second.prisma as never);
    for (const line of lines(text)) await r2.line(line);
    expect(await r2.end()).toMatchObject({ total: 2, inserted: 1, skipped: 1, rejected: 0 });
    expect(second.rows.get(id(1))).toMatchObject({ kind: 'topup_proof', walletTopupId: topup, isPublic: false });
  });

  it('lists only the first rejections, however many there are', async () => {
    const { text } = await exportText(Array.from({ length: 30 }, (_, i) => upload(i + 1, Buffer.from('x'), { size: 1 })));
    const { result } = await restore(text);
    expect(result).toMatchObject({ total: 30, inserted: 0, rejected: 30 });
    expect(result.rejections).toHaveLength(20);
  });

  it('refuses what is not a receipts file, a bad row, a cut file and a wrong count', async () => {
    const { text } = await exportText([upload(1, Buffer.from('a')), upload(2, Buffer.from('b'))]);
    const why = async (t: string) => {
      try {
        await restore(t);
        return 'restored';
      } catch (e) {
        return (e as Error).message;
      }
    };
    expect(await why('{"version":4,"exportedAt":"x","counts":{},"tables":{"currency":[')).toContain('restore it as a full backup');
    expect(await why('not json')).toContain('the first line is not its header');
    expect(await why(text.replace('"version":1', '"version":9'))).toContain('version 9');
    expect(await why(text.replace(/"mime":"image\/jpeg"/, '"mime":5'))).toContain('wrong type');
    expect(await why(text.replace(/"data":"[^"]*"/, '"data":"not base64!"'))).toContain('wrong type');
    expect(await why(text.replace(/"id":"[^"]*"/, '"id":"../../etc"'))).toContain('wrong type');
    expect(await why(lines(text).slice(0, 3).join('\n'))).toContain('cut short');
    expect(await why(text.replace('"counts":{"upload":2}', '"counts":{"upload":3}'))).toContain('announces 3 rows but holds 2');
    expect(await why(`${text}\n{"id":"x"}`)).toContain('content after the end');
    expect(await why(text.replace(/\n,\{.*\n/, '\n,{broken\n'))).toContain('not valid JSON');
  });

  it('decodes each image piece by piece, however the text is cut (even inside the data marker)', async () => {
    // أطوال مختلفة بباقي القسمة على 3: base64 بحشو وبلا حشو
    const images = [jpeg(10_000), jpeg(3), jpeg(4), jpeg(5), jpeg(7)];
    const { text } = await exportText(images.map((b, i) => upload(i + 1, b)));
    for (const size of [1, 3, 7, 4096]) {
      const target = fakeTarget();
      const restorer = new UploadsRestorer(target.prisma as never);
      const parts = text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? [];
      await pipeline([Readable.from(parts), new UploadsRowSink(restorer)]);
      await expect(restorer.end()).resolves.toMatchObject({ total: 5, inserted: 5 });
      images.forEach((b, i) => expect((target.rows.get(id(i + 1)) as { data: Buffer }).data.equals(b)).toBe(true));
    }
    // صف قبل الرأس، ونص صورة بحشو في وسطه، وما بعد علامة الإغلاق
    await expect(new UploadsRestorer(fakeTarget().prisma as never).row({}, Buffer.alloc(0))).rejects.toThrow('not its header');
    const sink = async (t: string) => {
      const restorer = new UploadsRestorer(fakeTarget().prisma as never);
      await pipeline([Readable.from([t]), new UploadsRowSink(restorer)]);
      return restorer.end();
    };
    const head = text.split('\n')[0].replace('"counts":{"upload":5}', '"counts":{}');
    const row = (data: string, tail = '"}') => `${head}\n{"id":"${id(1)}","kind":"k","mime":"m","size":1,"isPublic":false,"createdAt":"2026-12-01T00:00:00.000Z","data":"${data}${tail}\n]}}\n`;
    await expect(sink(row('AQ==')).then((r) => r.total)).resolves.toBe(1);
    await expect(sink(row('AQ==AQ=='))).rejects.toThrow('wrong type');
    await expect(sink(row('AQ==', '"} x'))).rejects.toThrow('not valid JSON');
    await expect(sink(row('A'))).rejects.toThrow('not valid JSON');
    await expect(sink(`${head}\n{"id":"${id(1)}","data":"AQ==`)).rejects.toThrow('cut short');
    await expect(sink(`${head}\n,[1,"data":"AQ=="}\n`)).rejects.toThrow('not valid JSON');
  });

  it('reads a file from the disk as a stream, plain or encrypted, and calls a wrong passphrase what it is', async () => {
    const images = Array.from({ length: 3 }, () => jpeg(300_000));
    const { text } = await exportText(images.map((b, i) => upload(i + 1, b)));
    const plain = join(dir, 'uploads.json');
    await writeFile(plain, text);
    const a = fakeTarget();
    // ملف غير مشفّر لا يُستعاد: التطبيق لا يكتبه إلا مشفّرًا
    await expect(restoreUploadsFile(a.prisma as never, plain)).rejects.toMatchObject({ code: 'NOT_A_BACKUP' });
    expect(a.rows.size).toBe(0);
    await expect(restoreUploadsFile(a.prisma as never, plain, {}, PLAIN)).resolves.toMatchObject({ total: 3, inserted: 3, skipped: 0, rejected: 0 });

    const passphrase = `test-${randomUUID()}`;
    const locked = join(dir, 'uploads.patronbak');
    // قطع صغيرة: السطر الواحد (صورة) يصل على أجزاء كثيرة
    const parts = text.match(/[\s\S]{1,7000}/g) ?? [];
    await pipeline([Readable.from(parts), ...(await encryptingStreams({ passphrase, params: { N: 2 ** 14, r: 8, p: 1 } })), createWriteStream(locked)]);
    const b = fakeTarget();
    const svc = new BackupService(b.prisma as never);
    await expect(svc.restoreUploads(locked, { passphrase })).resolves.toMatchObject({ total: 3, inserted: 3 });
    expect((b.rows.get(id(3)) as { data: Buffer }).data.equals(images[2])).toBe(true);
    await expect(restoreUploadsFile(fakeTarget().prisma as never, locked, { passphrase: `${passphrase}x` })).rejects.toMatchObject({
      code: 'WRONG_PASSPHRASE_OR_DAMAGED',
    });

    // محتوى غير صالح يُذكر كما هو حتى في ملف مشفّر
    const bad = join(dir, 'bad.patronbak');
    await pipeline([Readable.from(['{"version":4,"tables":{\n']), ...(await encryptingStreams({ passphrase, params: { N: 2 ** 14, r: 8, p: 1 } })), createWriteStream(bad)]);
    await expect(restoreUploadsFile(fakeTarget().prisma as never, bad, { passphrase })).rejects.toThrow('the first line is not its header');
    const notJson = join(dir, 'bad.json');
    await writeFile(notJson, '{"kind":"patron-uploads","version":1,"counts":{"upload":0},"tables":{"upload":[\n');
    await expect(restoreUploadsFile(fakeTarget().prisma as never, notJson, {}, PLAIN)).rejects.toThrow('cut short');

    // دون سطر جديد في الآخر: يُقرأ السطر الأخير أيضًا
    const noNewline = join(dir, 'no-newline.json');
    await writeFile(noNewline, text.trimEnd());
    await expect(restoreUploadsFile(fakeTarget().prisma as never, noNewline, {}, PLAIN)).resolves.toMatchObject({ total: 3, inserted: 3 });
    // النسخة الكاملة (سطر واحد طويل) تُرفض من أول بايتاتها، وسطر أطول من أي صورة يُرفض
    const full = join(dir, 'full.json');
    await writeFile(full, JSON.stringify({ version: 4, exportedAt: 'x', counts: {}, tables: { currency: [{ code: 'USD', pad: 'x'.repeat(100_000) }] } }));
    await expect(restoreUploadsFile(fakeTarget().prisma as never, full, {}, PLAIN)).rejects.toThrow('restore it as a full backup');
    const long = join(dir, 'long.json');
    await writeFile(long, `${text.split('\n')[0]}\n{"id":"${'A'.repeat(17 * MB)}`);
    await expect(restoreUploadsFile(fakeTarget().prisma as never, long, {}, PLAIN)).rejects.toThrow('a line is longer than any receipts backup writes');
  });
});
