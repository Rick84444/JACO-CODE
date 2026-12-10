# JACO Agent Exchange Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Tick a box only on observed evidence (OpenSpec rule).

**Goal:** Let a customer's Aura hire an invited developer's agent through a JACO-issued card; the agent runs on the developer's computer, payment goes customer → developer, and JACO charges a pass fee on delivery.

**Architecture:** One shared protocol module in the provider-bridge package; the existing jacocode.com Cloudflare Worker (`site/jacocode.com`, Workers Paid plan already paid, SQLite Durable Objects like JACO Link) gains exchange Durable Objects and routes; the bridge connects outward over WSS; the Aura runtime gets an exchange budget inside the existing mandate store plus an exchange client exposed as tools.

**Tech Stack:** Node.js ≥ 24 ESM, `node:test`, Cloudflare Workers + SQLite-backed Durable Objects (KV storage API, hibernating WebSockets), `ws` (bridge), `@modelcontextprotocol/sdk` (bridge only, MCP client), Skyfire KYAPay (ES256 JWT, verified with `node:crypto`).

**Spec:** `openspec/changes/add-agent-exchange/design.md` and `specs/agent-exchange/spec.md`.

## Global Constraints

- Branch `spec/add-agent-exchange` from `origin/main`; never commit to the current feature branch.
- Fee: `max(EXCHANGE_FEE_MIN_USD=0.05, min(EXCHANGE_FEE_MAX_USD=10, round2(price × EXCHANGE_FEE_PERCENT=10 %)))`, added on top of the price; charged only after delivery ack, once per offer.
- Customer budget defaults: USD 5 per job, USD 20 per day, USD 100 per month; outside budget → refuse with `EXCHANGE_BUDGET_EXCEEDED`, never queue a prompt.
- Provider rule defaults: auto-accept invited customers at exactly the card price, `dailyLimit: 20`, `concurrency: 1`; else decline.
- Hosting: the `jaco-site` Worker only. No Render plan, no `cloud/control` exchange code.
- Feature flag `EXCHANGE_ENABLED` var in `wrangler.jsonc`, `"0"` until the operator enables the beta; invite list `EXCHANGE_INVITES` = comma-separated Google `sub` values, a Worker **secret** (operator-specific, never in Git).
- Provider token audience `jaco-exchange`, signed with `EXCHANGE_SIGNING_KEY` (≥ 32 chars, Worker secret only), lifetime 90 days, revocable per agent.
- Size limits: offer task ≤ 48 KiB, result ≤ 256 KiB (reuse `MAX_REQUEST_BYTES`/`MAX_RESPONSE_BYTES` from `site/jacocode.com/link-protocol.mjs`).
- No secret, operator account ID, private endpoint or real token in any file; tests generate ES256/HMAC keys at runtime.
- Unknown outcome → `OUTCOME_UNKNOWN`, no charge, no automatic resubmit; same `requestId` resumes.
- JACO stores result **hash** (`sha256:`), never the result body; payment tokens are discarded after charge (only hash + charge id kept).
- Names describe responsibility (`exchange*`, `jaco-agent-bridge`); no persona names.

## Review Focus

1. Two delivery acks racing (two runtime processes or a retried HTTP call) → exactly one fee charge. Test in Task 3 (`concurrent delivery acks charge once`).
2. Skyfire token that expires before the offer deadline → offer refused before routing (`TOKEN_EXPIRES_BEFORE_DEADLINE`). Test in Task 3.
3. Provider reconnects while a job runs (new socket, same agent) → job keeps its offer, result accepted once; old socket closed. Test in Task 3 (`provider reconnect keeps running offer`).
4. Clock crosses midnight/month boundary → daily/monthly budget resets in the operator's UTC day/month, not rolling. Test in Task 6 (`budget windows reset at UTC boundaries`).
5. Bridge restarted mid-job → no second run of the same offer; it reports `OUTCOME_UNKNOWN` for offers it cannot prove finished. Test in Task 5 (`restart does not rerun an accepted offer`).

---

### Task 1: Shared exchange protocol, card and fee

