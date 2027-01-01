# jacocode.com

Source of the public site, served by the Cloudflare Worker `jaco-site`. The files here were taken from the live
site on 2026-10-23 (the original source was not in any repository) and then extended.

| Path | Purpose |
| --- | --- |
| `public/` | the site: `index.html`, `privacy.html`, `style.css`, `sky.js`, `replay.js`, `auth.js`, fonts, brand images, replay |
| `worker.mjs` | security headers, `robots.txt`, byte ranges for the video, `www` redirect, routes `/auth/*` to `auth.mjs` |
| `auth.mjs` | Google sign-in (PKCE, sealed cookies) |
| `oauth-issuer.mjs` | MCP OAuth 2.1 issuer: dynamic client registration, PKCE authorization, tokens, consent UI |
| `link.mjs` | JACO Link relay (WebSocket pairing and rooms) |
| `link-protocol.mjs` | Link protocol constants and capability negotiation |
| `wrangler.jsonc` | deploy configuration (check it against the deployed worker first) |

`tests/nova/jacocode-site.test.mjs` checks the markup, structured data, links, the worker's `robots.txt`, and that
every asset the page references is actually in this folder.

## MCP OAuth server

`oauth-issuer.mjs` implements the OAuth 2.1 server that lets AI assistants connect to a user's JACO runtime through
jacocode.com.  It supports:

- **Dynamic Client Registration** (`/oauth/register`) — any MCP client whose redirect URI matches a known pattern
  (Claude, ChatGPT, VS Code, Gemini, Muse, or localhost/loopback for desktop apps) can register.
- **Well-known first-party clients** — Claude, Claude Code, VS Code and ChatGPT have fixed `client_id` metadata
  URLs and bypass registration.
- **PKCE (S256)** — required for all authorization flows.
- **Browser consent** — Swedish/English consent page with per-scope checkboxes.
- **Personal access tokens** — for assistants that cannot complete an OAuth browser flow.
- **Token refresh and revocation**.

The deployed worker bundles this module.  The MCP endpoint is `https://jacocode.com/mcp`.

The MCP endpoint requires an authorized bearer for every operation, including discovery of tools and the onboarding tool. OAuth metadata and the ordinary installation page remain public; new users can visit https://jacocode.com/link/install.html before sign-in. A ChatGPT plugin uses its own JACO account OAuth authorization, not a model API key. Computer pairing and local permissions remain separate. Existing owner-issued CLI tokens remain subject to the same account and scope checks.

OAuth metadata: `https://jacocode.com/.well-known/oauth-authorization-server`
Protected resource: `https://jacocode.com/.well-known/oauth-protected-resource/mcp`

## What a deploy replaces

`wrangler deploy` replaces **every** asset under `public/`. Anything the page references but this folder does not
contain disappears from the live site. Two sets of files are therefore deliberately kept out of Git and written in
by the release workflow immediately before it deploys (see `.gitignore`):

- `public/download/` — `jaco-lite.zip`, the per-platform zips, their `.sha256` files and `latest.json`;
- `public/install.sh` and `public/install.ps1` — copied from `lite/`, the targets of the one-line installers the
  page tells people to run.

Everything else, the brand images included, is committed here so that a deploy cannot drop it.

## Deploying

The supported route is the **JACO Lite download** workflow (`.github/workflows/lite-release.yml`), run from the
Actions tab with `publish=true`. It builds the download from the commit, unpacks and starts it on Linux and on
Windows, writes the files above into `public/`, checks them against `latest.json`, deploys with
`--config site/jacocode.com/wrangler.jsonc`, and then fetches the public URLs back and compares them byte for byte
with what it published. It needs the repository secret `CLOUDFLARE_API_TOKEN`.

The page's copy — download size, platforms, installer commands, what the workspace does — is asserted against the
repository by the test above, so a deploy cannot quietly make the page claim more than the code does.

By hand, with a Cloudflare token that may edit Workers, after putting the downloads and installers in place:

```bash
npx wrangler deploy --config wrangler.jsonc
```

Afterwards submit `https://jacocode.com/sitemap.xml` in Google Search Console, and check the page with the Rich
Results Test.

## Secrets

`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `SESSION_SECRET` and the MCP signing key already live on the deployed
worker and are kept by a deploy. They are not in this repository and must not be added to it.
