'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { useLang } from '@/lib/i18n';
import { containsPrivateData, guideReply, type GuideReply } from '@/lib/shop-guide';

const copy = {
  ar: {
    title: 'مساعد باترون', open: 'اسأل مساعد باترون', close: 'إغلاق', send: 'إرسال',
    hello: 'أهلًا! اكتب اسم لعبة أو شبكة، أو اسألني عن خطوات الشراء والتسليم.',
    note: 'أجيب على جهازك. لا تشارك أرقامًا أو رموزًا سرّية.',
    sample: ['كيف أشتري؟', 'أين طلبي؟', 'أين أجد الكود؟', 'رصيد الهاتف'],
    input: 'اكتب سؤالك هنا…', private: 'احذف الأرقام والبيانات الخاصة من سؤالك.',
  },
  fr: {
    title: 'Assistant Patron', open: 'Demander à l’assistant Patron', close: 'Fermer', send: 'Envoyer',
    hello: 'Bonjour ! Saisissez un jeu ou un opérateur, ou posez une question sur l’achat ou la livraison.',
    note: 'Réponses sur cet appareil. Ne partagez aucun numéro ni code privé.',
    sample: ['Comment acheter ?', 'Suivre ma commande', 'Où est mon code ?', 'Recharge mobile'],
    input: 'Écrivez votre question…', private: 'Retirez les numéros et informations personnelles.',
  },
  en: {
    title: 'Patron assistant', open: 'Ask the Patron assistant', close: 'Close', send: 'Send',
    hello: 'Hi! Enter a game or network name, or ask me how to buy or track a delivery.',
    note: 'Answers run on this device. Keep numbers and private codes out of chat.',
    sample: ['How to buy?', 'Track my order', 'Where is my code?', 'Phone credit'],
    input: 'Ask a question…', private: 'Remove numbers and personal details from your question.',
  },
};

// شخصية صغيرة من طبقات من الضوء والظل، بلا ملفات خارجية.
function Bot() {
  return (
    <span aria-hidden="true" className="relative grid h-10 w-10 shrink-0 place-items-center">
      <span className="absolute top-0 h-2 w-1 rotate-12 rounded-full bg-cyan-200" />
      <span className="absolute -top-0.5 ms-0.5 size-1.5 rounded-full bg-amber-300 shadow-[0_0_6px_#fcd34d]" />
      <span className="relative grid h-8 w-10 -rotate-6 place-items-center rounded-[45%] bg-gradient-to-br from-white via-[#f0fdfa] to-[#5eead4] shadow-[inset_0_-3px_4px_#007d7860,0_3px_3px_#00282066]">
        <span className="flex h-5 w-8 items-center justify-center gap-1.5 rounded-[45%] bg-gradient-to-b from-[#0e1d34] to-[#16495a] shadow-[inset_0_1px_2px_#020619,0_1px_0_white]">
          <span className="h-2 w-1 rounded-full bg-cyan-200 shadow-[0_0_5px_#67e8f9]" />
          <span className="h-2 w-1 rounded-full bg-cyan-200 shadow-[0_0_5px_#67e8f9]" />
        </span>
      </span>
    </span>
  );
}

type Turn = GuideReply & { question: string };

