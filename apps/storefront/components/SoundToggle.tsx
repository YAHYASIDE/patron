'use client';

import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n';
import { SOUND_PREF_EVENT, play, setSoundsOn, soundsOn } from '@/lib/sounds';
import { SpeakerIcon } from './icons';

/** حالة مفتاح الأصوات، متزامنة بين كل الأزرار وبين النوافذ المفتوحة. */
function useSoundsOn(): [boolean, (on: boolean) => void] {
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
  const change = (next: boolean) => {
    setSoundsOn(next);
    setOn(next);
    if (next) play('success'); // يسمع الزبون أن الصوت عاد
  };
  return [on, change];
}

/**
 * مفتاح «الأصوات: تشغيل / إيقاف». row: سطر في قائمة الهاتف، icon: زر صغير في الشريط.
 * الزر نفسه صامت (data-silent) حتى لا تُسمع نقرة لحظة الإيقاف.
 */
export default function SoundToggle({ variant = 'icon', className = '' }: { variant?: 'icon' | 'row'; className?: string }) {
  const t = useT();
  const [on, setOn] = useSoundsOn();
  const state = on ? t('تشغيل') : t('إيقاف');
  const label = t('الأصوات: {state}', { state });

  if (variant === 'row') {
    return (
      <div className={`flex min-h-11 items-center justify-between gap-2 px-2.5 ${className}`}>
        <span className="flex items-center gap-3 text-[15px] font-semibold text-muted">
          <span className="grid h-8 w-8 flex-none place-items-center rounded-lg bg-[rgb(var(--surface-2))]">
            <SpeakerIcon size={18} muted={!on} />
          </span>
          {t('الأصوات')}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={label}
          data-silent
          onClick={() => setOn(!on)}
          className={`min-h-9 rounded-full px-3.5 text-sm font-bold transition ${
            on ? 'bg-teal/12 text-teal' : 'bg-[rgb(var(--surface-2))] text-muted'
          }`}
        >
          {state}
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={label}
      data-silent
      onClick={() => setOn(!on)}
      className={`grid h-10 w-10 place-items-center rounded-xl text-muted transition hover:bg-[rgb(var(--surface-2))] hover:text-[rgb(var(--text))] ${className}`}
    >
      <SpeakerIcon size={19} muted={!on} />
    </button>
  );
}
