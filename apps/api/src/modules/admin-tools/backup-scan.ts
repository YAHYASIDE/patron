import { createHash } from 'crypto';
import { createReadStream } from 'fs';
import { StringDecoder } from 'string_decoder';
import { Writable } from 'stream';
import { pipeline } from 'stream/promises';

import { BackupCryptoError, DecryptSecrets, openBackupFile } from './backup-crypto';
import { BackupCheck, BackupShape, inspectShape } from './backup.service';

/**
 * التحقق من ملف نسخة دون تحميله في الذاكرة.
 *
 * ملف متجر كبير قد يبلغ عشرات الميغابايت، وJSON.parse له يحتاج أضعاف ذلك، والخادم 512MB. لذلك
 * يُقرأ الملف كمجرى (وفكّ التشفير والضغط كمجرى أيضًا) ويمرّ على محلّل JSON صغير يتأكد من صحة
 * البنية كلها ويحفظ فقط ما يحتاجه الفحص: النوع والإصدار والوقت والأعداد المعلنة وعدد صفوف كل جدول.
 * الملف نفسه يُفحص هكذا سواء كان النسخة الكاملة أو نسخة الإيصالات والصور (صور base64 طويلة تُتخطّى
 * دون أن تُحفظ).
 */

/** JSON غير صالح (أو مقطوع). */
export class BackupJsonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupJsonError';
  }
}

type Kind = 'object' | 'array' | 'string' | 'literal';
/** قيم الرأس التي تُحفظ من جذر الملف. */
type Header = 'kind' | 'version' | 'exportedAt';
/** دور الحاوية في ملف النسخة: الجذر، كائن الجداول، جدول، أو كائن الأعداد. */
type Role = 'root' | 'tables' | 'table' | 'counts' | null;

const enum S {
  ObjKeyOrEnd,
  ObjKey,
  ObjColon,
  ObjValue,
  ObjCommaOrEnd,
  ArrValueOrEnd,
  ArrValue,
  ArrCommaOrEnd,
}

interface Frame {
  arr: boolean;
  state: S;
  role: Role;
  /** المفتاح الحالي (يُحفظ فقط في الجذر وكائن الجداول). */
  key: string | null;
  /** اسم الجدول لإطار `table`، وهل وُجد فيه عنصر ليس صفًا. */
  table?: string;
  bad?: boolean;
}

