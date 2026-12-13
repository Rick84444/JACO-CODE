# Connecting JACO to Google Gemini

Status (source inspection plus Google's published pages; **not** tested): **does not connect today.** Two different products behave differently.

## Gemini app (gemini.google.com, Connected Apps)

Google's help page says a user can paste a remote MCP server URL as a custom app. Stated limits: age 18+, US, personal Google Account only (no work or school accounts), History on, English only. Auth: automatic if the server supports **Dynamic Client Registration**; otherwise the user enters a client id and secret by hand.

What stops JACO:

1. No DCR. `/register` does not exist and the metadata has no `registration_endpoint`.
2. The manual path does not help: `knownClient()` only accepts four pinned client ids (ChatGPT, Claude, Claude Code, VS Code), so a hand-entered Gemini client id gets "not supported yet".
3. Gemini's redirect address is not known to us, so it cannot be pinned. It must be read from a real connection attempt.

Smallest change if Rick wants it: add a `/oauth/register` (RFC 7591) endpoint that accepts only Google's redirect address, or add a pinned Gemini client once its client id and redirect are observed. Both widen who can obtain a grant, so they need an explicit decision and a security review. Rick must also check that the account in use is a personal one.

## Gemini CLI

Works without any server change **if** a token is available: `httpUrl` plus a `headers.Authorization: Bearer <token>` entry. JACO has no personal access tokens (only OAuth grants), so there is nothing to put in the header. The CLI's own OAuth (dynamic discovery) needs DCR or a `clientId` JACO knows, and uses a random localhost port, which `knownClient()` does not allow for a Gemini client.

Note: Google moved free, Pro and Ultra users from Gemini CLI to Antigravity CLI on 2026-06-18 (third-party report, not verified).

## Gemini Enterprise

Admin-only, per Google Cloud tenant. Streamable HTTP only; OAuth client registered by the admin with redirect `https://vertexaisearch.cloud.google.com/oauth-redirect` and a client id and secret. JACO would need that client id pinned and a confidential-client path; today it only supports public clients.

## Local route without any account: `jaco-lite connect gemini`

For Gemini CLI on the same computer, `jaco-lite connect` adds the local `jaco-editor` stdio entry to `~/.gemini/settings.json` (backup first, other servers untouched, safe to repeat). No token is involved. This does not help the Gemini app, which runs in Google's cloud.
