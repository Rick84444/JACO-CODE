# Connecting JACO to Google Gemini

Status: **built, not yet tested against a live Gemini account.** The redirect addresses are not confirmed by Google's own documentation.

## Gemini app (Connected Apps, custom app)

Google's help page: paste a remote MCP URL; needs a personal Google Account, US, English; DCR is used automatically, otherwise the user must enter a client id and secret. Third-party bug reports show Gemini registers up to 6 redirect addresses with `token_endpoint_auth_method: client_secret_post`, and shows "The Google redirect URL was rejected by the server. Enter your OAuth client ID and client secret" when registration fails.

What JACO now does (`oauth-issuer.mjs`):
- accepts up to 10 redirect addresses per registration, only Google-owned hosts with fixed paths: `oauth-redirect[-sandbox|-test].googleusercontent.com/r/<id>`, `vertexaisearch.cloud.google.com/oauth-redirect`, `gemini.google.com/oauth-redirect`;
- answers a request for a client secret with a public client (no secret; PKCE and the pinned address protect the code) and accepts the client id in a Basic header;
- lets registered clients omit `resource`; a wrong value is still refused.

If registration still fails, the error names the refused address. Add it to `registrable()`.

## Gemini CLI

Works with `httpUrl` and its own OAuth discovery only if its loopback redirect were allowed (it is not). Use `jaco-lite connect gemini` for the local route, or a personal token as `Authorization: Bearer` from `/link/assistants.html`.

## Gemini Enterprise

Admin-only; needs a confidential client registered by the admin with redirect `https://vertexaisearch.cloud.google.com/oauth-redirect`. JACO has no confidential-client path, so use the public flow above or not at all.
