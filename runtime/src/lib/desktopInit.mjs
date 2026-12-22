// Desktop start-up truth (c-6608ec46): one state at a time, never "Connecting" and
// "Redo" together, never a silent wait. The probe either answers, fails with its exact
// cause, or times out; every outcome has a view with disabled controls explained and,
// on failure, exactly one retry.
export const DESKTOP_INIT_TIMEOUT_MS = 8000;

export function desktopInitView(state, cause = '', language = 'sv') {
  if(language==='en'){
    const view=desktopInitView(state,cause,'sv');
    const ready=view.state==='ready', failed=view.state==='error';
    return {...view,statusText:ready?'Connected':failed?'Could not connect to Aura':'Connecting to Aura…',
      auraLabel:ready?'Aura · Ready':failed?'Aura · Error':'Aura · Connecting…',
      explanation:ready?'':failed?(cause||'Check that JACO is running on this computer.'):'Waiting for the local JACO runtime…'};
  }
  if (state === 'ready') return {
    state, statusText: 'Connected', auraLabel: 'Aura \u00b7 Redo', auraButtonState: 'idle',
    controlsDisabled: false, showRetry: false, explanation: '',
  };
  if (state === 'error') return {
    state, statusText: 'Kunde inte ansluta till Aura', auraLabel: 'Aura \u00b7 Fel', auraButtonState: 'error',
    controlsDisabled: true, showRetry: true,
    explanation: cause || 'JACO-runtime svarade inte. Kontrollera att JACO \u00e4r ig\u00e5ng p\u00e5 den h\u00e4r datorn.',
  };
  return {
    state: 'connecting', statusText: 'Connecting to Aura\u2026', auraLabel: 'Aura \u00b7 Ansluter\u2026',
    auraButtonState: 'connecting', controlsDisabled: true, showRetry: false,
    explanation: 'V\u00e4ntar p\u00e5 svar fr\u00e5n JACO-runtime p\u00e5 den h\u00e4r datorn\u2026',
  };
}

export function describeDesktopInitError(error, timeoutMs = DESKTOP_INIT_TIMEOUT_MS) {
  if (error?.code === 'DESKTOP_INIT_TIMEOUT') {
    const waited = timeoutMs < 1000 ? `${timeoutMs} ms` : `${Math.round(timeoutMs / 1000)} s`;
    return `JACO-runtime gav inget svar inom ${waited}.`;
  }
  const message = String(error?.message || error || '').trim().slice(0, 220);
  return message ? `JACO-runtime svarade inte: ${message}` : 'JACO-runtime svarade inte.';
}

// Runs the start-up probe with a hard deadline. A slow or dead backend resolves as
// { state: 'error', cause } instead of hanging the page in "Connecting" forever.
export async function runDesktopInit(probe, { timeoutMs = DESKTOP_INIT_TIMEOUT_MS, language = 'sv' } = {}) {
  let timer;
  try {
    const value = await Promise.race([
      Promise.resolve().then(probe),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(
          new Error('DESKTOP_INIT_TIMEOUT'), { code: 'DESKTOP_INIT_TIMEOUT' })), timeoutMs);
      }),
    ]);
    return { state: 'ready', value };
  } catch (error) {
    return { state: 'error', code: error?.code || 'DESKTOP_INIT_FAILED', cause: language==='en' ? (error?.code==='DESKTOP_INIT_TIMEOUT' ? 'JACO runtime timed out after '+timeoutMs+' ms.' : String(error?.message||'JACO runtime unavailable').slice(0,220)) : describeDesktopInitError(error, timeoutMs) };
  } finally {
    clearTimeout(timer);
  }
}
