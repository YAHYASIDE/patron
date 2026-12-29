/**
 * بعد كل نشر تتغير أسماء ملفات المتجر، فالصفحة المفتوحة من قبل تفشل في تحميل جزء لم يعد موجودًا
 * (سجل الأخطاء، 25 ديسمبر 2026). علاجه إعادة تحميل الصفحة مرة واحدة.
 */
const STALE = /Loading (CSS )?chunk [^ ]+ failed|Failed to load chunk|Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;

/** لا إعادة ثانية خلال هذه المدة: فشل متكرر ليس ملفًا قديمًا، فتظهر صفحة الخطأ. */
export const RELOAD_GAP_MS = 60_000;

export function isStaleChunk(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === 'ChunkLoadError' || (typeof message === 'string' && STALE.test(message));
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** هل نعيد التحميل الآن؟ يسجّل المحاولة. بلا تخزين (تصفّح خاص) لا نعيد، خوفًا من حلقة. */
export function shouldReload(error: unknown, store: () => Store, now = Date.now()): boolean {
  if (!isStaleChunk(error)) return false;
  try {
    const s = store();
    const last = Number(s.getItem('patron_chunk_reload') ?? 0);
    if (now - last < RELOAD_GAP_MS) return false;
    s.setItem('patron_chunk_reload', String(now));
    return true;
  } catch {
    return false;
  }
}
