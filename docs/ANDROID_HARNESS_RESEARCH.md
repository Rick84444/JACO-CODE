# Android channel: web research and gaps (2026-12-13)

Question: Android is where most users arrive. What do browsers and competitors do, and where must JACO Remote be better?

## Findings
- **Competitors on phone.** OpenAI's Codex remote control for ChatGPT on Android was found in an APK teardown (v1.2026.125) and is not released; same-account sign-in, skills/MCP in the composer, no voice, wake or offline handling described ([source](https://codex.danielvaughan.com/2026/05/10/codex-android-remote-control-chatgpt-mobile-desktop-agent-sessions/)). Anthropic's Dispatch is a macOS-only research preview for Pro/Max; the desktop app must be running ([source](https://officechai.com/ai/claude-dispatch)). Neither shows a wake path, a live avatar call or Windows support.
- **Microphone in the background.** Android browsers do not guarantee capture when the screen is off or the app is backgrounded; the VDO.Ninja guide recommends a native app for that ([source](https://docs.vdo.ninja/guides/keep-mic-active-in-background-on-android-browser)). A PWA call therefore needs the screen on.
- **Speech recognition.** On-device Web Speech quality options ship on desktop Chrome; Android and ChromeOS do not support on-device recognition ([source](https://groups.google.com/a/chromium.org/g/blink-dev/c/P8P-x7AnC6I)). On Android the browser sends audio to Google's service, so JACO must not claim speech stays on the phone.
- **Play Store.** A PWA can be wrapped as a Trusted Web Activity with Bubblewrap; quality criteria require handling failed Digital Asset Links verification and offline requests with a service worker ([source](https://developer.chrome.com/docs/android/trusted-web-activity/whats-new)).

## Done in PR 557
Call keeps the screen awake (Screen Wake Lock); clear messages for blocked microphone, unreachable speech service and missing microphone; documentation corrected to say speech recognition runs in Google's service.

## Gaps (not built)
1. No service worker: JACO Remote has no offline shell and cannot meet TWA quality criteria.
2. No push notifications: approvals and finished missions reach the phone only when the page is open.
3. No installed Play Store app: a TWA wrapper (Digital Asset Links, Bubblewrap) is the cheap first step; a native app is needed for background voice and for sending the wake packet from the phone.
4. Voice depends on Google speech recognition; an own speech path (audio over the existing WebRTC link to a local model on the computer) would remove that dependency and the privacy caveat.
5. No TURN relay for calls on mobile networks.
6. Nothing observed on a real Android device yet.
