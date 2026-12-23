import React from 'react';
import { JacoAuraComputeIDE } from './components/JacoAuraComputeIDE';
import { UiLanguageProvider } from './i18n/UiLanguage';

// This React app is the IDE developer view (files/code/diff/terminal/tests/Git/logs/receipts),
// opened from JACO Desktop (the Windows chat centre and main surface); Link is remote access to
// the same components, state and receipts. It is not a second Desktop.
// The 29 legacy tabs that used to sit behind it were removed (operator decision 2026-10-02):
// several showed invented data (fabricated capability logs, RAM and NPU figures, canned agent
// plans). Backend features come back into the IDE one at a time, and only with observed data.
export default function App() {
  return (
    <div className="h-[100dvh] overflow-hidden bg-transparent text-neutral-100 font-sans flex flex-col selection:bg-neutral-500 selection:text-neutral-950">
      <main className="flex-1 min-h-0">
        <UiLanguageProvider><JacoAuraComputeIDE /></UiLanguageProvider>
      </main>
    </div>
  );
}
