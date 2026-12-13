# Call Aura from the phone

JACO Remote (`/link/remote.html`) has a **Call** tab. The computer renders the live Aura portrait and her voice and streams them to the phone over WebRTC.

## How it works
1. The phone creates a WebRTC offer and sends it through the existing JACO Link RPC (`POST /api/aura/call/offer`).
2. The local runtime keeps one pending offer (`auraCallBroker.mjs`). The open Aura portrait window (opened automatically on a ring) answers it (`auraCallHost.mjs`), adds the portrait canvas as video and Aura's spoken reply as audio, and returns the answer.
3. Video and voice flow peer to peer. The phone turns your speech into text with the browser's speech recognition and sends the text over a data channel. Chrome on Android runs that recognition in Google's speech service (on-device recognition is not available on Android), so the audio of you goes to Google, not to JACO. The call holds a screen wake lock because Android stops web microphones when the screen turns off. The desktop puts it through the normal chat composer, reads the reply aloud with the existing voice pipeline and sends the reply text back as a caption.

## Boundaries
- Phone can only start and end a call. Answering and polling are local-only routes.
- One call at a time. An unanswered offer expires after 25 s. Closing the portrait window hangs up.
- Data channel accepts only `{type:"say",text}` (max 2000 chars). No commands, no files.
- JACO records and stores nothing. Only STUN (`stun.cloudflare.com`) is configured; there is no TURN relay, so calls can fail behind strict NATs or carrier networks.
- The microphone permission is granted only to `/link/remote.html`.

## Not verified
Unit tests cover the broker, routes, allowlist, host signaling with a fake peer and the permissions header. Not observed: WebRTC on a real Android phone, canvas capture of the WebGL portrait, Aura voice reaching the phone, speech recognition echo handling, calls outside the home network, Windows, Cloudflare deploy.
