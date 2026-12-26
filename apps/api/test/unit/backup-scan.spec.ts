import { randomBytes, randomUUID } from 'crypto';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { createWriteStream } from 'fs';

import { BackupShapeScanner, BackupJsonError, MAX_DEPTH, MAX_TABLES, hashFile, scanBackupFile } from '../../src/modules/admin-tools/backup-scan';
import { encryptingStreams, encryptWithKey, sha256Hex } from '../../src/modules/admin-tools/backup-crypto';
import { inspectBackup, inspectShape, shapeOf } from '../../src/modules/admin-tools/backup.service';

/** يغذّي المحلّل بالنص قطعًا من `size` حرفًا. */
function scan(text: string, size = text.length) {
  const s = new BackupShapeScanner();
  for (let i = 0; i < text.length; i += size) s.feed(text.slice(i, i + size));
  return s.end();
}

const FILE = {
  version: 3,
  exportedAt: '2026-10-20T08:15:30.000Z',
  counts: { currency: 1, user: 2, order: 1 },
  tables: {
    currency: [{ code: 'USD', nameAr: 'دولار \u0645', symbol: '$' }],
    user: [{ id: 'a', fullName: 'A "quoted" \\ name\n', tags: ['x', { y: [1, 2.5e3, -0.1] }] }, { id: 'b', ok: true, none: null }],
    order: [{ id: 'o1', note: '{"not":"json"} ] [ , :' }],
  },
};

describe('BackupShapeScanner', () => {
  it('finds what inspectBackup needs, however the text is cut', () => {
    const text = JSON.stringify(FILE, null, 1);
    const expected = shapeOf(FILE);
    for (const size of [1, 2, 3, 7, 64, text.length]) {
      expect(scan(text, size)).toEqual(expected);
    }
    // رموز الهروب في المفاتيح والقيم، مقطوعة في وسط \u
    const escaped = '{"vers\\u0069on":3,"tables":{"cur\\u0072ency":[{"a":"\\u0041\\n"}]}}';
    for (const size of [1, 2, 5]) {
      expect(scan(escaped, size)).toEqual({ version: 3, exportedAt: undefined, counts: undefined, tables: new Map([['currency', 1]]) });
    }
  });

  it('names a table that is not a list of rows and odd headers, like inspectBackup', () => {
    for (const file of [
      { version: '3', exportedAt: 5, counts: 'x', tables: { order: 'x', user: [1, 2], mystery: [] } },
      { version: { v: 3 }, tables: [] },
      { tables: { currency: [[1], {}] } },
      [],
      'text',
      7,
    ]) {
      // الحكم نفسه حرفيًا كتحليل الملف كاملًا
      const check = inspectShape(scan(JSON.stringify(file), 3));
      expect(check).toEqual(inspectBackup(file));
      expect(check.problems.length).toBeGreaterThan(0);
    }
  });

  it('refuses text that is not JSON, or is cut short', () => {
    const text = JSON.stringify(FILE);
    for (const bad of [
      '', 'not a backup', text.slice(0, -1), `${text}}`, `${text} {}`, '{"a":1,}', '[1,]', '{"a" 1}', '{a:1}', '{"a":tru}',
      '{"a":"x\ny"}', '{"a":"\\q"}', '{"a":"\\u12G4"}', '{"a":01}', '{"a":[1 2]}', '{"a":1]', '[1}', ':', ',',
    ]) {
      expect(() => scan(bad, 2)).toThrow(BackupJsonError);
    }
  });

  it('refuses a made-up file that would fill the memory: deep nesting or a huge list of tables', () => {
    expect(() => scan('['.repeat(MAX_DEPTH + 1), 1000)).toThrow('Nested too deeply');
    expect(() => scan(`${'['.repeat(MAX_DEPTH)}${']'.repeat(MAX_DEPTH)}`)).not.toThrow();
    const keys = Array.from({ length: MAX_TABLES + 1 }, (_, i) => `"t${i}":[]`).join(',');
    expect(() => scan(`{"version":3,"tables":{${keys}}}`)).toThrow('Too many tables');
  });
});

describe('scanBackupFile', () => {
  let dir = '';
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'patron-scan-test-'));
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('checks plain and encrypted files from the disk; a stream-sealed file is the same format', async () => {
    const plain = join(dir, 'plain.json');
    await writeFile(plain, JSON.stringify(FILE));
    await expect(scanBackupFile(plain)).resolves.toEqual({ encrypted: false, check: inspectBackup(FILE) });

    const key = randomBytes(32);
    const oneShot = join(dir, 'one-shot.patronbak');
    await writeFile(oneShot, await encryptWithKey(Buffer.from(JSON.stringify(FILE)), key));
    await expect(scanBackupFile(oneShot, { keyHex: key.toString('hex') })).resolves.toMatchObject({ encrypted: true, check: { ok: true, totalRows: 4 } });

    const streamed = join(dir, 'streamed.patronbak');
    const text = JSON.stringify(FILE);
    await pipeline([Readable.from([text.slice(0, 10), text.slice(10)]), ...(await encryptingStreams({ key })), createWriteStream(streamed)]);
    await expect(scanBackupFile(streamed, { keyHex: key.toString('hex') })).resolves.toMatchObject({ encrypted: true, check: { ok: true } });

    const passphrase = `test-${randomUUID()}`;
    const locked = join(dir, 'locked.patronbak');
    await pipeline([Readable.from([text]), ...(await encryptingStreams({ passphrase, params: { N: 2 ** 14, r: 8, p: 1 } })), createWriteStream(locked)]);
    await expect(scanBackupFile(locked, { passphrase })).resolves.toMatchObject({ encrypted: true, check: { ok: true } });
    await expect(scanBackupFile(locked, { passphrase: `${passphrase}x` })).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE_OR_DAMAGED' });
    await expect(scanBackupFile(locked)).rejects.toMatchObject({ code: 'PASSPHRASE_REQUIRED' });
  });

  it('checks a receipts file the same way, its long images skipped, and honours a size limit', async () => {
    const image = randomBytes(200_000).toString('base64');
    const text =
      '{"kind":"patron-uploads","version":1,"exportedAt":"2026-12-18T00:00:00.000Z","counts":{"upload":2},"tables":{"upload":[\n' +
      `{"id":"a","data":"${image}"}\n,{"id":"b","data":"${image}"}\n]}}\n`;
    const path = join(dir, 'uploads.json');
    await writeFile(path, text);
    await expect(scanBackupFile(path)).resolves.toEqual({
      encrypted: false,
      check: { ok: true, kind: 'uploads', version: 1, exportedAt: '2026-12-18T00:00:00.000Z', counts: { upload: 2 }, totalRows: 2, problems: [] },
    });
    expect(scan(text, 4096).kind).toBe('patron-uploads');
    await expect(scanBackupFile(path, {}, { maxBytes: 1000 })).rejects.toMatchObject({ code: 'NOT_A_BACKUP' });
  });

  it('hashes a file as a stream', async () => {
    const path = join(dir, 'h');
    const bytes = randomBytes(300_000);
    await writeFile(path, bytes);
    await expect(hashFile(path)).resolves.toEqual({ sizeBytes: bytes.length, sha256: sha256Hex(bytes) });
  });
});
