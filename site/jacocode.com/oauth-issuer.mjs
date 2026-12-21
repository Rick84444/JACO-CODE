/**
 * MCP OAuth 2.1 issuer for jacocode.com.
 *
 * Implements RFC 9728 (OAuth Protected Resource Metadata), RFC 7591 (Dynamic Client Registration),
 * OAuth 2.1 with PKCE (S256), refresh tokens, revocation, personal access tokens, and a browser
 * consent flow with Swedish/English localisation.
 *
 * Known first-party clients (knownClient) bypass dynamic registration.  Dynamic registrations are
 * sealed into the client_id itself so the issuer is stateless for client metadata.
 *
 * Secrets (signing key, session secret) are injected by the caller; this module never reads env
 * bindings directly.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();

const SUB = /^[A-Za-z0-9_-]{1,160}$/;
const GRANT = /^[A-Za-z0-9_-]{22,43}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
const REQUEST_COOKIE = "__Host-jaco_mcp_request";
const REQUEST_SECONDS = 600;

// --- encoding helpers ---

const b64u = (b) =>
  btoa(String.fromCharCode(...new Uint8Array(b)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const unb64 = (s) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const random = (n) => b64u(crypto.getRandomValues(new Uint8Array(n)));

export const sha = async (text) => b64u(await crypto.subtle.digest("SHA-256", enc.encode(text)));

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// --- scopes ---

export const SCOPES = Object.freeze({
  "jaco.read": {
    sv: "Se dina datorer, Auras status och planen på din Gameboard",
    en: "See your computers, Aura\u2019s status and the plan on your Gameboard",
  },
  "jaco.tools": {
    sv: "Läsa genom de MCP-kopplingar du själv delar på datorn, och läsa filer där om du öppnar datorverktyg",
    en: "Read through the MCP connections you share on the computer, and read files there if you open computer tools",
  },
  "jaco.write": {
    sv: "Ändra och ta bort genom de MCP-kopplingar som du har gett full access på datorn, och föreslå filändringar där som du godkänner först",
    en: "Change and delete through the MCP connections you gave full access on the computer, and propose file changes there that you approve first",
  },
  "jaco.goal": {
    sv: "Ge Aura nya mål. Aura kan börja arbeta på datorn enligt dina befintliga regler",
    en: "Give Aura new goals. Aura may start working on the computer under your existing rules",
  },
  "jaco.memory": {
    sv: "Läsa och skriva det gemensamma minnet som dina chattar delar, och kommentera planen",
    en: "Read and write the shared memory your chats use, and comment on the plan",
  },
});

const ALL_SCOPES = Object.keys(SCOPES);

// --- redirect URI validation ---

/** Returns true when `uri` is an HTTP loopback address with one of the given paths. */
export function loopback(uri, paths) {
  try {
    const u = new URL(uri);
    return (
      u.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname) &&
      paths.includes(u.pathname) &&
      !u.search &&
      !u.hash &&
      !u.username &&
      !u.password
    );
  } catch {
    return false;
  }
}

/** Well-known first-party clients with fixed client_id metadata URLs. */
export function knownClient(clientId) {
  const app =
    /^https:\/\/chatgpt\.com\/oauth\/(?:([A-Za-z0-9_-]{1,120})\/)?client\.json$/.exec(
      String(clientId || ""),
    );
  if (app)
    return {
      name: "ChatGPT",
      redirect: (uri) =>
        uri === "https://chatgpt.com/connector_platform_oauth_redirect" ||
        Boolean(app[1] && uri === `https://chatgpt.com/connector/oauth/${app[1]}`),
    };
  if (clientId === "https://claude.ai/oauth/mcp-oauth-client-metadata")
    return { name: "Claude", redirect: (uri) => uri === "https://claude.ai/api/mcp/auth_callback" };
  if (clientId === "https://claude.ai/oauth/claude-code-client-metadata")
    return { name: "Claude Code", redirect: (uri) => loopback(uri, ["/callback"]) };
  if (clientId === "https://vscode.dev/oauth/client-metadata.json")
    return {
      name: "VS Code",
      redirect: (uri) => uri === "https://vscode.dev/redirect" || loopback(uri, ["/"]),
    };
  return null;
}