**Files:**
- Create: `packages/jaco-agent-bridge/package.json` (name `jaco-agent-bridge`, `type: module`, `bin: { "jaco-agent": "src/cli.mjs" }`, `exports: { "./protocol": "./src/protocol.mjs", "./skyfire": "./src/skyfire.mjs" }`, MIT)
- Create: `packages/jaco-agent-bridge/src/protocol.mjs`
- Test: `packages/jaco-agent-bridge/test/protocol.test.mjs`

**Interfaces:**
- Produces:
  - `EXCHANGE_PROTOCOL = 'JACO-EXCHANGE/1'`
  - `canonicalJson(value) -> string` (sorted keys, no whitespace)
  - `cardHash(card) -> 'sha256:<64 hex>'`
  - `validateCard(card) -> {ok:true, card} | {ok:false, error}` — required: `name` (1–80), `description` (1–2000), `version`, `skills[]` (1–50, each `{id,name,tags[]}`), `jaco.pricing` `{model:'fixed', amountUsd}` with 0.01 ≤ amountUsd ≤ 1000, `jaco.accepts` ⊆ `['skyfire']` non-empty, `jaco.latencySeconds` 1–86400, `jaco.provider.displayName`. Unknown top-level A2A fields kept.
  - `passFeeUsd(priceUsd, {percent=10, minUsd=0.05, maxUsd=10}={}) -> number` (2 decimals)
  - `validateMessage(msg) -> {ok, type, value} | {ok:false, error}` for types: `provider_hello {agentId, cardHash}`, `offer {offerId, cardHash, task, priceUsd, deadline}`, `offer_decision {offerId, accept, reason?}`, `job_result {offerId, ok, output, receipt{startedAt, finishedAt, exitStatus}}`, `charge_permitted {offerId}`.

- [ ] **Step 1: Write failing tests**

```js
test('fee rule', () => {
  assert.equal(passFeeUsd(0.5), 0.05); assert.equal(passFeeUsd(0.1), 0.05);
  assert.equal(passFeeUsd(2), 0.2); assert.equal(passFeeUsd(2.37), 0.24);
  assert.equal(passFeeUsd(200), 10); assert.equal(passFeeUsd(20, {percent:5}), 1);
});
test('card hash is order independent', () => assert.equal(cardHash({a:1,b:{c:2,d:3}}), cardHash({b:{d:3,c:2},a:1})));
test('card validation', () => {
  assert.equal(validateCard(sampleCard()).ok, true);
  assert.equal(validateCard({...sampleCard(), jaco:{...sampleCard().jaco, pricing:{model:'fixed', amountUsd:0}}}).error, 'CARD_PRICE_INVALID');
  assert.equal(validateCard({...sampleCard(), jaco:{...sampleCard().jaco, accepts:['card']}}).error, 'CARD_PAYMENT_UNSUPPORTED');
});
test('oversized task rejected', () => assert.equal(validateMessage({type:'offer', offerId:'o_12345678', cardHash:'sha256:'+'a'.repeat(64), task:'x'.repeat(49*1024), priceUsd:1, deadline:Date.now()+6e4}).error, 'MESSAGE_TOO_LARGE'));
```

- [ ] **Step 2: Run** `node --test packages/jaco-agent-bridge/test/protocol.test.mjs` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the exports above in `src/protocol.mjs`; import the byte limits from `../../../site/jacocode.com/link-protocol.mjs` is NOT allowed (package must stand alone) — copy the two constants with a comment naming the source.
- [ ] **Step 4: Run** the test — Expected: PASS.
- [ ] **Step 5: Commit** `feat(exchange): shared protocol, card hash and pass fee`.

### Task 2: One Skyfire owner shared by bridge, cloud and agents

**Files:**
- Create: `packages/jaco-agent-bridge/src/skyfire.mjs` (moved generic code)
- Modify: `agents/lib/skyfire-seller.mjs` (keep `repoScanPriceUsd`, `ensureServiceActive`; re-export the moved functions)
- Test: `tests/nova/skyfire-seller.test.mjs` (must stay green unchanged), `packages/jaco-agent-bridge/test/skyfire.test.mjs`

