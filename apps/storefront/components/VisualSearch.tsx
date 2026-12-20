'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLang } from '@/lib/i18n';
import { drawPhoto, readPhoto } from '@/lib/visual-search';

const labels = {
  ar: {
    title: 'البحث بصورة', close: 'إغلاق', choose: 'اختيار صورة', take: 'التقاط صورة',
    advice: 'صوّر اسم اللعبة أو شركة الاتصالات بوضوح. تجنّب تصوير الأرقام والرموز السرّية.',
    privacy: 'تُقرأ الصورة على جهازك فقط. يُرسل اسم البحث بعد موافقتك.',
    busy: 'جارٍ قراءة الاسم… قد يستغرق أول استخدام قليلًا.',
    invalid: 'اختر صورة JPG أو PNG أو WebP حتى 8 ميغابايت و24 ميغابكسل.',
    retry: 'لم أتمكّن من قراءة الاسم. جرّب صورة أقرب أو اكتبه هنا.',
    confirm: 'راجع الاسم قبل البحث', name: 'اسم اللعبة أو الشبكة', submit: 'بحث', preview: 'معاينة الصورة',
  },
  fr: {
    title: 'Recherche par image', close: 'Fermer', choose: 'Choisir une image', take: 'Prendre une photo',
    advice: 'Cadrez le nom du jeu ou de l’opérateur. Évitez les numéros et codes privés.',
    privacy: 'La photo reste sur votre appareil. Seul le nom confirmé sert à la recherche.',
    busy: 'Lecture du nom… La première fois peut prendre un instant.',
    invalid: 'Choisissez une image JPG, PNG ou WebP de 8 Mo et 24 mégapixels maximum.',
    retry: 'Nom illisible. Rapprochez-vous ou saisissez le nom.',
    confirm: 'Vérifiez le nom avant de rechercher', name: 'Jeu ou opérateur', submit: 'Rechercher', preview: 'Aperçu de la photo',
  },
  en: {
    title: 'Search by photo', close: 'Close', choose: 'Choose a photo', take: 'Take a photo',
    advice: 'Frame the name of the game or carrier. Keep numbers and private codes out of view.',
    privacy: 'The photo stays on your device. Only the name you confirm is sent for search.',
    busy: 'Reading the name… The first scan may take a moment.',
    invalid: 'Choose a JPG, PNG or WebP up to 8 MB and 24 megapixels.',
    retry: 'Could not read the name. Try a closer photo or enter it below.',
    confirm: 'Check the name before searching', name: 'Game or carrier name', submit: 'Search', preview: 'Photo preview',
  },
};

export function VisualSearch({ onSearch }: { onSearch: (term: string) => void }) {
  const lang = useLang();
  const t = labels[lang];
  const id = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const photo = useRef<HTMLCanvasElement>(null);
  const reading = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState(false);
  const [status, setStatus] = useState<'busy' | 'invalid' | 'retry' | 'confirm' | null>(null);
  const [name, setName] = useState('');

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.pathname === '/products' && url.searchParams.get('photo') === '1') {
      setOpen(true);
      url.searchParams.delete('photo');
      url.searchParams.delete('guide');
      window.history.replaceState(window.history.state, '', url);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const dialog = modal.current;
    dialog?.showModal();
    return () => {
      reading.current?.abort();
      dialog?.close();
    };
  }, [open]);

  function close() {
    reading.current?.abort();
    setOpen(false);
    setPreview(false);
    setName('');
    setStatus(null);
  }

  async function select(file?: File) {
    const canvas = photo.current;
    if (!file || !canvas) return;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    const { signal } = controller;
    setStatus('busy');
    setPreview(false);
    setName('');
    const timer = window.setTimeout(() => {
      controller.abort();
      setStatus('retry');
    }, 60000);
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    let ready = false;
    try {
      await drawPhoto(file, canvas, signal);
      if (signal.aborted) return;
      ready = true;
      setPreview(true);
      const result = await readPhoto(canvas, signal);
      if (!signal.aborted) {
        setName(result);
        setStatus(result ? 'confirm' : 'retry');
      }
    } catch {
      if (!signal.aborted) setStatus(ready ? 'retry' : 'invalid');
    } finally {
      window.clearTimeout(timer);
    }
  }

  function submit() {
    const term = name.trim();
    if (!term || status === 'busy') return;
    close();
    onSearch(term);
  }

  return (
    <>
      <button type="button" aria-label={t.title} title={t.title} aria-haspopup="dialog"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-teal transition hover:bg-teal/10 focus-visible:ring-2 focus-visible:ring-teal"
        onClick={() => setOpen(true)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
          <path d="M8 6 10 3.75h4L16 6h3.25A2.75 2.75 0 0 1 22 8.75v9a2.75 2.75 0 0 1-2.75 2.75H4.75A2.75 2.75 0 0 1 2 17.75v-9A2.75 2.75 0 0 1 4.75 6Z" />
          <circle cx="12" cy="13" r="4" />
        </svg>
      </button>
      {open && createPortal(
        <dialog ref={modal} aria-labelledby={id} onCancel={close} dir={lang === 'ar' ? 'rtl' : 'ltr'}
          className="surface m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-3xl border-0 p-5 text-start text-inherit shadow-xl backdrop:bg-black/60"
          onClick={event => event.stopPropagation()}>
          <div className="flex items-center justify-between gap-3">
            <h2 id={id} className="text-xl font-extrabold">{t.title}</h2>
            <button type="button" aria-label={t.close} onClick={close}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-[rgb(var(--surface-2))] text-2xl">×</button>
          </div>
          <p className="mt-2 text-sm leading-relaxed">{t.advice}</p>
          <canvas ref={photo} role="img" aria-label={t.preview} hidden={!preview}
            className="mx-auto mt-3 max-h-44 max-w-full rounded-xl object-contain" />
          <div className="mt-4 grid grid-cols-2 gap-2">
            {([false, true] as const).map(camera => (
              <label key={String(camera)}
                className="flex min-h-12 cursor-pointer items-center justify-center rounded-xl border border-teal/40 bg-teal/5 px-2 py-2 text-center text-sm font-bold text-teal focus-within:ring-2 focus-within:ring-teal">
                {camera ? t.take : t.choose}
                <input type="file" accept="image/jpeg,image/png,image/webp" capture={camera ? 'environment' : undefined}
                  className="sr-only" disabled={status === 'busy'}
                  onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void select(file); }} />
              </label>
            ))}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted">{t.privacy}</p>
          <p role="status" aria-live="polite" className="mt-4 text-sm font-semibold">{status && t[status]}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input type="search" value={name} onChange={e => setName(e.target.value)} autoComplete="off" dir="auto"
              maxLength={64} aria-label={t.name} placeholder={t.name} disabled={status === 'busy'}
              onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); submit(); } }}
              className="min-h-12 min-w-0 flex-1 rounded-xl border border-[rgb(var(--line))] bg-transparent px-3 text-base outline-none focus:ring-2 focus:ring-teal" />
            <button type="button" disabled={status === 'busy' || !name.trim()} onClick={submit}
              className="min-h-12 rounded-xl bg-teal px-4 text-sm font-bold text-white disabled:opacity-45">{t.submit}</button>
          </div>
        </dialog>, document.body)}
    </>
  );
}