const DCR_PREFIX = "dcr_";

/**
 * Validates a redirect URI for dynamic client registration.
 * Returns the client label (e.g. "Claude", "Local app") or null if the URI is not allowed.
 */
export function registrable(uri) {
  try {
    const u = new URL(uri);
    if (u.search || u.hash || u.username || u.password) return null;

    // Allow HTTP loopback for desktop apps (VS Code, Claude Code, etc.)
    if (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname))
      return "Local app";

    if (u.protocol !== "https:" || u.port) return null;

    if (
      u.hostname === "chatgpt.com" &&
      (u.pathname === "/connector_platform_oauth_redirect" ||
        /^\/connector\/oauth\/[A-Za-z0-9_-]{1,120}$/.test(u.pathname))
    )
      return "ChatGPT";
    if (
      u.hostname === "chat.openai.com" &&
      /^\/aip\/[A-Za-z0-9_-]{1,120}\/oauth\/callback$/.test(u.pathname)
    )
      return "ChatGPT";
    if (u.hostname === "claude.ai" && u.pathname === "/api/mcp/auth_callback") return "Claude";
    if (u.hostname === "agent.meta.ai" && u.pathname === "/api/hatch/oauth/callback")
      return "Muse";
    if (u.hostname === "vscode.dev" && u.pathname === "/redirect") return "VS Code";
    if (
      [
        "oauth-redirect.googleusercontent.com",
        "oauth-redirect-sandbox.googleusercontent.com",
        "oauth-redirect-test.googleusercontent.com",
      ].includes(u.hostname) &&
      /^\/r\/[A-Za-z0-9_-]{1,120}$/.test(u.pathname)
    )
      return "Gemini";
    if (
      ["vertexaisearch.cloud.google.com", "gemini.google.com"].includes(u.hostname) &&
      u.pathname === "/oauth-redirect"
    )
      return "Gemini";
  } catch {
    // malformed URI
  }
  return null;
}

// --- sealed tokens ---

async function sealKey(secret) {
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: enc.encode("jaco-mcp-oauth/v1") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function seal(secret, kind, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: enc.encode(kind) },
      await sealKey(secret),
      enc.encode(JSON.stringify(value)),
    ),
  );
  const out = new Uint8Array(12 + body.length);
  out.set(iv);
  out.set(body, 12);
  return b64u(out);
}

async function unseal(secret, kind, text) {
  try {
    if (typeof text !== "string" || text.length > 4096) return null;
    const raw = unb64(text);
    return JSON.parse(
      dec.decode(
        await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode(kind) },
          await sealKey(secret),
          raw.slice(12),
        ),
      ),
    );
  } catch {
    return null;
  }
}

// --- response helpers ---

const json = (body, status = 200, headers = {}) =>
  Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });

const cookieValue = (request, name) =>
  (request.headers.get("cookie") || "")
    .split(/;\s*/)
    .map((c) => c.split(/=(.*)/s))
    .find(([k]) => k === name)?.[1] || "";

const requestCookie = (value) =>
  `${REQUEST_COOKIE}=${value}; Path=/; Max-Age=${value ? REQUEST_SECONDS : 0}; HttpOnly; Secure; SameSite=Lax`;

// --- consent page ---

