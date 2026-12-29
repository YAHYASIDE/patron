/**
 * قواعد تنبيهات اللوحة (منطق صافٍ قدر الإمكان، يُختبر وحده): ما الجديد بين استطلاعين،
 * أي صوت يناسبه، متى يتكرر العاجل، عنوان التبويب، وتوقيت الاستطلاع.
 */
import type { StaffNotice, StaffPriority } from './staff-notifications';
import type { SoundName } from './sounds';

/** ما يظهر في الإشعار المنبثق أعلى الشاشة. */
export type AlertEvent = {
  title: string;
  body: string;
  href: string;
  urgent?: boolean;
  /** عدد الإشعارات الأخرى التي وصلت معه */
  more?: number;
};

/** مهم أو عاجل: صوت أوضح، يتكرر حتى يفتحه المالك. */
export const isLoud = (p: StaffPriority | string) => p === 'URGENT' || p === 'HIGH';

const RANK: Record<string, number> = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 };

/**
 * ما وصل منذ الاستطلاع السابق: إشعار غير مقروء لم نره من قبل، أو عاد تذكيرًا
 * (زاد remindCount). الأهم أولًا ثم الأحدث. أول استطلاع (prev = null) أساس لا خبر.
 */
export function arrivals(prev: Map<string, number> | null, next: StaffNotice[]): StaffNotice[] {
  if (!prev) return [];
  return next
    .filter((n) => {
      if (n.readAt) return false;
      const seen = prev.get(n.id);
      return seen === undefined || n.remindCount > seen;
    })
    .sort((a, b) => (RANK[a.priority] ?? 2) - (RANK[b.priority] ?? 2) || b.createdAt.localeCompare(a.createdAt));
}

/** الصوت المناسب لمجموعة وصلت معًا: عاجل إن كان فيها مهم أو عاجل، وإلا رنّة عادية. */
export function soundFor(list: StaffNotice[]): SoundName | null {
  if (list.length === 0) return null;
  return list.some((n) => isLoud(n.priority)) ? 'urgent' : 'notify';
}

/** «(3) لوحة تحكم patron»: يحذف أي عدد قديم ثم يضيف الجديد (99+ للكثير). */
export function titleWithCount(title: string, unread: number): string {
  const base = title.replace(/^\(\d+\+?\)\s*/, '');
  if (unread <= 0) return base;
  return `(${unread > 99 ? '99+' : unread}) ${base}`;
}

/** كل 25 ثانية والتبويب ظاهر، وكل 90 ثانية وهو مخفي. */
export const pollDelay = (visible: boolean) => (visible ? 25_000 : 90_000);

export const REPEAT_MS = 60_000;
export const REPEAT_MAX = 5;

/**
 * تكرار صوت العاجل: كل دقيقة، 5 مرات على الأكثر لكل إشعار، ما دام غير مقروء ولم
 * يُقرّ المالك به. يعيد المعرّفات التي يُكرَّر لها الآن ويحدّث العدّاد، ويحذف ما قُرئ أو حُلّ.
 */
export function dueRepeats(repeats: Map<string, number>, stillUnread: Set<string>): string[] {
  const due: string[] = [];
  for (const [id, count] of repeats) {
    if (!stillUnread.has(id) || count >= REPEAT_MAX) {
      repeats.delete(id);
      continue;
    }
    repeats.set(id, count + 1);
    due.push(id);
  }
  return due;
}

// رابط واحد لا يرنّ مرتين خلال 3 دقائق (طلب جديد من النبض ثم «طلب مدفوع» من مركز الإشعارات)
const rang = new Map<string, number>();
const SAME_SUBJECT_MS = 3 * 60_000;
export function firstRing(key: string, now = Date.now()): boolean {
  for (const [k, at] of rang) if (now - at > SAME_SUBJECT_MS) rang.delete(k);
  if (rang.has(key)) return false;
  rang.set(key, now);
  return true;
}

// مركز الإشعارات يعمل (آخر استطلاع نجح): حينها هو من يعلن التحويلات لا النبض
let inboxLive = false;
export const setInboxLive = (on: boolean) => {
  inboxLive = on;
};
export const isInboxLive = () => inboxLive;

/** المالك رأى التنبيه (فتح القائمة أو الإشعار أو أغلق المنبثق): يتوقف تكرار العاجل. */
export const ALERTS_ACK = 'patron-alerts-ack';
export function ackAlerts() {
  try {
    window.dispatchEvent(new Event(ALERTS_ACK));
  } catch {
    /* ليس في متصفح */
  }
}

/**
 * أيقونة التبويب: مربع «P» بلون المتجر، ونقطة حمراء حين يوجد غير مقروء.
 * تُرسم على canvas فلا ملف صورة، ولا ترمي خطأ.
 */
export function setFaviconBadge(dot: boolean) {
  try {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    if (!g) return;
    g.fillStyle = '#0f766e';
    g.beginPath();
    if (typeof g.roundRect === 'function') g.roundRect(4, 4, 56, 56, 14);
    else g.rect(4, 4, 56, 56);
    g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 38px system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('P', 32, 35);
    if (dot) {
      g.fillStyle = '#e11d48';
      g.strokeStyle = '#fff';
      g.lineWidth = 4;
      g.beginPath();
      g.arc(48, 16, 13, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }
    let link = document.querySelector<HTMLLinkElement>('link#patron-favicon');
    if (!link) {
      link = document.createElement('link');
      link.id = 'patron-favicon';
      link.rel = 'icon';
      link.type = 'image/png';
      document.head.appendChild(link);
    }
    link.href = c.toDataURL('image/png');
    link.dataset.badge = dot ? '1' : '0';
  } catch {
    /* متصفح قديم: يبقى العنوان وحده */
  }
}