**Interfaces:**
- Produces: `SKYFIRE`, `skyfireEnv(env)`, `fetchJwks(url, fetchImpl, now)`, `resetJwksCache()`, `verifyPayToken(token, {env, fetchImpl, now, minUsd, expectedSellerId?}) -> claims`, `chargeToken(token, amountUsd, {apiKey, fetchImpl}) -> {ok, chargeId?, error?}` (takes the key explicitly, not from `process.env`), `tokenExpiry(claims) -> ms`.

- [ ] **Step 1:** Add test `verifyPayToken rejects a token for another seller` (generate an ES256 key with `crypto.generateKeyPairSync('ec',{namedCurve:'P-256'})`, sign a `kya-pay+jwt`, serve JWKS via `fetchImpl` stub; `expectedSellerId:'svc_b'` with claim `ssi:'svc_a'` → throws `SKYFIRE_TOKEN_SELLER`) and `chargeToken uses the explicit key` (stub asserts header `skyfire-api-key: test-key-generated`).
- [ ] **Step 2: Run** both test files — Expected: new tests FAIL.
- [ ] **Step 3:** Move code; `agents/lib/skyfire-seller.mjs` passes `env.SKYFIRE_API_KEY` into `chargeToken` so existing behaviour is identical.
- [ ] **Step 4: Run** `node --test tests/nova/skyfire-seller.test.mjs packages/jaco-agent-bridge/test/skyfire.test.mjs` — Expected: PASS.
- [ ] **Step 5: Commit** `refactor(skyfire): single verifier shared by exchange and repo scan`.

### Task 3: Exchange Durable Objects on the jacocode.com Worker

**Files:**
- Create: `site/jacocode.com/exchange-ledger.mjs` (pure state logic), `site/jacocode.com/exchange-objects.mjs` (DO classes `JacoExchangeLedger`, `JacoExchangeProvider`, `JacoExchangeDirectory`)
- Modify: `site/jacocode.com/worker.mjs` (export the three classes), `site/jacocode.com/wrangler.jsonc` (bindings `EXCHANGE_LEDGERS`, `EXCHANGE_PROVIDERS`, `EXCHANGE_DIRECTORY`; migration `{ "tag": "jaco-exchange-v1", "new_sqlite_classes": [the three] }`; var `EXCHANGE_ENABLED: "0"`; comment listing the secrets `EXCHANGE_SIGNING_KEY`, `EXCHANGE_INVITES`, `JACO_SKYFIRE_API_KEY`, `JACO_SKYFIRE_SERVICE_ID`)
- Test: `tests/nova/agent-exchange.test.mjs` (fake `storage` and WebSocket classes in the style of `tests/nova/jaco-link-saas.test.mjs`)

**Interfaces:**
- Consumes: Task 1 protocol, Task 2 `verifyPayToken`, `chargeToken`.
- Produces:
  - Ledger storage keys: `offer:<offerId>` → `{offerId, customerSub, requestId, cardHash, agentId, priceUsd, feeUsd, deadline, state, resultHash, passTokenHash, jobTokenHash, createdAt}`; `request:<requestId>` → offerId; `fee:<offerId>` → `{chargeId, amountUsd, chargedAt}`. States: `ROUTED → ACCEPTED|DECLINED|PROVIDER_OFFLINE|EXPIRED → DELIVERED → SETTLED`, or `OUTCOME_UNKNOWN`. Pass/job tokens kept only in memory-free form: the raw tokens are stored under `tokens:<offerId>` until `SETTLED`/terminal, then deleted.
  - `exchange-ledger.mjs`: `createOffer(storage, input, {config, skyfire, now}) -> {offer, created}`, `applyDecision(storage, offerId, accept)`, `applyResult(storage, offerId, result) -> {resultHash}`, `deliveredAck(storage, offerId, {skyfire, config}) -> {state, feeChargeId}`, `markUnknown(storage, offerId)`.
  - DO HTTP (internal `https://internal/...`): Ledger `POST /offer`, `GET /offer/:id`, `POST /delivered/:id`, `POST /provider-event` (decision/result/closed); Provider `GET /ws` (upgrade), `POST /route-offer`, `POST /charge-permitted`, `POST /revoke`; Directory `POST /publish`, `POST /online`, `GET /cards`.
  - `signProviderToken(sub, agentId, secret)` / `verifyProviderToken(token, secret)` (HMAC, `aud:'jaco-exchange'`, exp 90 d) in `exchange-ledger.mjs`.
  - Directory cards: `{cardHash, card, priceUsd, feeUsd, online, jacoSignature}`, `jacoSignature` = base64url HMAC-SHA256(`EXCHANGE_SIGNING_KEY`, cardHash).