const STYLE =
  "body{margin:0;background:#101114;color:#eceef2;font:16px/1.5 system-ui,sans-serif}" +
  "main{box-sizing:border-box;max-width:34rem;margin:0 auto;padding:3rem 1.25rem}" +
  "h1{font-size:1.5rem;line-height:1.25}p,li{color:#c3c7d0}a{color:#9cc2ff}" +
  "label{display:flex;gap:.7rem;align-items:flex-start;padding:.7rem 0;border-top:1px solid #2b2e36}" +
  "input{width:1.15rem;height:1.15rem;margin:.2rem 0 0;flex:none}" +
  ".row{display:flex;gap:.75rem;flex-wrap:wrap;margin-top:1.5rem}" +
  "button{font:inherit;padding:.7rem 1.3rem;border-radius:.5rem;border:1px solid #5b6170;background:transparent;color:#eceef2;cursor:pointer}" +
  "button.go{background:#eceef2;border-color:#eceef2;color:#101114;font-weight:600}" +
  ":focus-visible{outline:3px solid #9cc2ff;outline-offset:2px}small{color:#9aa0ac}";

const language = (request) =>
  /^\s*sv\b/i.test(request.headers.get("accept-language") || "") ? "sv" : "en";

async function page(lang, title, body, { status = 200, cookie } = {}) {
  const hash = btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(STYLE))),
    ),
  );
  const headers = new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy": `default-src 'none'; style-src 'sha256-${hash}'; base-uri 'none'; frame-ancestors 'none'`,
    "referrer-policy": "same-origin",
  });
  if (cookie !== undefined) headers.append("set-cookie", requestCookie(cookie));
  return new Response(
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">` +
      `<meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="robots" content="noindex"><title>${esc(title)}</title>` +
      `<style>${STYLE}</style></head><body><main><h1>${esc(title)}</h1>${body}</main></body></html>`,
    { status, headers },
  );
}

// --- form / client helpers ---

function single(params) {
  const out = {};
  for (const [k, v] of params) {
    if (Object.hasOwn(out, k)) return null;
    out[k] = v;
  }
  return out;
}

function withBasicClient(request, q) {
  const m = /^Basic ([A-Za-z0-9+/=]{1,6000})$/.exec(request.headers.get("authorization") || "");
  if (!m || q.client_id !== undefined) return q;
  try {
    const id = decodeURIComponent(atob(m[1]).split(":")[0]);
    return id ? { ...q, client_id: id } : q;
  } catch {
    return q;
  }
}

