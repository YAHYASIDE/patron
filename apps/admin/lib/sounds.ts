/**
 * أصوات لوحة الإدارة: نغمات قصيرة تُولَّد في المتصفح بـ Web Audio (لا ملفات صوت ولا مكتبات).
 *
 * - tap: نقرة خفيفة جدًا عند لمس زر أو رابط.
 * - success: نغمتان صاعدتان (تفعيل الصوت، نجاح عملية).
 * - notify: رنّة لطيفة لإشعار عادي أو منخفض.
 * - urgent: تنبيه واضح من ثلاث نغمات مكرّرة لإشعار مهم أو عاجل.
 *
 * المتصفحات لا تسمح بالصوت قبل أول لمسة، لذا يُنشأ AudioContext عند أول لمسة فقط
 * (installTapSounds). لا شيء هنا يرمي خطأ. مفتاحان محفوظان في هذا المتصفح:
 * «الأصوات» (كلها، ومعها الاهتزاز) و«أصوات اللمس» (النقرات وحدها).
 */

export type SoundName = 'tap' | 'success' | 'notify' | 'urgent';

/** يُطلق مع كل صوت مسموح به: { name } — يفيد الاختبارات وأي مؤشر مرئي. */
export const SOUND_EVENT = 'patron:sound';
/** يُطلق عند تغيير مفتاح الكتم، فتتحدث كل الأزرار في الصفحة. */
export const SOUND_PREF_EVENT = 'patron:sound-pref';

// المفتاح القديم نفسه (patron.sound) كي يبقى اختيار المالك السابق كما هو
const KEY = 'patron.sound';
const TAP_KEY = 'patron.sound.taps';

type Note = { f: number; to?: number; at: number; dur: number; vol: number; wave?: OscillatorType };

// النغمات نفسها (تردد بالهرتز، بداية ومدة بالثواني، شدة من 0 إلى 1)
const RECIPES: Record<SoundName, Note[]> = {
  tap: [{ f: 1500, to: 700, at: 0, dur: 0.022, vol: 0.035, wave: 'triangle' }],
  success: [
    { f: 784, at: 0, dur: 0.12, vol: 0.1 },
    { f: 1175, at: 0.09, dur: 0.2, vol: 0.1 },
  ],
  notify: [
    { f: 1047, at: 0, dur: 0.35, vol: 0.13 },
    { f: 1568, at: 0.13, dur: 0.5, vol: 0.11 },
  ],
  urgent: [0, 0.55].flatMap((start) =>
    [988, 1319, 1760].map((f, i) => ({ f, at: start + i * 0.13, dur: 0.11, vol: 0.2, wave: 'triangle' as const })),
  ),
};

let ctx: AudioContext | null = null;
let lastTap = 0;

/** هل الأصوات مفعّلة؟ مفعّلة افتراضيًا، والكتم محفوظ في هذا المتصفح. */
export function soundsOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

/** نقرات اللمس وحدها (تتبع مفتاح الأصوات العام أيضًا). */
export function tapsOn(): boolean {
  try {
    return localStorage.getItem(TAP_KEY) !== 'off';
  } catch {
    return true;
  }
}

function save(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? 'on' : 'off');
  } catch {
    /* نافذة خاصة: يبقى الاختيار لهذه الجلسة فقط */
  }
  try {
    window.dispatchEvent(new CustomEvent(SOUND_PREF_EVENT));
  } catch {
    /* ليس في متصفح */
  }
}
export const setSoundsOn = (on: boolean) => save(KEY, on);
export const setTapsOn = (on: boolean) => save(TAP_KEY, on);

/** هل لمس المالك الصفحة بعد؟ قبلها لا يستطيع المتصفح إصدار صوت. */
export const soundReady = () => ctx?.state === 'running';

/** يُستدعى داخل لمسة المستخدم فقط: ينشئ سياق الصوت أو يستأنفه. */
export function unlockSounds() {
  try {
    if (!ctx) {
      const Ctx =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      ctx = new Ctx();
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  } catch {
    /* جهاز بلا صوت */
  }
}

/** يشغّل صوتًا إن سمح المفتاح وكان السياق جاهزًا. يعيد true إن بدأ التشغيل. */
export function play(name: SoundName): boolean {
  try {
    if (!soundsOn()) return false;
    if (name === 'tap') {
      if (!tapsOn()) return false;
      const now = Date.now();
      if (now - lastTap < 40) return false; // لمستان متلاصقتان: نقرة واحدة
      lastTap = now;
    }
    window.dispatchEvent(new CustomEvent(SOUND_EVENT, { detail: { name } }));
    const c = ctx;
    if (!c || c.state !== 'running') return false;
    const t0 = c.currentTime + 0.005;
    for (const n of RECIPES[name]) {
      const osc = c.createOscillator();
      const gain = c.createGain();
      const t = t0 + n.at;
      osc.type = n.wave ?? 'sine';
      osc.frequency.setValueAtTime(n.f, t);
      if (n.to) osc.frequency.exponentialRampToValueAtTime(n.to, t + n.dur);
      // صعود سريع ثم خفوت ناعم، فلا طقطقة في البداية أو النهاية
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(n.vol, t + Math.min(0.01, n.dur / 3));
      gain.gain.exponentialRampToValueAtTime(0.0001, t + n.dur);
      osc.connect(gain).connect(c.destination);
      osc.start(t);
      osc.stop(t + n.dur + 0.02);
    }
    return true;
  } catch {
    return false;
  }
}

/** اهتزاز قصير على الهواتف، بالمفتاح نفسه. */
export function buzz(pattern: number | number[] = 40) {
  try {
    if (soundsOn() && typeof navigator.vibrate === 'function') navigator.vibrate(pattern);
  } catch {
    /* بعض المتصفحات تمنعه قبل أول لمسة */
  }
}

// ما يُعدّ زرًا يُسمع عند لمسه، وما لا يُسمع أبدًا (حقول الكتابة)
const TAPPABLE = 'button, a[href], [role="button"], [role="menuitem"], [role="tab"], [role="option"], [data-sound]';
const TEXT_FIELD = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/** هل تستحق هذه اللمسة نقرة؟ (دالة صافية تقريبًا، تفيد الاختبار) */
export function tapTarget(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  if (target.closest('[data-silent]')) return null;
  if (target.closest(TEXT_FIELD)) return null;
  const el = target.closest(TAPPABLE);
  if (!el) return null;
  if ((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true') return null;
  return el;
}

/**
 * مستمع واحد للصفحة كلها: أول لمسة تفتح الصوت، ولمس الأزرار والروابط يصدر نقرة.
 * يعيد دالة الإزالة.
 */
export function installTapSounds(): () => void {
  const onDown = (e: PointerEvent) => {
    unlockSounds();
    if (e.button > 0) return; // الزر الأيمن أو الأوسط
    if (tapTarget(e.target)) play('tap');
  };
  const onKey = () => unlockSounds();
  window.addEventListener('pointerdown', onDown, { capture: true, passive: true });
  window.addEventListener('keydown', onKey, { capture: true, passive: true });
  return () => {
    window.removeEventListener('pointerdown', onDown, { capture: true });
    window.removeEventListener('keydown', onKey, { capture: true });
  };
}