- [ ] **Step 1: Write failing tests** (fake storage, stub skyfire):
  - `provider offline ends PROVIDER_OFFLINE and charges nothing`
  - `customer not invited is refused` → `EXCHANGE_NOT_INVITED`
  - `pass token below fee or wrong seller is refused` → `PASS_TOKEN_INVALID`
  - `TOKEN_EXPIRES_BEFORE_DEADLINE` when either token expiry < deadline
  - `same requestId returns the same offer` (created:false, no second routing)
  - `decline charges nothing`
  - `delivery then ack charges the fee once` (charge stub called once with `passFeeUsd(price)`; provider DO receives `charge-permitted`)
  - `concurrent delivery acks charge once` (`Promise.all([ack, ack])` against one ledger instance → one charge)
  - `Skyfire charge failure leaves DELIVERED and a later ack charges once`
  - `socket closes after ACCEPTED → OUTCOME_UNKNOWN, no charge`
  - `provider reconnect keeps running offer` (second socket replaces first; `job_result` on new socket accepted once; old socket closed)
  - `revoked agent token is refused` and `cards of revoked agent are not listed`
  - `result body is not stored` (only `resultHash` in storage after relay)
  - `raw payment tokens are deleted after SETTLED`
  - `listed card carries a verifiable JACO signature`
