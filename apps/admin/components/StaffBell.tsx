'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ApiError, isNotReady } from '@/lib/api';
import { SpeakerIcon, systemNotify, useSoundsOn } from '@/components/Pulse';
import {
  ALERTS_ACK,
  REPEAT_MS,
  ackAlerts,
  arrivals,
  dueRepeats,
  firstRing,
  isLoud,
  pollDelay,
  setFaviconBadge,
  setInboxLive,
  soundFor,
  titleWithCount,
  type AlertEvent,
} from '@/lib/alerts';
import { SOUND_PREF_EVENT, buzz, play, setSoundsOn, setTapsOn, tapsOn } from '@/lib/sounds';
import {
  INBOX_CHANGED,
  ago,
  getInbox,
  inboxChanged,
  markAllRead,
  markRead,
  priorityOf,
  safeLink,
  typeLabel,
  type Inbox,
  type StaffNotice,
} from '@/lib/staff-notifications';

const SHOWN = 8;

/** حالة «نقرات اللمس»، متزامنة مع بقية الأزرار. */
function useTapsOn(): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const sync = () => setOn(tapsOn());
    sync();
    window.addEventListener(SOUND_PREF_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(SOUND_PREF_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  return on;
}

/** مفتاح صغير بنص «تشغيل / إيقاف». */
function Switch({ on, label, onChange }: { on: boolean; label: string; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`${label}: ${on ? 'تشغيل' : 'إيقاف'}`}
      data-silent
      onClick={() => onChange(!on)}
      className={
        'min-h-8 min-w-16 rounded-full px-3 text-xs font-bold transition ' +
        (on ? 'bg-teal text-white' : 'surface-2 text-muted')
      }
    >
      {on ? 'تشغيل' : 'إيقاف'}
    </button>
  );
}

type Perm = NotificationPermission | 'unsupported';

/**
 * جرس الشريط العلوي: عدد غير المقروء، آخر الإشعارات المفتوحة، ومفاتيح الصوت.
 *
 * يستطلع مركز الإشعارات كل 25 ثانية والتبويب ظاهر (90 ثانية وهو مخفي). كل إشعار جديد:
 * رنّة عادية للعادي والمنخفض، وتنبيه عاجل للمهم والعاجل يتكرر كل دقيقة (5 مرات على الأكثر)
 * حتى يفتحه المالك، مع إشعار منبثق أعلى الشاشة، والعدد في عنوان التبويب ونقطة على أيقونته،
 * وإشعار المتصفح إن سمح به المالك من زر «تفعيل إشعارات المتصفح» هنا.
 */
