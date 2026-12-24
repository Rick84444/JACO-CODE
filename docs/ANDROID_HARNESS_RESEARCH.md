# Android channel: web research and gaps (2026-12-13)

Question: Android is where most users arrive. What do browsers and competitors do, and where must JACO Remote be better?

## Findings
- **Competitors on phone.** OpenAI's Codex remote control for ChatGPT on Android was found in an APK teardown (v1.2026.125) and is not released; same-account sign-in, skills/MCP in the composer, no voice, wake or offline handling described ([source](https://codex.danielvaughan.com/2026/05/10/codex-android-remote-control-chatgpt-mobile-desktop-agent-sessions/)). Anthropic's Dispatch is a macOS-only research preview for Pro/Max; the desktop app must be running ([source](https://officechai.com/ai/claude-dispatch)). Neither shows a wake path, a live avatar call or Windows support.
- **Microphone in the background.** Android browsers do not guarantee capture when the screen is off or the app is backgrounded; the VDO.Ninja guide recommends a native app for that ([source](https://docs.vdo.ninja/guides/keep-mic-active-in-background-on-android-browser)). A PWA call therefore needs the screen on.
- **Speech recognition.** On-device Web Speech quality options ship on desktop Chrome; Android and ChromeOS do not support on-device recognition ([source](https://groups.google.com/a/chromium.org/g/blink-dev/c/P8P-x7AnC6I)). On Android the browser sends audio to Google's service, so JACO must not claim speech stays on the phone.
- **Play Store.** A PWA can be wrapped as a Trusted Web Activity with Bubblewrap; quality criteria require handling failed Digital Asset Links verification and offline requests with a service worker ([source](https://developer.chrome.com/docs/android/trusted-web-activity/whats-new)).

## Done in PR 557
Call keeps the screen awake (Screen Wake Lock); clear messages for blocked microphone, unreachable speech service and missing microphone; documentation corrected to say speech recognition runs in Google's service.

## Done in PR 557 (second step)
- Service worker (`/link/sw.js`): offline app shell for JACO Remote; the Link API, WebSocket and sign-in are never cached.
- Web Push for approvals: the computer's Link host watches for new pending decisions and sends one `notify`; the Link room pushes one generic, encrypted message per kind and minute (VAPID + RFC 8291, `push.mjs`). Up to 5 phones per account, only real push-service hosts are accepted, dead subscriptions are dropped. The message holds no decision text.
- To switch it on: run the manual workflow "Configure jacocode.com MCP" from main. It creates `LINK_VAPID_PUBLIC` and `LINK_VAPID_PRIVATE` as a pair inside CI (masked, never logged) when either is missing and keeps existing ones. `scripts/generate-vapid.mjs` is only a local alternative. Without the secrets the app says notifications are not switched on.
- Play Store path: wrap `https://jacocode.com/link/remote.html` as a Trusted Web Activity with Bubblewrap (`bubblewrap init --manifest https://jacocode.com/link/manifest.webmanifest`), publish `/.well-known/assetlinks.json` with the signing key fingerprint. The service worker now provides the offline response that the quality criteria require.

## Gaps (not built)
1. Native Android app (also needed for background voice and for sending the wake packet from the phone).
2. Voice depends on Google speech recognition; an own speech path (audio over the WebRTC link to a local model on the computer) would remove that dependency and the privacy caveat.
3. No TURN relay for calls on mobile networks.
4. TWA wrapper and `assetlinks.json` are not created (they need the Play signing key).
5. The push encryption is verified against an independent receiver written from RFC 8291, not against the RFC's example vector or a real push service.
6. Nothing observed on a real Android device yet.