- [ ] **Step 2: Run** `node --test tests/nova/agent-exchange.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement.** Single charge: in `deliveredAck`, inside `storage.transaction`, return early if `fee:<offerId>` exists, else write a `fee:<offerId>` reservation `{pending:true}`, then call Skyfire; on failure delete the reservation and keep `DELIVERED`. Durable Objects serialize requests to one instance, so two acks cannot both pass the check.
- [ ] **Step 4: Run** the test — Expected: PASS. Run `node --test tests/nova/jaco-link-saas.test.mjs tests/nova/jacocode-site.test.mjs` — Expected: still PASS.
- [ ] **Step 5: Commit** `feat(exchange): ledger, provider and directory Durable Objects with single fee charge on delivery`.

### Task 4: Exchange routes, provider pairing page and worker wiring

**Files:**
- Create: `site/jacocode.com/exchange.mjs` (`handleExchange(request, env, url)`), `site/jacocode.com/public/link/provider.html`, `site/jacocode.com/public/link/provider.js`
- Modify: `site/jacocode.com/worker.mjs` (route `/exchange/*` before assets, `no-store`; `/health` adds `exchange: "DISABLED"|"ENABLED"`), `site/jacocode.com/link.mjs` (export `verifyHostTicket(token, secret)` = existing `checkTicket`, no behaviour change), `site/jacocode.com/auth.mjs` (`safeAuthReturn` allows `/link/provider.html`)
- Test: `tests/nova/agent-exchange-routes.test.mjs`

**Interfaces:**
- Consumes: Task 3 objects, `verifySiteSession`, `verifyHostTicket`.
- Produces HTTP (JSON, `no-store`, origin-checked for browser POSTs):
  - `POST /exchange/v1/provider/start` → `{code, pollToken, approvalUrl, expiresIn:600}` (reuse the Link pairing DO pattern and per-IP quota 30)
  - `GET /exchange/v1/provider/poll?code=` (Bearer pollToken) → `{status:'PENDING'|'APPROVED', providerToken?, agentId?}`
  - `POST /exchange/v1/provider/claim {code}` (signed-in, invited, same-origin) → `{agentId}`
  - `GET /exchange/v1/cards` (Bearer Link host token) → directory cards
  - `POST /exchange/v1/offers`, `GET /exchange/v1/offers/:offerId`, `POST /exchange/v1/offers/:offerId/delivered` (Bearer Link host token; customer = token `sub`)
  - WS `/exchange/ws?role=provider` (Bearer provider token)

- [ ] **Step 1: Write failing tests:** `routes answer EXCHANGE_NOT_ENABLED (503) when flag off`; `missing secrets answer EXCHANGE_NOT_CONFIGURED (503)`; `host token for account A cannot read offer of account B` (404); `provider claim requires same-origin signed-in invited session`; `health reports exchange state`; `exchange responses carry no-store and the site security headers`.
- [ ] **Step 2: Run** `node --test tests/nova/agent-exchange-routes.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement**; `provider.html` mirrors `connect.html` (Swedish copy "Godkänn agenten", shows signed-in email and the code, posts `/exchange/v1/provider/claim`).
- [ ] **Step 4: Run** `node --test tests/nova/agent-exchange*.test.mjs tests/nova/jaco-link-saas.test.mjs tests/nova/jacocode-site.test.mjs tests/nova/jacocode-link-entry.test.mjs` — Expected: all PASS. Run `npx wrangler deploy --dry-run --config site/jacocode.com/wrangler.jsonc` — Expected: bundle builds, migration `jaco-exchange-v1` listed, no deploy.
- [ ] **Step 5: Commit** `feat(exchange): routes, provider pairing and worker wiring`.

### Task 5: Provider bridge CLI

**Files:**
- Create: `packages/jaco-agent-bridge/src/cli.mjs`, `src/credentials.mjs`, `src/agent-adapter.mjs`, `src/rules.mjs`, `src/runner.mjs`, `src/state.mjs`, `README.md`
- Test: `packages/jaco-agent-bridge/test/rules.test.mjs`, `test/credentials.test.mjs`, `test/runner.test.mjs`, `test/fixtures/echo-mcp-agent.mjs` (tiny MCP stdio server with one tool `echo`)

**Interfaces:**
- Consumes: Task 1 protocol, Task 2 `verifyPayToken`/`chargeToken`, Task 4 HTTP/WS.
- Produces:
  - CLI: `jaco-agent login [--origin https://jacocode.com]` (default `https://jacocode.com`), `jaco-agent connect (--mcp "<cmd>" | --http <http://127.0.0.1:port/path>) --price <usd> [--manual]`, `jaco-agent run`, `jaco-agent status`, `jaco-agent logout`.
  - `credentials.mjs`: `saveSecret(name, value)`, `loadSecret(name)`, `deleteSecret(name)`; backends: Windows DPAPI via PowerShell `ProtectedData` (CurrentUser), macOS `security` keychain, Linux `secret-tool`; fallback file `~/.jaco-agent/secrets.json` with mode `0600` and a printed warning. Secrets never logged or printed.
  - `rules.mjs`: `defaultRules() -> {mode:'auto', dailyLimit:20, concurrency:1}`; `decideOffer(offer, card, rules, state) -> {accept:boolean, reason}` reasons `PRICE_MISMATCH`, `DAILY_LIMIT`, `BUSY`, `MANUAL_DECLINED`, `ACCEPTED`.
  - `agent-adapter.mjs`: `createMcpAdapter(command)` / `createHttpAdapter(url)` → `{describe() -> {tools}, run(task) -> {ok, output}}`; HTTP adapter accepts only loopback URLs.
  - `state.mjs`: durable `~/.jaco-agent/jobs.json` of offer states (`ACCEPTED`, `DONE`), written atomically.
  - Seller Skyfire key read with `loadSecret('skyfire-seller-key')`; set via `jaco-agent connect` prompt.

- [ ] **Step 1: Write failing tests:**
  - rules: `price mismatch declines`, `21st offer of the day declines`, `second concurrent offer declines`, `manual mode asks via injected prompt`.
  - credentials: `fallback file is created with 0600 and never contains other names' values` (POSIX only; skip on win32), `secrets are not printed` (capture stdout of `status`).
  - runner (fake WS + echo agent): `accepted offer runs once and sends job_result with receipt`; `charge_permitted triggers chargeToken with the job token`; `restart does not rerun an accepted offer` (state file has `ACCEPTED`, runner restarts → sends `job_result {ok:false, output:'OUTCOME_UNKNOWN'}`, agent not called).
- [ ] **Step 2: Run** `node --test packages/jaco-agent-bridge/test/` — Expected: FAIL.
- [ ] **Step 3: Implement**; card draft = agent tools → skills; developer supplies name, description, price; publish over WS `provider_hello` after card validation.
- [ ] **Step 4: Run** the bridge tests — Expected: PASS. Manual check: `node packages/jaco-agent-bridge/src/cli.mjs --help` prints the five commands.
- [ ] **Step 5: Commit** `feat(bridge): jaco-agent CLI with pre-set acceptance rules`.

### Task 6: Exchange budget in the existing mandate store

**Files:**
- Modify: `runtime/src/server/autonomy/autonomyMandate.ts` (add exchange budget; FINANCIAL stays `REVIEW` for everything else)
- Test: `runtime/src/server/autonomy/autonomyMandate.exchange.test.ts` (or the runtime's existing test location/runner for this file — use the same runner as its current tests)

**Interfaces:**
- Produces on `AutonomyMandateStore`:
  - `setExchangeBudget({perJobUsd=5, perDayUsd=20, perMonthUsd=100}, actor) -> ExchangeBudget` (explicit operator action; records `confirmedAt`, `confirmedBy`)
  - `revokeExchangeBudget(actor)`
  - `evaluateExchangeSpend(amountUsd, nowMs) -> {allowed:boolean, reason:'OK'|'EXCHANGE_BUDGET_NOT_SET'|'EXCHANGE_BUDGET_EXCEEDED'}`
  - `recordExchangeSpend(offerId, amountUsd, nowMs) -> {recorded:boolean}` (idempotent per offerId)

- [ ] **Step 1: Write failing tests:** `no budget → EXCHANGE_BUDGET_NOT_SET`; `5.01 over per-job cap refused`; `day total 20 then 0.01 refused`; `month total 100 refused`; `budget windows reset at UTC boundaries` (23:59:59Z → 00:00:00Z next day allows again); `same offerId recorded twice counts once`; `evaluate(id,'FINANCIAL',…) still REVIEW with a budget set`; `budget survives store reload from disk`.
- [ ] **Step 2: Run** the test — Expected: FAIL.
- [ ] **Step 3: Implement**; persist inside the same mandates file under `exchangeBudget` and `exchangeSpend` (last 400 days pruned).
- [ ] **Step 4: Run** the test plus the existing mandate tests — Expected: PASS.
- [ ] **Step 5: Commit** `feat(runtime): explicit exchange budget in the mandate store`.

### Task 7: Aura exchange client, tools and one-screen setup

**Files:**
- Create: `runtime/src/server/connected/exchangeClient.mjs`, `runtime/src/server/connected/skyfireBuyer.mjs`
- Modify: `runtime/server.ts` (local-only routes), `runtime/gateway/src/tool-registry.mjs` + `tool-handlers.mjs` + `runtime/gateway/src/jaco-client.mjs` (tools `jaco_exchange_agents`, `jaco_exchange_hire`), `runtime/src/components/DevicesView.tsx` (Agent Exchange panel)
- Test: `runtime/src/server/connected/exchangeClient.test.mjs`, `runtime/gateway/test/mcp-runtime.test.mjs` (tool list)

**Interfaces:**
- Consumes: Task 4 HTTP, Task 6 budget, Link host token/origin from `jacoLinkHost` (`status()` gives origin; token read through a new `jacoLink.authorizedFetch(path, init)` that adds the Bearer header without exposing the token), `A2ATrustRegistry.markOutcome`.
- Produces:
  - `skyfireBuyer.createPayToken({buyerApiKey, sellerServiceId, amountUsd, expiresAt, fetchImpl}) -> token` — exact endpoint and fields confirmed against docs.skyfire.xyz in **sandbox** before coding; buyer key read from the existing secret vault (`vault-get-secret`, name `skyfire-buyer-key`).
  - `createExchangeClient({linkFetch, mandates, trust, skyfire, now})` → `listAgents()`, `hire({cardHash, task, requestId, deadlineSeconds=900}) -> {state, output?, receipt?, feeUsd, priceUsd}`: budget check on `price + fee` → create pass + job tokens (expiry = deadline + 10 min) → `POST offers` → poll `GET offers/:id` every 2 s until terminal or deadline → on `DELIVERED` `POST delivered` → `recordExchangeSpend` → trust outcome. Lost connection → returns `OUTCOME_UNKNOWN` and stores the requestId for resume.
  - Local routes (`requireLocalUiSameOrigin`): `GET/POST /api/aura/exchange/budget`, `GET /api/aura/exchange/agents`, `POST /api/aura/exchange/hire`.
  - DevicesView panel: budget fields prefilled 5 / 20 / 100, one "Aktivera Agent Exchange" button (calls `setExchangeBudget`), Skyfire buyer key field stored via the existing secret store, revoke button.

- [ ] **Step 1: Write failing tests:** `over budget never creates tokens or offers`; `delivered job acks once and records spend once`; `OUTCOME_UNKNOWN does not resubmit and resumes by requestId`; `token expiry exceeds deadline`; `tool list contains jaco_exchange_agents and jaco_exchange_hire`.
- [ ] **Step 2: Run** `node --test runtime/src/server/connected/exchangeClient.test.mjs runtime/gateway/test/mcp-runtime.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the tests, then `npm --prefix runtime run typecheck` (or the runtime's existing TS check) and the production build — Expected: PASS.
- [ ] **Step 5: Commit** `feat(aura): hire exchange agents within the pre-set budget`.

### Task 8: Secret hygiene, docs and sandbox acceptance

**Files:**
- Modify: `.github/workflows/secret-scan.yml` (confirm it scans all tracked paths; add the new paths explicitly if it uses an allowlist)
- Modify: `site/jacocode.com/README.md` (exchange: var `EXCHANGE_ENABLED`, optional vars `EXCHANGE_FEE_*`; secrets `EXCHANGE_SIGNING_KEY`, `EXCHANGE_INVITES`, `JACO_SKYFIRE_API_KEY`, `JACO_SKYFIRE_SERVICE_ID` set with `wrangler secret put` — names only)
- Create: `scripts/exchange-sandbox-e2e.mjs` (not in CI; requires `SKYFIRE_ENV=sandbox` and sandbox keys from the environment)
- Create: `docs/architecture/agent-exchange.md` (short; links the OpenSpec design)

- [ ] **Step 1:** Run the repository secret scan locally on the branch (the same command the workflow runs) — Expected: no findings.
- [ ] **Step 2:** Write `exchange-sandbox-e2e.mjs`: starts the Worker locally with `npx wrangler dev --config site/jacocode.com/wrangler.jsonc --var EXCHANGE_ENABLED:1 --var LINK_ENABLED:1` (local secrets from a git-ignored `.dev.vars`), the echo agent through the bridge, and a fake customer runtime; hires once at USD 0.50; asserts states `ROUTED → ACCEPTED → DELIVERED → SETTLED`, one fee charge of 0.05 and one job charge of 0.50 in Skyfire sandbox.
- [ ] **Step 3: Run** it with sandbox keys — Expected: exit 0 and printed charge ids. Record the command, revision and output in the PR (sandbox, not production).
- [ ] **Step 4:** Run all affected gates: all `tests/nova/agent-exchange*`, Link and site tests, bridge tests, runtime tests/typecheck/build, `node --test tests/nova/skyfire-seller.test.mjs`.
- [ ] **Step 5: Commit** `docs(exchange): configuration, architecture note and sandbox acceptance`.

## Not in this plan (needs the operator, not code)

- Setting the Worker secrets with `wrangler secret put` and switching `EXCHANGE_ENABLED` to `"1"` for the beta (deploy only through the JACO Lite release workflow).
- Registering JACO as a Skyfire seller service and confirming Skyfire's real seller fees.
- Live (non-sandbox) payment test and inviting the first developers and customers.
