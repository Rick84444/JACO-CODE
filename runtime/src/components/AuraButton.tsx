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
  useEffect(() => { ref.current?.setState?.(state, state === 'error' ? label : ''); }, [state, label]);
  useEffect(() => {
    const element = ref.current;
    if (!element || !onPress) return;
    const handler = () => onPress();
    element.addEventListener('aura-press', handler);
    return () => element.removeEventListener('aura-press', handler);
  }, [onPress]);
  return React.createElement('jaco-aura-button', {
    ref, state, label, size,
  });
}
