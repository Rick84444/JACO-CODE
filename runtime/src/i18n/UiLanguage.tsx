import React, { createContext, useContext, useEffect, useRef, useState } from 'react';

// UI language is deliberately independent from the language used by model prompts.
// English is the default for public distribution; the operator can always select Swedish.
export type UiLanguage = 'en' | 'sv';
export const UI_LANGUAGE_STORAGE_KEY = 'jaco:aura:ui-language:v1';

interface UiLanguageContextValue {
  language: UiLanguage;
  setLanguage: (next: UiLanguage) => void;
  tr: (swedish: string, english: string) => string;
}

const UiLanguageContext = createContext<UiLanguageContextValue | null>(null);

function readStoredLanguage(): UiLanguage {
  if (typeof window === 'undefined') return 'en';
  try {
    return window.localStorage.getItem(UI_LANGUAGE_STORAGE_KEY) === 'sv' ? 'sv' : 'en';
  } catch {
    return 'en';
  }
}

export function UiLanguageProvider({ children, initialLanguage }: { children: React.ReactNode; initialLanguage?: UiLanguage }) {
  const [language, display] = useState<UiLanguage>(() => initialLanguage ?? readStoredLanguage());
  const [syncFailed, setSyncFailed] = useState(false);
  const revision = useRef(0);
  const writes = useRef(Promise.resolve());
  useEffect(() => { document.documentElement.lang = language; }, [language]);

  // Opening a second browser must never reset the agent's language.
  useEffect(() => {
    if (initialLanguage || typeof fetch !== 'function') return;
    let active = true;
    const onStorage = (event: StorageEvent) => {
      if (event.key === UI_LANGUAGE_STORAGE_KEY && (event.newValue === 'sv' || event.newValue === 'en')) {
        revision.current++;
        display(event.newValue);
        setSyncFailed(false);
      }
    };
    window.addEventListener('storage', onStorage);
    void fetch('/api/aura/operator-language', {cache:'no-store',signal:AbortSignal.timeout(5000)})
      .then(r => r.ok ? r.json() : null).then(data => {
        if (active && !revision.current && data?.success && ['sv','en'].includes(data.language)) {
          display(data.language);
          try { localStorage.setItem(UI_LANGUAGE_STORAGE_KEY,data.language); } catch {}
        }
      }).catch(() => {});
    return () => { active = false; window.removeEventListener('storage', onStorage); };
  }, [initialLanguage]);

  function setLanguage(next: UiLanguage) {
    display(next);
    const change = ++revision.current;
    setSyncFailed(false);
    writes.current = writes.current.then(async () => {
      if (change !== revision.current) return;
      try {
        const response = await fetch('/api/aura/operator-language', { method:'PUT', headers:{'content-type':'application/json'},
          body:JSON.stringify({language:next}), signal:AbortSignal.timeout(6000) });
        const data = await response.json();
        if (!response.ok || !data?.success || data.language !== next) throw Error('LANGUAGE_NOT_CONFIRMED');
        if (change === revision.current) {
          try { localStorage.setItem(UI_LANGUAGE_STORAGE_KEY,next); } catch {}
        }
      } catch {
        if (change === revision.current) {
          setSyncFailed(true);
        }
      }
    });
  }

  return <UiLanguageContext.Provider value={{
    language, setLanguage,
    tr: (swedish, english) => language === 'sv' ? swedish : english,
  }}>
    {children}
    {syncFailed && <div role="alert" className="fixed top-12 left-1/2 -translate-x-1/2 z-[120] bg-zinc-900 text-white text-sm p-3 rounded-xl shadow-lg">
      {language==='sv' ? 'Gränssnittet är på svenska. Aura kunde inte bekräfta språket.' : 'The interface is in English. Aura could not confirm the language.'}
      <button type="button" className="ml-3 underline" onClick={()=>setLanguage(language)}>{language==='sv'?'Försök igen':'Retry'}</button>
    </div>}
  </UiLanguageContext.Provider>;
}

// For widgets that can be rendered outside the provider: English, the public default.
export function useOptionalUiLanguage(): UiLanguageContextValue {
  return useContext(UiLanguageContext) ?? { language: 'en', setLanguage: () => {}, tr: (_swedish, english) => english };
}

export function useUiLanguage(): UiLanguageContextValue {
  const context = useContext(UiLanguageContext);
  if (!context) throw new Error('UiLanguageProvider is missing');
  return context;
}
