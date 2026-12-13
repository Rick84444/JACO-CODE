import { projectAuraTerminal } from './auraTerminal.mjs';

// Presentation-only lifecycle for Aura's live terminal windows. It reads the
// already redacted terminal observations and never runs, retries or approves
// anything. A window is open while its step runs, lingers briefly on success,
// and stays on failure until the operator dismisses it.
export const TERMINAL_LINGER_MS = 2500;
export const TERMINAL_EXIT_MS = 600;
export const MAX_TERMINAL_WINDOWS = 4;

export function narrateCommand(command) {
  const text = String(command || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const shell = /^(?:powershell|pwsh)(?:\.exe)?\b|\b(?:Get|Set|New|Remove|Invoke|Start|Stop)-[A-Z]\w+|\$env:/.test(text) ? 'PowerShell'
    : /^cmd(?:\.exe)?\b/i.test(text) ? 'Command Prompt'
    : /^(?:bash|sh|zsh)\b/.test(text) ? 'a shell'
    : 'a terminal';
  const shown = text.length > 80 ? `${text.slice(0, 79)}…` : text;
  return `Opening ${shell}, running ${shown}`;
}

const failed = entry => entry.outcome === 'failed' || (typeof entry.exitCode === 'number' && entry.exitCode !== 0);

export function projectTerminalWindows(events = [], {
  now = Date.now(), lingerMs = TERMINAL_LINGER_MS, exitMs = TERMINAL_EXIT_MS,
  dismissed = new Set(), pinned = new Set(), max = MAX_TERMINAL_WINDOWS,
} = {}) {
  const windows = [];
  for (const entry of projectAuraTerminal(events, null, 24)) {
    if (dismissed.has(entry.id) || !String(entry.command || '').trim()) continue;
    const finishedAt = Date.parse(entry.at);
    const age = Number.isFinite(finishedAt) ? now - finishedAt : 0;
    let phase;
    if (!entry.done) phase = 'running';
    else if (failed(entry)) phase = 'failed';
    else if (pinned.has(entry.id)) phase = 'done';
    else if (age < lingerMs) phase = 'done';
    else if (age < lingerMs + exitMs) phase = 'closing';
    else continue;
    windows.push({ ...entry, phase, pinned: pinned.has(entry.id), narration: narrateCommand(entry.command) });
  }
  return windows.slice(-max);
}

// Time until the projection next changes, so the UI can re-render once.
export function nextTerminalTick(events = [], options = {}) {
  const { now = Date.now(), lingerMs = TERMINAL_LINGER_MS, exitMs = TERMINAL_EXIT_MS } = options;
  let next = Infinity;
  for (const entry of projectAuraTerminal(events, null, 24)) {
    if (!entry.done) continue;
    const at = Date.parse(entry.at);
    if (!Number.isFinite(at)) continue;
    for (const edge of [at + lingerMs, at + lingerMs + exitMs]) if (edge > now) next = Math.min(next, edge - now);
  }
  return Number.isFinite(next) ? next + 20 : null;
}