async function form(request, limit = 8192) {
  if (
    (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() !==
    "application/x-www-form-urlencoded"
  )
    return null;
  if (Number(request.headers.get("content-length") || 0) > limit) return null;
  const text = await request.text();
  return text.length > limit ? null : new URLSearchParams(text);
}

// --- main factory ---

/**
 * Creates an MCP OAuth issuer bound to a specific origin and secret.
 *
 * @param {object} opts
 * @param {string} opts.origin           - e.g. "https://jacocode.com"
 * @param {string} opts.secret           - signing/sealing key
 * @param {string} opts.sessionSecret    - site session verification key
 * @param {function} opts.admits         - (session) => boolean — is this user allowed?
 * @param {function} opts.member         - () => Promise<string> — current member identifier
 * @param {function} opts.grants         - (sub) => grant store for user
 * @param {function} [opts.termsAccepted] - (sub) => Promise<boolean>
 * @param {function} [opts.allow]         - rate limiter
 * @param {function} [opts.isOwner]       - (session) => boolean
 */
export function createIssuer({
  origin,
  secret,
  sessionSecret,
  admits,
  member,
  grants,
  termsAccepted = async () => false,
  allow = async () => true,
  isOwner = () => false,
}) {
  const resource = origin + "/mcp";

  async function clientFor(clientId) {
    const known = knownClient(clientId);
    if (known || !String(clientId || "").startsWith(DCR_PREFIX)) return known;
    const held = await unseal(secret, "client", String(clientId).slice(DCR_PREFIX.length));
    if (!held || !Array.isArray(held.r) || !held.r.length || !registrable(held.r[0])) return null;
    return { name: held.n, redirect: (uri) => held.r.includes(uri) };
  }

  async function register(request) {
    const fail = (error, description) => json({ error, error_description: description }, 400);
    if (
      (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() !==
      "application/json"
    )
      return fail("invalid_client_metadata", "JSON body required");
    if (Number(request.headers.get("content-length") || 0) > 4096)
      return fail("invalid_client_metadata", "Body too large");
    const text = await request.text();
    let body;
    try {
      body = text.length > 4096 ? null : JSON.parse(text);
    } catch {
      body = null;
    }
    if (!body || typeof body !== "object" || Array.isArray(body))
      return fail("invalid_client_metadata", "Invalid JSON");
    const uris = body.redirect_uris;
    if (
      !Array.isArray(uris) ||
      !uris.length ||
      uris.length > 10 ||
      !uris.every((u) => typeof u === "string" && u.length <= 300)
    )
      return fail("invalid_redirect_uri", "redirect_uris must list 1 to 10 addresses");
    const names = new Set(uris.map(registrable));
    if (names.has(null) || names.size !== 1)
      return fail(
        "invalid_redirect_uri",
        "Unsupported redirect address: " +
          String(uris.find((u) => !registrable(u)) ?? uris[0])
            .replace(/[^\x21-\x7e]/g, "?")
            .slice(0, 120),
      );
    if (
      body.token_endpoint_auth_method !== undefined &&
      !["none", "client_secret_post", "client_secret_basic"].includes(
        body.token_endpoint_auth_method,
      )
    )
      return fail("invalid_client_metadata", "Unsupported token_endpoint_auth_method");
    const name = [...names][0],
      redirects = [...new Set(uris)];
    const sealed = await seal(secret, "client", { r: redirects, n: name });
    if (sealed.length > 4000)
      return fail("invalid_redirect_uri", "Too many or too long redirect addresses");
    return json(
      {
        client_id: DCR_PREFIX + sealed,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: name,
        redirect_uris: redirects,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        scope: ALL_SCOPES.join(" "),
      },
      201,
    );
  }

  const oauthError = (error, status = 400) => json({ error }, status);

  const mint = async (kind, sub, grant) => {
    const value = random(32);
    return { token: `${await seal(secret, kind, { s: sub, g: grant })}.${value}`, hash: await sha(value) };
  };

  async function open(kind, token) {
    const [route, value, rest] = String(token || "").split(".");
    if (rest !== undefined || !SECRET.test(value || "")) return null;
    const r = await unseal(secret, kind, route);
    return r && SUB.test(String(r.s || "")) && GRANT.test(String(r.g || ""))
      ? { sub: r.s, grant: r.g, hash: await sha(value) }
      : null;
  }

  const metadata = () =>
    json(
      {
        issuer: origin,
        authorization_endpoint: origin + "/oauth/authorize",
        token_endpoint: origin + "/oauth/token",
        registration_endpoint: origin + "/oauth/register",
        revocation_endpoint: origin + "/oauth/revoke",
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint_auth_methods_supported: ["none"],
        scopes_supported: ALL_SCOPES,
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: true,
        service_documentation: origin + "/connect",
      },
      200,
      { "access-control-allow-origin": "*" },
    );

  const back = (uri, values) => {
    const u = new URL(uri);
    for (const [k, v] of Object.entries(values)) if (v) u.searchParams.set(k, v);
    u.searchParams.set("iss", origin);
    return new Response(null, {
      status: 302,
      headers: {
        location: u.href,
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "set-cookie": requestCookie(""),
      },
    });
  };

  async function readRequest(lang, params) {
    const bad = async (sv, en) => ({
      response: await page(
        lang,
        lang === "sv" ? "Anslutningen kan inte startas" : "This connection cannot start",
        `<p>${esc(lang === "sv" ? sv : en)}</p><p><a href="/connect">jacocode.com/connect</a></p>`,
        { status: 400 },
      ),
    });
    const q = single(params);
    if (!q) return bad("Assistenten skickade en ogiltig begäran.", "The assistant sent an invalid request.");
    const client = await clientFor(q.client_id);
    if (!client)
      return bad(
        "Assistenten stöds inte ännu. ChatGPT, Claude, Claude Code, VS Code, Gemini och Muse stöds.",
        "This assistant is not supported yet. ChatGPT, Claude, Claude Code, VS Code, Gemini and Muse are supported.",
      );
    if (!client.redirect(q.redirect_uri))
      return bad("Assistentens returadress stämmer inte.", "The assistant\u2019s return address does not match.");
    const refuse = (error) => ({
      response: back(q.redirect_uri, { error, state: String(q.state || "").slice(0, 1024) }),
    });
    if (q.response_type !== "code") return refuse("unsupported_response_type");
    if (
      q.code_challenge_method !== "S256" ||
      !SECRET.test(q.code_challenge || "") ||
      String(q.state || "").length > 1024
    )
      return refuse("invalid_request");
    if (q.resource !== resource && !(q.resource === undefined && String(q.client_id).startsWith(DCR_PREFIX)))
      return refuse("invalid_target");
    const asked = String(q.scope || "")
      .split(/\s+/)
      .filter((s) => ALL_SCOPES.includes(s));
    return {
      request: {
        c: q.client_id,
        r: q.redirect_uri,
        h: q.code_challenge,
        t: q.state || "",
        p: ALL_SCOPES.filter((s) => s === "jaco.read" || asked.includes(s)),
      },
    };
  }

  const requestFor = (q) => seal(secret, "request", { q, e: Date.now() + REQUEST_SECONDS * 1000 });

  const termsRedirect = (cookie) =>
    new Response(null, {
      status: 303,
      headers: {
        location: "/link/terms.html?next=" + encodeURIComponent("/oauth/authorize?resume=1"),
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "set-cookie": requestCookie(cookie),
      },
    });

  async function authorize(request, url) {
    const lang = language(request), sv = lang === "sv";
    let pending;
    if (url.search === "?resume=1") {
      const held = await unseal(secret, "request", cookieValue(request, REQUEST_COOKIE));
      if (!held || held.e < Date.now())
        return page(
          lang,
          sv ? "Inloggningen tog för lång tid" : "The sign-in took too long",
          `<p>${sv ? "Gå tillbaka till assistenten och anslut igen." : "Go back to the assistant and connect again."}</p>`,
          { status: 400, cookie: "" },
        );
      pending = held.q;
    } else {
      const read = await readRequest(lang, url.searchParams);
      if (read.response) return read.response;
      pending = read.request;
    }
    const cookie = await requestFor(pending);
    const login = "/auth/google?next=" + encodeURIComponent("/oauth/authorize?resume=1");
    const session = await verifySiteSession(request, sessionSecret);
    if (!session)
      return new Response(null, {
        status: 302,
        headers: { location: login, "cache-control": "no-store", "set-cookie": requestCookie(cookie) },
      });
    const account = `${sv ? "Inloggad som" : "Signed in as"} <strong>${esc(session.email)}</strong>. <a href="${esc(login)}">${sv ? "Byt konto" : "Switch account"}</a>`;
    if (!SUB.test(session.sub) || !admits(session))
      return page(
        lang,
        sv ? "Kontot har inte tillgång än" : "This account does not have access yet",
        `<p>${sv ? "JACO Cloud är i privat förhandsversion." : "JACO Cloud is in private preview."}</p><p>${account}</p>`,
        { status: 403, cookie },
      );
    if (!(await termsAccepted(session.sub))) return termsRedirect(cookie);
    const client = await clientFor(pending.c);
    const consent = await seal(secret, "consent", {
      q: pending,
      s: session.sub,
      g: random(24),
      e: Date.now() + REQUEST_SECONDS * 1000,
    });
    const boxes = pending.p
      .map(
        (s) =>
          `<label><input type="checkbox" name="scope" value="${esc(s)}"${s === "jaco.read" ? " checked disabled" : ""}><span>${esc(SCOPES[s][lang])}</span></label>`,
      )
      .join("");
    const permissionHelp = sv
      ? "Grundåtkomst visar datorer, status och plan. Övriga behörigheter är av från början och aktiveras var för sig. Lokala mandat och godkännanden gäller fortfarande."
      : "Base access is limited to computers, status and plan. Other permissions are off by default and enabled individually. Local mandates and approvals still apply.";
    const local = pending.r.startsWith("http:")
      ? `<p>${sv ? "Svaret skickas till en app på den här datorn. Fortsätt bara om du själv startade anslutningen." : "The answer goes to an app on this computer. Continue only if you started this connection yourself."}</p>`
      : "";
    const privacy = sv
      ? `Frågor och svar passerar jacocode.com och ${client.name}. Du kan ta bort åtkomsten på`
      : `Questions and answers pass through jacocode.com and ${client.name}. You can remove access at`;
    return page(
      lang,
      sv ? `Låt ${client.name} nå ditt JACO` : `Let ${client.name} reach your JACO`,
      `<p>${account}</p>${local}<p>${permissionHelp}</p>` +
        `<form method="post" action="/oauth/authorize"><input type="hidden" name="consent" value="${esc(consent)}">` +
        `${boxes}<div class="row"><button class="go" name="decision" value="allow">${sv ? "Tillåt" : "Allow"}</button>` +
        `<button name="decision" value="deny">${sv ? "Avbryt" : "Cancel"}</button></div></form>` +
        `<p><small>${privacy} <a href="/connect">jacocode.com/connect</a>.</small></p>`,
      { cookie },
    );
  }

  async function decide(request) {
    const lang = language(request), sv = lang === "sv";
    const again = () =>
      page(
        lang,
        sv ? "Godkännandet gäller inte längre" : "This approval is no longer valid",
        `<p>${sv ? "Gå tillbaka till assistenten och anslut igen." : "Go back to the assistant and connect again."}</p>`,
        { status: 400, cookie: "" },
      );
    if (request.headers.get("origin") !== origin) return json({ error: "ORIGIN_DENIED" }, 403);
    const fields = await form(request);
    const held = fields && (await unseal(secret, "consent", fields.get("consent")));
    const session = await verifySiteSession(request, sessionSecret);
    if (!held || held.e < Date.now() || !session || session.sub !== held.s || !admits(session))
      return again();
    const q = held.q;
    if (fields.get("decision") !== "allow")
      return back(q.r, { error: "access_denied", state: q.t });
    if (!(await termsAccepted(session.sub))) return termsRedirect(await requestFor(q));
    if (!(await allow("mcp-consent:" + (await sha(session.sub)), 30)))
      return back(q.r, { error: "temporarily_unavailable", state: q.t });
    const ticked = fields.getAll("scope");
    const code = await mint("code", session.sub, held.g);
    const issued = await grants(session.sub).issue({
      id: held.g,
      codeHash: code.hash,
      challenge: q.h,
      clientId: q.c,
      clientName: (await clientFor(q.c)).name,
      redirectUri: q.r,
      scopes: q.p.filter((s) => s === "jaco.read" || ticked.includes(s)),
      member: await member(),
      exempt: isOwner(session) === true,
    });
    return issued ? back(q.r, { code: code.token, state: q.t }) : again();
  }

  async function tokenEndpoint(request) {
    const raw = await form(request),
      q = raw && single(raw) && withBasicClient(request, single(raw));
    if (!q) return oauthError("invalid_request");
    if (q.resource !== undefined && q.resource !== resource) return oauthError("invalid_target");
    if (!(await clientFor(q.client_id))) return oauthError("invalid_client", 401);
    const code = q.grant_type === "authorization_code";
    if (!code && q.grant_type !== "refresh_token") return oauthError("unsupported_grant_type");
    const held = await open(code ? "code" : "refresh", code ? q.code : q.refresh_token);
    if (!held || (code && !/^[A-Za-z0-9._~-]{43,128}$/.test(q.code_verifier || "")))
      return oauthError("invalid_grant");
    if (code && !(await termsAccepted(held.sub))) return oauthError("invalid_grant");
    const access = await mint("access", held.sub, held.grant),
      refresh = await mint("refresh", held.sub, held.grant);
    const common = {
      id: held.grant,
      clientId: q.client_id,
      access: access.hash,
      refresh: refresh.hash,
      member: await member(),
    };
    const store = grants(held.sub);
    const result = code
      ? await store.redeem({
          ...common,
          codeHash: held.hash,
          challenge: await sha(q.code_verifier),
          redirectUri: q.redirect_uri,
        })
      : await store.refresh({ ...common, refreshHash: held.hash });
    if (!result) return oauthError("invalid_grant");
    return json({
      access_token: access.token,
      token_type: "Bearer",
      expires_in: Math.max(1, result.expiresAt - Math.floor(Date.now() / 1000)),
      refresh_token: refresh.token,
      scope: result.scopes.join(" "),
    });
  }

  async function revoke(request) {
    const raw = await form(request),
      q = raw && single(raw) && withBasicClient(request, single(raw));
    if (!q) return oauthError("invalid_request");
    if (!(await clientFor(q.client_id))) return oauthError("invalid_client", 401);
    const held = (await open("refresh", q.token)) || (await open("access", q.token));
    if (held) await grants(held.sub).revokeToken({ id: held.grant, hash: held.hash, clientId: q.client_id });
    return new Response(null, { status: 200, headers: { "cache-control": "no-store" } });
  }

  return {
    async handle(request, url) {
      const path = url.pathname, method = request.method;
      if (path === "/oauth/register" && method === "OPTIONS")
        return new Response(null, { status: 204, headers: { allow: "POST, OPTIONS" } });
      const allowed =
        path === "/oauth/authorize"
          ? ["GET", "POST"]
          : path.startsWith("/.well-known/")
            ? ["GET"]
            : ["POST"];
      if (!allowed.includes(method))
        return json({ error: "METHOD_NOT_ALLOWED" }, 405, { allow: allowed.join(", ") });
      if (path === "/.well-known/oauth-authorization-server") return metadata();
      if (path === "/oauth/authorize") return method === "GET" ? authorize(request, url) : decide(request);
      if (path === "/oauth/register") return register(request);
      return path === "/oauth/token" ? tokenEndpoint(request) : revoke(request);
    },

    async personalToken(sub, { name, scopes }, session = null) {
      const label = typeof name === "string" ? name.trim() : "";
      const wanted = Array.isArray(scopes) ? ALL_SCOPES.filter((s) => scopes.includes(s)) : [];
      if (!SUB.test(sub) || label.length < 1 || label.length > 60 || !wanted.length) return null;
      const id = random(24),
        minted = await mint("pat", sub, id);
      if (
        !(await grants(sub).issueToken({
          id,
          hash: minted.hash,
          clientName: label,
          scopes: wanted.includes("jaco.read") ? wanted : ["jaco.read", ...wanted],
          member: await member(),
          exempt: isOwner(session) === true,
        }))
      )
        return null;
      return {
        token: "jpat_" + minted.token,
        name: label,
        scopes: wanted.includes("jaco.read") ? wanted : ["jaco.read", ...wanted],
        expiresInDays: 90,
      };
    },

    async verify(bearer) {
      const held = String(bearer || "").startsWith("jpat_")
        ? await open("pat", String(bearer).slice(5))
        : await open("access", bearer);
      const result =
        held && (await grants(held.sub).verify({ id: held.grant, accessHash: held.hash, member: await member() }));
      return result
        ? { sub: held.sub, grant: held.grant, scopes: result.scopes, expiresAt: result.expiresAt * 1000, exempt: result.exempt === true }
        : null;
    },
  };
}