export default function StaffBell({ onAlert }: { onAlert?: (ev: AlertEvent) => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const [perm, setPerm] = useState<Perm>('unsupported');
  const soundOn = useSoundsOn();
  const tapOn = useTapsOn();
  const seen = useRef<Map<string, number> | null>(null);
  // العاجل الذي ما زال يتكرر صوته: المعرّف ← عدد مرات التكرار
  const repeats = useRef(new Map<string, number>());
  const unreadIds = useRef(new Set<string>());
  const box = useRef<HTMLDivElement>(null);
  const alert = useRef(onAlert);
  alert.current = onAlert;

  const announce = useCallback(
    (list: StaffNotice[]) => {
      const top = list[0];
      const sound = soundFor(list);
      // كل موضوع يرنّ مرة: «طلب جديد» من النبض ثم «طلب مدفوع» للطلب نفسه لا يكرر الرنّة العادية
      const fresh = list.map((n) => firstRing(safeLink(n.link) ?? n.id)).some(Boolean);
      if (sound === 'urgent') {
        play('urgent');
        buzz([180, 90, 180]);
      } else if (sound === 'notify' && fresh) {
        play('notify');
        buzz(60);
      }
      for (const n of list) if (isLoud(n.priority) && !repeats.current.has(n.id)) repeats.current.set(n.id, 0);
      const ev: AlertEvent = {
        title: top.title,
        body: top.body,
        href: safeLink(top.link) ?? '/notifications',
        urgent: isLoud(top.priority),
        more: list.length - 1,
      };
      alert.current?.(ev);
      systemNotify(ev, (h) => router.push(h), `patron-staff-${top.id}`);
    },
    [router],
  );

  const load = useCallback(async () => {
    try {
      const next = await getInbox('open', 30);
      // أول جواب أساس لا خبر
      const list = arrivals(seen.current, next.data);
      seen.current = new Map(next.data.map((n) => [n.id, n.remindCount]));
      unreadIds.current = new Set(next.data.filter((n) => !n.readAt).map((n) => n.id));
      setInbox(next);
      setInboxLive(true);
      if (list.length > 0) announce(list);
    } catch (e) {
      // no permission, or a server without the notification center: no bell
      if ((e instanceof ApiError && e.status === 403) || isNotReady(e)) {
        setHidden(true);
        setInboxLive(false);
      }
    }
  }, [announce]);

  // الاستطلاع: أسرع والتبويب ظاهر، وفوري عند العودة إليه
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    const loop = async () => {
      clearTimeout(timer);
      await load();
      if (alive) timer = setTimeout(loop, pollDelay(document.visibilityState === 'visible'));
    };
    const onVisible = () => document.visibilityState === 'visible' && void loop();
    const onChange = () => void load();
    void loop();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(INBOX_CHANGED, onChange);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(INBOX_CHANGED, onChange);
      setInboxLive(false);
    };
  }, [load]);

  // تكرار صوت العاجل كل دقيقة ما دام غير مقروء ولم يُقرّ به المالك
  useEffect(() => {
    const t = setInterval(() => {
      if (dueRepeats(repeats.current, unreadIds.current).length > 0) {
        play('urgent');
        buzz([180, 90, 180]);
      }
    }, REPEAT_MS);
    const ack = () => repeats.current.clear();
    window.addEventListener(ALERTS_ACK, ack);
    return () => {
      clearInterval(t);
      window.removeEventListener(ALERTS_ACK, ack);
    };
  }, []);

  // العدد في عنوان التبويب ونقطة على أيقونته (يُعاد بعد كل تنقّل لأن Next قد يعيد العنوان)
  const unreadNow = hidden ? 0 : (inbox?.unread ?? 0);
  useEffect(() => {
    document.title = titleWithCount(document.title, unreadNow);
    setFaviconBadge(unreadNow > 0);
  }, [unreadNow, pathname]);
  useEffect(
    () => () => {
      document.title = titleWithCount(document.title, 0);
      setFaviconBadge(false);
    },
    [],
  );

  useEffect(() => {
    setPerm('Notification' in window ? Notification.permission : 'unsupported');
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (hidden) return null;

  function toggleOpen() {
    if (!open) ackAlerts(); // رأى المالك القائمة: يتوقف تكرار العاجل
    setOpen((o) => !o);
  }

  // يُطلب الإذن من هذا الزر فقط، بلمسة المالك، لا عند فتح الصفحة
  async function askBrowser() {
    try {
      const p = await Notification.requestPermission();
      setPerm(p);
      if (p === 'granted') play('success');
    } catch {
      setPerm('denied');
    }
  }

  const unread = inbox?.unread ?? 0;
  const urgent = inbox?.data.some((n) => !n.readAt && n.priority === 'URGENT') ?? false;
  const latest = inbox?.data.slice(0, SHOWN) ?? [];

  async function openNotice(n: StaffNotice) {
    setOpen(false);
    ackAlerts();
    if (!n.readAt) {
      try {
        await markRead(n.id);
      } catch {
        /* reading it is enough; the next poll catches up */
      }
      inboxChanged();
    }
    router.push(safeLink(n.link) ?? '/notifications');
  }

  async function readAll() {
    try {
      await markAllRead();
    } finally {
      inboxChanged();
    }
  }

  const label = unread > 0 ? `الإشعارات: ${unread} غير مقروء` : 'الإشعارات';
  return (
    <div ref={box} className="relative flex-none">
      <button
        onClick={toggleOpen}
        aria-label={label}
        title={label}
        aria-expanded={open}
        className={
          'relative grid h-9 w-9 place-items-center rounded-full transition ' +
          (open ? 'bg-teal text-white' : 'surface-2 text-muted hover:text-[rgb(var(--text))]')
        }
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M5 4h14l2 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6l2-9Z" />
          <path d="M3 13h5l1.5 2.5h5L16 13h5" />
        </svg>
        {unread > 0 && (
          <span
            className={
              'absolute -end-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full px-1 text-[11px] font-bold text-white tnum ' +
              (urgent ? 'bg-bad' : 'bg-warn')
            }
          >
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="آخر الإشعارات"
          className="surface fixed inset-x-3 top-[4.25rem] z-50 flex max-h-[75dvh] flex-col overflow-hidden rounded-2xl shadow-float sm:absolute sm:inset-x-auto sm:end-0 sm:top-11 sm:w-96"
        >
          <div className="flex items-center gap-2 border-b border-[rgb(var(--line))] px-4 py-3">
            <div className="font-extrabold">الإشعارات</div>
            {inbox && (
              <span className="text-xs text-muted tnum">
                {inbox.open} مفتوح · {unread} غير مقروء
              </span>
            )}
            {unread > 0 && (
              <button onClick={readAll} className="ms-auto text-xs font-bold text-teal hover:underline">
                تعليم الكل كمقروء
              </button>
            )}
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            {!inbox && <p className="px-4 py-6 text-center text-sm text-muted">جارٍ التحميل…</p>}
            {inbox && latest.length === 0 && (
              <p className="px-4 py-8 text-center text-sm text-muted">لا شيء ينتظرك الآن.</p>
            )}
            {latest.map((n) => {
              const p = priorityOf(n.priority);
              return (
                <button
                  key={n.id}
                  onClick={() => void openNotice(n)}
                  className={
                    'flex w-full items-start gap-3 border-b border-[rgb(var(--line))] px-4 py-3 text-start transition last:border-0 hover:bg-[rgb(var(--surface-2))] ' +
                    (n.readAt ? 'opacity-75' : '')
                  }
                >
                  <span
                    className={`mt-1.5 h-2.5 w-2.5 flex-none rounded-full ${p.dot}`}
                    aria-label={p.label}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className={`truncate text-sm ${n.readAt ? 'font-semibold' : 'font-extrabold'}`}>
                        {n.title}
                      </span>
                      {n.remindCount > 0 && (
                        <span className="flex-none rounded-full bg-warn/12 px-1.5 text-[10px] font-bold text-warn tnum">
                          تذكير {n.remindCount}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 line-clamp-2 block text-xs text-muted">{n.body}</span>
                    <span className="mt-1 block text-[11px] text-muted">
                      {typeLabel(n.type)} · {ago(n.createdAt)}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-col gap-2 border-t border-[rgb(var(--line))] px-4 py-3 text-sm">
            <div className="flex items-center gap-2">
              <span className="text-teal">
                <SpeakerIcon muted={!soundOn} size={16} />
              </span>
              <span className="font-bold">صوت التنبيهات</span>
              {soundOn && (
                <button
                  type="button"
                  onClick={() => play('urgent')}
                  className="text-xs font-bold text-teal hover:underline"
                  data-silent
                >
                  جرّب
                </button>
              )}
              <span className="ms-auto">
                <Switch
                  on={soundOn}
                  label="صوت التنبيهات"
                  onChange={(next) => {
                    setSoundsOn(next);
                    if (next) play('notify');
                  }}
                />
              </span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-bold">نقرات اللمس</span>
              <span className="text-xs text-muted">صوت خفيف عند لمس الأزرار</span>
              <span className="ms-auto">
                <Switch
                  on={tapOn && soundOn}
                  label="نقرات اللمس"
                  onChange={(next) => {
                    setTapsOn(next);
                    if (next && !soundOn) setSoundsOn(true); // النقرات تحتاج الأصوات مفعّلة
                  }}
                />
              </span>
            </div>
            {perm === 'default' && (
              <button
                type="button"
                onClick={() => void askBrowser()}
                className="min-h-10 rounded-xl bg-teal px-3 text-sm font-bold text-white"
              >
                تفعيل إشعارات المتصفح
              </button>
            )}
            {perm === 'granted' && (
              <p className="text-xs text-muted">إشعارات المتصفح مفعّلة: تصلك حتى والتبويب في الخلفية.</p>
            )}
            {perm === 'denied' && (
              <p className="text-xs text-muted">
                إشعارات المتصفح محظورة. فعّلها من إعدادات الموقع في المتصفح (رمز القفل بجانب العنوان).
              </p>
            )}
          </div>

          <Link
            href="/notifications"
            onClick={() => setOpen(false)}
            className="border-t border-[rgb(var(--line))] px-4 py-3 text-center text-sm font-bold text-teal hover:bg-[rgb(var(--surface-2))]"
          >
            مركز الإشعارات
          </Link>
        </div>
      )}
    </div>
  );
}
