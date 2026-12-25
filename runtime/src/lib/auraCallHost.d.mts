export interface AuraCallHostOptions {
  getCanvas: () => HTMLCanvasElement | null;
  onUserText: (text: string) => void;
  onState?: (state: 'connecting' | 'active' | 'idle' | 'error', detail?: string) => void;
  fetchImpl?: typeof fetch;
  PeerConnection?: typeof RTCPeerConnection;
  AudioContextImpl?: typeof AudioContext;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  setRepeat?: (fn: () => void, ms: number) => unknown;
  clearRepeat?: (timer: unknown) => void;
}
export interface AuraCallHost {
  start(): void;
  stop(): void;
  hangUp(): Promise<void>;
  readonly active: boolean;
  attachAudio(element: HTMLAudioElement): void;
  sendReply(text: string): void;
}
export const CALL_ICE_SERVERS: readonly { urls: string }[];
export function parseCallMessage(raw: unknown): { text: string } | null;
export function createAuraCallHost(options: AuraCallHostOptions): AuraCallHost;
