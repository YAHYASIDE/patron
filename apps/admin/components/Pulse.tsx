'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { api, isNotReady } from '@/lib/api';
import { ackAlerts, type AlertEvent } from '@/lib/alerts';
import { SOUND_PREF_EVENT, play, setSoundsOn, soundsOn } from '@/lib/sounds';

/** What the dashboard polls every 20 s (GET /admin/insights/pulse). */
export type Pulse = {
  latestOrderId: string | null;
  latestOrderNumber: string | null;
  latestOrderAt: string | null;
  pendingTransfers: number;
  pendingVerifications: number;
  openTickets: number;
  /** طلبات شحن المحفظة قيد المراجعة (الخوادم الأقدم لا ترسله) */
  pendingTopups?: number;
};
/** حدث من النبض: طلب جديد أو تحويل جديد (kind يميّزهما كي لا يُعلَن التحويل مرتين). */
export type PulseEvent = AlertEvent & { kind?: 'order' | 'transfer' };

const POLL_MS = 20_000;

/** What changed between two polls that the owner should hear about. */
function diff(prev: Pulse, next: Pulse): PulseEvent | null {
  if (next.latestOrderId && next.latestOrderId !== prev.latestOrderId) {
    return {
      kind: 'order',
      title: 'طلب جديد',
      body: next.latestOrderNumber ? `وصل الطلب ${next.latestOrderNumber}` : 'وصل طلب جديد إلى المتجر',
      href: `/orders/${next.latestOrderId}`,
    };
  }
  if (next.pendingTransfers > prev.pendingTransfers) {
    return {
      kind: 'transfer',
      title: 'تحويل بانتظار تأكيدك',
      body: 'أرسل زبون إيصال تحويل، تحقّق منه ثم أكّد الدفع.',
      href: '/orders',
    };
  }
  if ((next.pendingTopups ?? 0) > (prev.pendingTopups ?? 0)) {
    return {
      title: 'طلب شحن محفظة بانتظارك',
      body: 'أرسل زبون إيصال شحن محفظته، تحقّق من وصول المبلغ ثم وافق أو ارفض.',
      href: '/wallet-topups',
    };
  }
  return null;
}

/**
 * Polls the pulse while the dashboard is open. On a new order (or a new
 * transfer to check) it calls onEvent once. Older servers without the pulse
 * route still get the codes badge from the verifications list.
 */
export function usePulse(enabled: boolean, onEvent: (e: PulseEvent) => void): Pulse | null {
  const [pulse, setPulse] = useState<Pulse | null>(null);
  const prev = useRef<Pulse | null>(null);
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let fallback = false;

    const poll = async () => {
      try {
        if (fallback) {
          const codes = await api.get<unknown[]>('/admin/verifications/pending');
          if (alive)
            setPulse({
              latestOrderId: null,
              latestOrderNumber: null,
              latestOrderAt: null,
              pendingTransfers: 0,
              pendingVerifications: codes.length,
              openTickets: 0,
            });
          return;
        }
        const next = await api.get<Pulse>('/admin/insights/pulse');
        if (!alive) return;
        // the first answer is the baseline, not news
        const ev = prev.current ? diff(prev.current, next) : null;
        prev.current = next;
        setPulse(next);
        if (ev) handler.current(ev);
      } catch (e) {
        if (isNotReady(e) && !fallback) {
          fallback = true;
          void poll();
        }
      }
    };
    void poll();
    const t = setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [enabled]);

  return pulse;
}

/** Browser notification, when the owner allowed it and is looking at another tab or app. */
export function systemNotify(ev: AlertEvent, open: (href: string) => void, tag = 'patron-pulse') {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return; // the toast is enough
    const n = new Notification(ev.title, {
      body: ev.body,
      tag,
      lang: 'ar',
      dir: 'rtl',
      requireInteraction: !!ev.urgent, // العاجل يبقى ظاهرًا حتى يفتحه المالك
    });
    n.onclick = () => {
      window.focus();
      open(ev.href);
      n.close();
    };
  } catch {
    /* some phones only allow notifications from a service worker */
  }
}