const WS = /[ \t\r\n]*/y;
const STR = /[^"\\\u0000-\u001f]*/y;
const LIT = /[-+.0-9a-zA-Z]*/y;
const LITERAL = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/;
const HEX = /^[0-9a-fA-F]$/;
const ESCAPES = '"\\/bfnrt';
/** ما يُحفظ من نص مفتاح أو قيمة؛ الأطول لا يلزم الفحص. */
const MAX_CAPTURE = 10_000;
/** كائن الأعداد صغير (سطر لكل جدول)؛ إن تجاوز هذا فهو ليس من ملفاتنا ولا يُحفظ. */
const MAX_COUNTS = 1024 * 1024;
/** أعمق تداخل مقبول: نسخنا لا تتجاوز بضعة مستويات، والحد يمنع ملفًا مصنوعًا من ملء الذاكرة بالأقواس. */
export const MAX_DEPTH = 256;
/** أكثر عدد من الجداول يُقبل في `tables` (عندنا بضع عشرات)؛ ملف بملايين المفاتيح ليس من ملفاتنا. */
export const MAX_TABLES = 1000;
/**
 * أكبر نص يُفحص بعد فكّ الضغط في الخادم: يمنع ملفًا صغيرًا مضغوطًا من التضخّم بلا نهاية. أداة
 * الاستعادة (restore-runner) ترفعه لنسخة إيصالات كبيرة، فهي تعمل على ملف المالك نفسه.
 */
export const MAX_SCAN_BYTES = 1024 * 1024 * 1024;

const skip = (re: RegExp, s: string, i: number) => {
  re.lastIndex = i;
  re.test(s);
  return re.lastIndex;
};

/** محلّل JSON تدريجي: يُغذّى قطعًا نصية ويبني BackupShape. */
export class BackupShapeScanner {
  private readonly stack: Frame[] = [];
  private rootDone = false;
  private started = false;

  private inString = false;
  private stringIsKey = false;
  /** 0 لا شيء، 1 بعد شرطة مائلة، 2..5 أرقام \u الباقية + 1. */
  private escape = 0;
  private capture: string | null = null;
  private captureFor: 'key' | Header | null = null;

  private literal: string | null = null;
  private literalFor: Header | null = null;

  private counts: { parts: string[]; size: number; depth: number } | null = null;

  private readonly shape: BackupShape = { kind: undefined, version: undefined, exportedAt: undefined, counts: undefined, tables: null };

  feed(s: string) {
    let i = 0;
    let captureFrom = 0;
    let countsFrom = 0;
    const n = s.length;
    while (i < n) {
      if (this.inString) {
        if (this.escape === 1) {
          const c = s[i];
          if (c === 'u') this.escape = 5;
          else if (ESCAPES.includes(c)) this.escape = 0;
          else throw new BackupJsonError('Bad escape in a string');
          i++;
          continue;
        }
        if (this.escape > 1) {
          if (!HEX.test(s[i])) throw new BackupJsonError('Bad \\u escape in a string');
          this.escape = this.escape === 2 ? 0 : this.escape - 1;
          i++;
          continue;
        }
        const j = skip(STR, s, i);
        if (j >= n) {
          i = n;
          break;
        }
        const c = s[j];
        if (c === '\\') {
          this.escape = 1;
          i = j + 1;
          continue;
        }
        if (c !== '"') throw new BackupJsonError('Control character in a string');
        if (this.capture !== null) this.addCapture(s.slice(captureFrom, j));
        this.inString = false;
        i = j + 1;
        this.endString();
        continue;
      }
      if (this.literal !== null) {
        const j = skip(LIT, s, i);
        this.literal += s.slice(i, j);
        if (this.literal.length > 64) throw new BackupJsonError('Bad value');
        if (j >= n) {
          i = n;
          break;
        }
        i = j;
        this.endLiteral();
        continue;
      }
      i = skip(WS, s, i);
      if (i >= n) break;
      const c = s[i];
      const top = this.stack[this.stack.length - 1];
      switch (c) {
        case '{':
        case '[':
          this.beginValue(c === '{' ? 'object' : 'array');
          if (this.counts && this.stack.length === this.counts.depth && c === '{' && !this.counts.parts.length) countsFrom = i;
          i++;
          break;
        case '"':
          if (top && !top.arr && (top.state === S.ObjKeyOrEnd || top.state === S.ObjKey)) {
            this.stringIsKey = true;
            this.capture = top.role === 'root' || top.role === 'tables' ? '' : null;
            this.captureFor = this.capture !== null ? 'key' : null;
            top.state = S.ObjColon;
          } else {
            this.stringIsKey = false;
            this.beginValue('string');
          }
          this.inString = true;
          i++;
          captureFrom = i;
          break;
        case ':':
          if (!top || top.arr || top.state !== S.ObjColon || this.inString) throw new BackupJsonError('Unexpected ":"');
          top.state = S.ObjValue;
          i++;
          break;
        case ',':
          if (!top) throw new BackupJsonError('Unexpected ","');
          if (top.arr && top.state === S.ArrCommaOrEnd) top.state = S.ArrValue;
          else if (!top.arr && top.state === S.ObjCommaOrEnd) top.state = S.ObjKey;
          else throw new BackupJsonError('Unexpected ","');
          i++;
          break;
        case '}':
        case ']': {
          const closesArr = c === ']';
          if (!top || top.arr !== closesArr) throw new BackupJsonError(`Unexpected "${c}"`);
          const ok = closesArr
            ? top.state === S.ArrValueOrEnd || top.state === S.ArrCommaOrEnd
            : top.state === S.ObjKeyOrEnd || top.state === S.ObjCommaOrEnd;
          if (!ok) throw new BackupJsonError(`Unexpected "${c}"`);
          if (this.counts && top.role === 'counts') {
            this.addCounts(s.slice(countsFrom, i + 1));
            this.endCounts();
          }
          this.stack.pop();
          i++;
          this.afterValue();
          break;
        }
        default:
          this.beginValue('literal');
          this.literal = '';
          break;
      }
    }
    if (this.inString && this.capture !== null) this.addCapture(s.slice(captureFrom));
    if (this.counts) this.addCounts(s.slice(countsFrom));
  }

  /** نهاية الملف: يجب أن تكون قيمة الجذر قد اكتملت. */
  end(): BackupShape {
    if (this.literal !== null) this.endLiteral();
    if (this.inString || this.stack.length || !this.rootDone) throw new BackupJsonError('The file is cut short');
    return this.shape;
  }

  private addCapture(part: string) {
    if (this.capture === null) return;
    this.capture = this.capture.length + part.length > MAX_CAPTURE ? null : this.capture + part;
  }

  private addCounts(part: string) {
    if (!this.counts || !part) return;
    this.counts.size += part.length;
    if (this.counts.size > MAX_COUNTS) this.counts = null;
    else this.counts.parts.push(part);
  }

  private endCounts() {
    if (!this.counts) return;
    try {
      this.shape.counts = JSON.parse(this.counts.parts.join('')) as unknown;
    } catch {
      throw new BackupJsonError('Bad counts');
    }
    this.counts = null;
  }

  private decoded(raw: string | null): string | null {
    if (raw === null) return null;
    try {
      return JSON.parse(`"${raw}"`) as string;
    } catch {
      throw new BackupJsonError('Bad string');
    }
  }

  private endString() {
    const value = this.decoded(this.capture);
    const target = this.captureFor;
    this.capture = null;
    this.captureFor = null;
    if (this.stringIsKey) {
      const top = this.stack[this.stack.length - 1];
      top.key = value;
      return;
    }
    if (target && target !== 'key') this.shape[target] = value ?? '';
    this.afterValue();
  }

  private endLiteral() {
    const lit = this.literal ?? '';
    if (!LITERAL.test(lit)) throw new BackupJsonError('Bad value');
    const target = this.literalFor;
    this.literal = null;
    this.literalFor = null;
    if (target) this.shape[target] = JSON.parse(lit) as unknown;
    this.afterValue();
  }

  /** بداية قيمة: هل هي متوقعة هنا، وما معناها في ملف النسخة. */
  private beginValue(kind: Kind) {
    const top = this.stack[this.stack.length - 1];
    if (!top) {
      if (this.started) throw new BackupJsonError('Content after the end');
      this.started = true;
    } else if (top.arr ? top.state !== S.ArrValueOrEnd && top.state !== S.ArrValue : top.state !== S.ObjValue) {
      throw new BackupJsonError('Unexpected value');
    }

    let role: Role = null;
    let table: string | undefined;
    if (!top) {
      if (kind === 'object') role = 'root';
    } else if (top.role === 'root') {
      const key = top.key;
      if (key === 'version' || key === 'exportedAt' || key === 'kind') {
        if (kind === 'string') {
          this.capture = '';
          this.captureFor = key;
        } else if (kind === 'literal') {
          this.literalFor = key;
        } else {
          this.shape[key] = {};
        }
      } else if (key === 'counts') {
        // أعداد ليست كائنًا لا تُعلن شيئًا (كما في inspectBackup)
        this.shape.counts = undefined;
        if (kind === 'object') {
          role = 'counts';
          this.counts = { parts: [], size: 0, depth: this.stack.length + 1 };
        }
      } else if (key === 'tables') {
        if (kind === 'object') role = 'tables';
        this.shape.tables = kind === 'object' || kind === 'array' ? new Map() : null;
      }
    } else if (top.role === 'tables' && top.key !== null && this.shape.tables) {
      if (this.shape.tables.size >= MAX_TABLES && !this.shape.tables.has(top.key)) throw new BackupJsonError('Too many tables');
      if (kind === 'array') {
        role = 'table';
        table = top.key;
        this.shape.tables.set(table, 0);
      } else {
        this.shape.tables.set(top.key, null);
      }
    } else if (top.role === 'table' && !top.bad && top.table !== undefined && this.shape.tables) {
      if (kind === 'object' || kind === 'array') {
        this.shape.tables.set(top.table, (this.shape.tables.get(top.table) ?? 0) + 1);
      } else {
        top.bad = true;
        this.shape.tables.set(top.table, null);
      }
    }

    if (top) top.state = top.arr ? S.ArrCommaOrEnd : S.ObjCommaOrEnd;
    if (kind === 'object' || kind === 'array') {
      if (this.stack.length >= MAX_DEPTH) throw new BackupJsonError('Nested too deeply');
      this.stack.push({ arr: kind === 'array', state: kind === 'array' ? S.ArrValueOrEnd : S.ObjKeyOrEnd, role, key: null, table });
    }
  }

  /** قيمة اكتملت: الحاوية التي تضمها تنتظر الآن فاصلة أو نهاية (حالتها ضُبطت عند البداية). */
  private afterValue() {
    if (!this.stack.length) this.rootDone = true;
  }
}

/** مجرى يُكتب إليه نص الملف (بايتات UTF-8) ويحلّله. */
class ScannerSink extends Writable {
  readonly scanner = new BackupShapeScanner();

  constructor(private readonly maxBytes: number) {
    super();
  }
  private readonly decoder = new StringDecoder('utf8');
  shape: BackupShape | null = null;

  private bytes = 0;

  _write(chunk: Buffer, _enc: BufferEncoding, done: (e?: Error | null) => void) {
    try {
      this.bytes += chunk.length;
      if (this.bytes > this.maxBytes) throw new BackupJsonError('The file is too large to check');
      this.scanner.feed(this.decoder.write(chunk));
      done();
    } catch (e) {
      done(e as Error);
    }
  }

  _final(done: (e?: Error | null) => void) {
    try {
      this.scanner.feed(this.decoder.end());
      this.shape = this.scanner.end();
      done();
    } catch (e) {
      done(e as Error);
    }
  }
}

const NOT_A_BACKUP = 'The file is neither a patron backup (JSON) nor an encrypted one (.patronbak)';

/**
 * يفتح ملف نسخة على القرص (JSON أو `.patronbak`) ويفحصه كما تفعل الاستعادة، كمجرى، دون كتابة
 * أي شيء. الأخطاء بالرموز نفسها التي يعرفها readBackupFile.
 */
export async function scanBackupFile(
  path: string,
  secrets: DecryptSecrets = {},
  opts: { maxBytes?: number } = {},
): Promise<{ encrypted: boolean; check: BackupCheck }> {
  const { encrypted, stages, damaged } = await openBackupFile(path, secrets);
  const sink = new ScannerSink(opts.maxBytes ?? MAX_SCAN_BYTES);
  try {
    await pipeline([...stages, sink]);
  } catch (e) {
    // ملف مشفّر لم يُفكّ أو لم يُفكّ ضغطه أو لم يطابق وسمه: عبارة خاطئة أو ملف تالف
    if (damaged) throw damaged;
    if (e instanceof BackupJsonError) throw new BackupCryptoError('NOT_A_BACKUP', NOT_A_BACKUP);
    throw e;
  }
  if (!sink.shape) throw new BackupCryptoError('NOT_A_BACKUP', NOT_A_BACKUP);
  return { encrypted, check: inspectShape(sink.shape) };
}

/** حجم الملف وبصمته SHA-256، كمجرى. */
export async function hashFile(path: string): Promise<{ sizeBytes: number; sha256: string }> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  await pipeline(
    createReadStream(path),
    new Writable({
      write(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        sizeBytes += chunk.length;
        done();
      },
    }),
  );
  return { sizeBytes, sha256: hash.digest('hex') };
}
