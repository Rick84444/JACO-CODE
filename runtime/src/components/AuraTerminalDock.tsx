import React, { useEffect, useMemo, useState } from 'react';
import { Pin, PinOff, Volume2, VolumeX, X, Zap } from 'lucide-react';
import type { CognitiveEvent } from '../hooks/useCognitiveLive';
import { projectTerminalWindows, nextTerminalTick } from '../lib/auraTerminalWindows.mjs';
import { useUiLanguage } from '../i18n/UiLanguage';

const NARRATION_KEY = 'jaco.aura.narration';
const readNarration = () => { try { return window.localStorage.getItem(NARRATION_KEY) !== 'off'; } catch { return true; } };

// Presentation-only: windows open when Aura reports a command, show its output as it
// arrives, and close themselves a moment after success. Failures stay until dismissed.
export function AuraTerminalDock({ events }: { events: CognitiveEvent[] }) {
  const { tr } = useUiLanguage();
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [pinned, setPinned] = useState<Set<string>>(() => new Set());
  const [narrate, setNarrate] = useState(readNarration);
  useEffect(() => { setNow(Date.now()); }, [events]);
  useEffect(() => {
    const wait = nextTerminalTick(events, { now: Date.now() });
    if (wait === null) return;
    const timer = window.setTimeout(() => setNow(Date.now()), wait);
    return () => window.clearTimeout(timer);
  }, [events, now]);
  const windows = useMemo(() => projectTerminalWindows(events, { now, dismissed, pinned }), [events, now, dismissed, pinned]);
  const toggle = (set: Set<string>, id: string) => { const next = new Set(set); next.has(id) ? next.delete(id) : next.add(id); return next; };
  const flip = () => setNarrate(value => { const next = !value; try { window.localStorage.setItem(NARRATION_KEY, next ? 'on' : 'off'); } catch { /* ignore */ } return next; });
  const running = windows.filter(w => w.phase === 'running').length;
  if (!windows.length) return null;
  return <div className="aura-terminal-dock" data-testid="aura-terminal-dock" aria-label={tr('Auras terminaler', 'Aura terminals')}>
    <div className="aura-terminal-dock-bar" role="status">
      <Zap size={13} aria-hidden="true"/>
      <span>{running ? tr(`Aura arbetar · ${running} aktiva`, `Aura at work · ${running} active`) : tr('Aura är klar med steget', 'Aura finished the step')}</span>
      <button type="button" onClick={flip} aria-pressed={narrate} title={narrate ? tr('Tysta berättandet', 'Mute narration') : tr('Slå på berättandet', 'Turn narration on')}
        aria-label={narrate ? tr('Tysta berättandet', 'Mute narration') : tr('Slå på berättandet', 'Turn narration on')}>{narrate ? <Volume2 size={14}/> : <VolumeX size={14}/>}</button>
    </div>
    {windows.map(w => <section key={w.id} className="aura-terminal-window" data-phase={w.phase} aria-label={w.command || 'Terminal'}>
      <header>
        <span className="aura-terminal-window-dot" aria-hidden="true"/>
        <strong>{narrate && w.narration ? w.narration : (w.command || 'Terminal')}</strong>
        <span className="aura-terminal-window-state">{w.phase === 'running' ? tr('Kör', 'Running') : w.phase === 'failed'
          ? `${tr('Misslyckades', 'Failed')}${typeof w.exitCode === 'number' ? ` · ${w.exitCode}` : ''}` : tr('Klart', 'Done')}</span>
        <button type="button" aria-pressed={w.pinned} aria-label={w.pinned ? tr('Frigör fönstret', 'Unpin window') : tr('Fäst fönstret', 'Pin window')}
          onClick={() => setPinned(set => toggle(set, w.id))}>{w.pinned ? <PinOff size={13}/> : <Pin size={13}/>}</button>
        <button type="button" aria-label={tr('Stäng fönstret', 'Close window')} onClick={() => setDismissed(set => toggle(set, w.id))}><X size={13}/></button>
      </header>
      <pre className="aura-terminal-window-body">{`$ ${w.command}\n${w.stdout || ''}${w.stderr ? `\n${w.stderr}` : ''}`.slice(-1600)}</pre>
    </section>)}
  </div>;
}