/** حالة مفتاح «الأصوات» العام، متزامنة بين كل الأزرار وبين التبويبات. */
export function useSoundsOn(): boolean {
  const [on, setOn] = useState(true);
  useEffect(() => {
    const sync = () => setOn(soundsOn());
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

/** مكبّر صوت: مفعّل بموجتين، ومكتوم بعلامة ×. */
export function SpeakerIcon({ muted, size = 18 }: { muted?: boolean; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 9.5h3.2L12 5.5v13l-4.8-4H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1z" />
      {muted ? (
        <path d="m16 9.5 5 5M21 9.5l-5 5" />
      ) : (
        <>
          <path d="M15.5 9a4.2 4.2 0 0 1 0 6" />
          <path d="M18.2 6.5a7.8 7.8 0 0 1 0 11" />
        </>
      )}
    </svg>
  );
}

/**
 * زر الشريط العلوي: «الأصوات: تشغيل / إيقاف» لكل أصوات اللوحة (التنبيهات ونقرات اللمس).
 * إذن إشعارات المتصفح يُطلب من زر في قائمة الإشعارات فقط، لا من هنا.
 */
export function SoundButton() {
  const on = useSoundsOn();
  function click() {
    const next = !on;
    setSoundsOn(next);
    if (next) play('success'); // يسمع المالك أن الصوت عاد
  }
  const label = on ? 'الأصوات: تشغيل' : 'الأصوات: إيقاف';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      onClick={click}
      title={label}
      aria-label={label}
      data-silent
      className={
        'grid h-9 w-9 flex-none place-items-center rounded-full transition ' +
        (on ? 'bg-teal/12 text-teal' : 'surface-2 text-muted')
      }
    >
      <SpeakerIcon muted={!on} />
    </button>
  );
}

/**
 * إشعار منبثق أعلى الشاشة: العنوان ورابط لما يخصه. العادي يختفي بعد 8 ثوانٍ،
 * والعاجل يبقى حتى يفتحه المالك أو يغلقه (وكلاهما يوقف تكرار صوته).
 */
export function Toast({ ev, onClose }: { ev: AlertEvent; onClose: () => void }) {
  useEffect(() => {
    if (ev.urgent) return;
    const t = setTimeout(onClose, 8000);
    return () => clearTimeout(t);
  }, [ev, onClose]);

  const close = () => {
    ackAlerts();
    onClose();
  };
  return (
    <div
      role={ev.urgent ? 'alert' : 'status'}
      className={
        'surface fixed inset-x-3 top-[4.5rem] z-50 flex items-center gap-3 rounded-2xl p-3.5 shadow-float sm:inset-x-auto sm:end-4 sm:w-[26rem] ' +
        (ev.urgent ? 'border-2 border-bad' : 'border-2 border-teal/40')
      }
    >
      <span
        className={
          'grid h-10 w-10 flex-none place-items-center rounded-xl ' +
          (ev.urgent ? 'animate-pulse bg-bad text-white' : 'bg-teal/12 text-teal')
        }
      >
        <svg
          width="20"
          height="20"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden
        >
          <path d="M6 9a6 6 0 1 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9Z" />
          <path d="M10 20a2 2 0 0 0 4 0" />
        </svg>
      </span>
      <Link href={ev.href} onClick={close} className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          {ev.urgent && (
            <span className="flex-none rounded-full bg-bad/12 px-2 text-[11px] font-bold text-bad">عاجل</span>
          )}
          <span className="truncate text-sm font-extrabold">{ev.title}</span>
        </div>
        <div className="line-clamp-2 text-xs text-muted">{ev.body}</div>
        <div className="mt-1 text-[11px] font-bold text-teal">
          افتح{ev.more ? ` · و${ev.more} غيره في الإشعارات` : ''}
        </div>
      </Link>
      <button
        onClick={close}
        aria-label="إغلاق"
        className="grid h-9 w-9 flex-none place-items-center rounded-lg text-muted hover:text-[rgb(var(--text))]"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden
        >
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      </button>
    </div>
  );
}