export function ShopGuide() {
  const lang = useLang();
  const ui = copy[lang];
  const path = usePathname();
  const modal = useRef<HTMLDialogElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [warning, setWarning] = useState(false);

  useEffect(() => {
    const url = new URL(window.location.href);
    if (path === '/products' && url.searchParams.get('guide') === '1' && url.searchParams.get('photo') !== '1') {
      modal.current?.showModal();
      url.searchParams.delete('guide');
      window.history.replaceState(window.history.state, '', url);
    } else modal.current?.close();
    setQuery('');
    setTurns([]);
    setWarning(false);
  }, [path]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns]);

  if (/^\/(?:login|register|checkout|reset-password|recover|verify-email)(?:\/|$)/.test(path)) return null;


  function ask(line: string) {
    const question = line.trim().slice(0, 180);
    if (!question) return;
    if (containsPrivateData(question)) {
      setWarning(true);
      return;
    }
    const turn = { question, ...guideReply(question, lang) };
    setTurns((previous) => [...previous.slice(-5), turn]);
    setWarning(false);
    setQuery('');
  }
  function close() {
    modal.current?.close();
  }

  return (
    <>
      <button
        type="button" aria-haspopup="dialog" aria-label={ui.open} title={ui.open}
        onClick={() => modal.current?.showModal()}
        className="patron-guide-button grid size-10 shrink-0 place-items-center rounded-full border border-white/30 bg-gradient-to-br from-[#15a79d] via-[#106b75] to-[#0e2847] shadow-card motion-safe:transition-transform motion-safe:hover:scale-105"
      >
        <Bot />
      </button>
      <dialog
        ref={modal} aria-label={ui.title}
        onClose={() => { setTurns([]); setQuery(''); setWarning(false); }}
        onClick={(e) => { if (e.target === e.currentTarget) close(); }}
        className="surface fixed inset-0 m-auto max-h-[92dvh] w-[min(25rem,94vw)] overflow-hidden rounded-3xl p-0 text-[rgb(var(--text))] shadow-2xl backdrop:bg-slate-950/40 backdrop:backdrop-blur-sm"
      >
        <div className="flex max-h-[90dvh] flex-col">
          <div className="flex shrink-0 items-center gap-3 bg-gradient-to-br from-[#0d766f] to-[#0b3744] px-4 py-3 text-white">
            <Bot />
            <h2 className="flex-1 text-lg font-extrabold">{ui.title}</h2>
            <button type="button" className="grid size-10 place-items-center rounded-full bg-white/10 text-2xl hover:bg-white/20" aria-label={ui.close} onClick={close}>×</button>
          </div>
          <div ref={log} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4 text-sm leading-7">
            <p className="font-semibold">{ui.hello}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {ui.sample.map((q) => (
                <button type="button" key={q} className="surface min-h-10 rounded-2xl px-3 text-start text-xs font-bold text-teal hover:border-teal" onClick={() => ask(q)}>{q}</button>
              ))}
            </div>
            <div role="log" aria-live="polite" aria-relevant="additions">
              {turns.map(({ question, answer, href, link }, index) => (
                <div key={index + question} className="mt-4 flex flex-col gap-2">
                  <div className="max-w-[90%] self-end rounded-2xl rounded-ee-sm bg-[#0d6d64] px-3.5 py-2 text-white">
                    <p dir="auto" className="break-words">{question}</p>
                  </div>
                  <div className="surface-2 max-w-[96%] self-start rounded-2xl rounded-es-sm px-3.5 py-2.5">
                    <p>{answer}</p>
                    <Link href={href} prefetch={false} className="mt-1 inline-flex min-h-10 items-center gap-2 font-extrabold text-teal hover:underline" onClick={close}>
                      {link} <span aria-hidden="true">{lang === 'ar' ? '←' : '→'}</span>
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <form
            onSubmit={(e) => { e.preventDefault(); ask(query); }}
            className="hairline shrink-0 border-t p-3"
          >
            <div className="flex gap-2">
              <input dir="auto" type="text" autoComplete="off" maxLength={180}
                value={query} onChange={(e) => { setQuery(e.target.value); setWarning(false); }}
                className="surface-2 min-w-0 flex-1 rounded-xl px-3 py-2.5 text-base"
                placeholder={ui.input} aria-label={ui.input} />
              <button type="submit" disabled={!query.trim()} className="btn-brand min-h-11 rounded-xl px-3.5 text-sm font-bold disabled:opacity-50">{ui.send}</button>
            </div>
            {warning ? <p role="alert" className="mt-2 text-xs font-bold text-red-600 dark:text-red-300">{ui.private}</p>
              : <p className="mt-2 px-1 text-xs leading-relaxed text-muted">{ui.note}</p>}
          </form>
        </div>
      </dialog>
    </>
  );
}
