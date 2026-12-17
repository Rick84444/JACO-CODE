import React, { useEffect, useRef } from 'react';
// One shared component for Desktop, IDE and Link. The canonical element lives
// with the Link surface; Desktop serves the same file as /vendor/aura-button.mjs.
// @ts-ignore -- plain ESM custom element, allowJs covers the import at build time
import '../../../site/jacocode.com/public/link/aura-button.mjs';

export type AuraButtonState = 'idle' | 'connecting' | 'listening' | 'working' | 'error';

export function AuraButton({ state = 'idle', label, size, onPress }: {
  state?: AuraButtonState;
  label?: string;
  size?: 'small' | 'large';
  onPress?: () => void;
}) {
  const ref = useRef<HTMLElement & { setState?: (state: string, detail?: string) => void }>(null);
  // Keep the caller's label (its accessible name, or the exact error); without one the state label is used.
  const latest = useRef({ state, label });
  latest.current = { state, label };
  useEffect(() => { ref.current?.setState?.(state, label || ''); }, [state, label]);
  useEffect(() => {
    const element = ref.current;
    if (!element || !onPress) return;
    // The element shows "connecting" at once on a press. This wrapper is controlled: re-apply the caller's
    // state and label afterwards, so a press that only opens something (state stays idle) is not left
    // stuck on "connecting" without its accessible name.
    const handler = () => { onPress(); queueMicrotask(() => element.setState?.(latest.current.state, latest.current.label || '')); };
    element.addEventListener('aura-press', handler);
    return () => element.removeEventListener('aura-press', handler);
  }, [onPress]);
  return React.createElement('jaco-aura-button', {
    ref, state, label, size,
  });
}
