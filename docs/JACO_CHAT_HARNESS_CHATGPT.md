# Jaco Chat Harness: how the ChatGPT connection is built

"Jaco Chat Harness" is the working name (Rick can change it) for the account service on `https://jacocode.com`
that lets an AI assistant such as ChatGPT reach the user's own computer. It is a *harness*: ChatGPT supplies the
model and the conversation, the user's computer runs JACO and does the work, and the cloud part in between only
relays. **The cloud part holds no AI keys and no model**: it never calls an LLM, so the user's ChatGPT plan
carries the model cost, and the owner carries none of the user's costs (see the terms page).

Status: the pieces below already exist in `site/jacocode.com/`. This document describes how they fit together and
what is left to do to publish it as a ChatGPT app. It is not a promise that anything is live: switching it on is a
deploy decision (`LINK_ENABLED`, `MCP_ENABLED`).

## 1. Parts

```
ChatGPT ──MCP over HTTPS + OAuth──▶ jacocode.com/mcp  (Worker "jaco-site")
                                      │  one Durable Object "room" per Google account
                                      ▼
                                   outbound WebSocket ◀── JACO on the user's computer (Windows)
```

| Part | File | Job |
| --- | --- | --- |
| Account | `auth.mjs` | Google sign-in. The Google `sub` is the account; there is no separate account table. |
| Terms and full access | `terms.mjs`, `public/link/terms.html`, `link.mjs` (`/link/v1/terms`) | The account accepts the terms and full access once; version and time are stored in its room. Pairing (`/link/v1/claim`) and the assistant consent page both refuse an account that has not accepted the current `TERMS_VERSION`. |
| Pairing | `link.mjs`, `public/link/connect.html` | The computer asks for a code (valid 10 minutes), the user approves it signed in, the computer receives a signed ticket and opens its outbound WebSocket. Nothing is exposed on the computer. |
| OAuth for assistants | `oauth-issuer.mjs`, `oauth-grant-store.mjs` | Authorization code with PKCE (S256). ChatGPT is identified by its published client metadata URL and a pinned redirect address. Tokens are stored hashed per account; the user can remove an assistant on `/link/assistants.html`. |
| MCP server | `mcp-gateway.mjs` | Streamable HTTP, stateless, at `/mcp`. Each tool is one bounded call to the account's own computer. |
| Quota | `link.mjs` (`JacoLinkRoom`) | 10 000 free relay calls per account. After that a message is returned, new calls stop, the computer stays connected. |

Scopes the user can grant: `jaco.read` (computers, Aura status, plan), `jaco.tools` (read through shared
connections), `jaco.write` (change through connections the user gave full access), `jaco.goal` (give Aura goals).
Tools: `jaco_account`, `jaco_identity`, `jaco_plan`, `jaco_connections`, `jaco_use_connection`,
`jaco_change_connection`, `jaco_submit_goal`.

## 2. What the user does (the whole flow)

1. Opens jacocode.com and signs in with Google. That creates the account.
2. On `/link/terms.html` reads the terms and ticks "I accept" and "I give full access". Saved per account.
3. Installs JACO on the computer, chooses *Connect this computer to jacocode.com*, and approves the code on
   `/link/connect.html`.
4. In ChatGPT adds the connector (below) and signs in with the same Google account. The consent page lists the
   scopes; the user ticks what ChatGPT may do.
5. Writes `@JACO ...` in a chat. ChatGPT calls the tools, the room relays them to the computer, the answer comes back.

## 3. Registering it in ChatGPT

Use whichever route the ChatGPT plan offers; the server side is identical.

**Developer / custom connector (works now, for the owner and for testing)**

1. ChatGPT → Settings → Apps/Connectors → enable *Developer mode* (plan and workspace rules decide whether it is shown).
2. *Add custom MCP server* (or *Create app*): name `Jaco Chat Harness`, MCP URL `https://jacocode.com/mcp`,
   authentication `OAuth`. ChatGPT reads `/.well-known/oauth-protected-resource` and
   `/.well-known/oauth-authorization-server` and registers itself through its client metadata URL, so no client
   id or secret is typed anywhere.
3. Create, then connect: ChatGPT opens `/oauth/authorize`, the user signs in with Google, accepts the terms if
   not yet done, ticks scopes, and ChatGPT receives a token.
4. Start a chat, add the app, and ask something that needs a tool (for example "which of my computers is online?").

**Public listing in the ChatGPT app directory (later, if wanted)**

- Needs an OpenAI developer account and the app submission flow, a privacy policy URL (`/privacy.html`), terms
  URL (`/link/terms.html`), a support contact, and tool annotations (already set: read-only hints, destructive hints).
- Tool descriptions and the OAuth consent text must match what the tools really do; review rejects over-claiming.
- Because full access is requested, expect closer review. Submit only after a lawyer has reviewed the terms.

## 4. What still has to happen before it is public

- Owner decision to deploy and to set `LINK_ENABLED=1` (all Google accounts) and `MCP_ENABLED=1`. Today
  `LINK_ENABLED=private` admits only the owner's account.
- Legal review of `public/link/terms.html` (it is marked as a draft) and the governing-law line.
- Payment after the free quota is **not built**. The quota refuses with a message today; credit may only be added
  by a verified payment, which needs a payment provider, a webhook that credits the room, and a 30-day period.
  The terms promise a clear price and explicit approval before any charge; keep that when it is built.
- Google OAuth consent screen set to production for jacocode.com so any Google account can sign in.
- Cost watch: roughly four Durable Object requests per relayed call; the first limit on the Workers Paid plan is
  the included 1M DO requests per month.

## 5. Safety properties to keep

- The cloud stores no missions, messages, files or prompts, and holds no model or AI key.
- Full access is the user's explicit, recorded choice; every assistant grant is removable; revoking a computer ends
  its connection.
- Payment tools that JACO recognises stay blocked for assistants.
- Changing the terms in substance means bumping `TERMS_VERSION`; every account must then accept again.
