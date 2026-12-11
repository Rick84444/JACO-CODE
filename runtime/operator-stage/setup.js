// The structured start of JACO on the Operator Stage: five steps, each ticked from what the runtime reports.
// 1 start the API, 2 an AI brain (cloud key or local model), 3 fetch from the vault, 4 connect the provider,
// 5 activate everything. Uses only the endpoints the IDE already uses; no secret value is ever displayed or kept here.
import { setupSteps, suggestModel, plausibleKey, vaultRows } from '/setup-steps.mjs';

const sv = (navigator.language || '').toLowerCase().startsWith('sv');
const t = (swedish, english) => (sv ? swedish : english);
const $ = id => document.getElementById(id);

const TITLES = {
  api: t('Starta JACO', 'Start JACO'),
  brain: t('AI-hjärna: moln eller lokal', 'AI brain: cloud or local'),
  vault: t('Hämta från vault', 'Fetch from the vault'),
  provider: t('Koppla provider', 'Connect the provider'),
  activate: t('Aktivera hela systemet', 'Activate the whole system'),
};

// "Skip" is remembered in this browser, so a finished setup does not reopen on every visit.
function remembered(key) { try { return localStorage.getItem(key); } catch { return null; } }
function remember(key, value) { try { localStorage.setItem(key, value); } catch { /* private window: asked again next time */ } }

const state = { report: null, error: '', vault: null, providers: [], catalog: [], skippedVault: remembered('jaco.setup.skipVault') === '1', busy: '', message: '', open: false, view: null, local: false, plan: null };

const get = (url, ms = 30000) => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(ms) }).then(r => r.json()).catch(() => null);
const post = async (url, body, ms = 45000) => {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(ms) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data.success !== false, status: res.status, data };
};

export async function refresh() {
  // A slow computer can need a minute to answer: that is "checking", not "JACO is not running".
  state.checking = true; if (state.open) render();
  const [activation, windows, discovery, models, catalog, plan] = await Promise.all([
    get('/api/jaco/activation', 150000), get('/api/aura/workbench/vault/windows', 90000), get('/api/aura/workbench/vault/discovery', 90000),
    get('/api/aura/chat/models', 90000), get('/api/aura/workbench/providers/catalog', 90000), get(PLAN),
  ]);
  state.checking = false;
  state.plan = plan?.success ? plan : null;
  state.report = activation?.success ? activation.report : null;
  state.error = state.report ? '' : 'unreachable';
  state.vault = windows?.available ? { available: true, keys: windows.keys || [], fetched: windows.fetched || [], configured: (discovery?.configured || []).map(c => c.name) } : { available: false, keys: [], fetched: [], configured: [] };
  state.providers = Array.isArray(models?.providers) ? models.providers : [];
  state.catalog = (catalog?.providers || []).map(p => p.id);
  render();
  return setupSteps({ report: state.report, error: state.error, vault: state.vault, skippedVault: state.skippedVault, plan: state.plan });
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value; else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value !== false && value != null) node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) if (child != null && child !== false) node.append(child.nodeType ? child : document.createTextNode(String(child)));
  return node;
}
const button = (label, onclick, { primary = false, disabled = false } = {}) => el('button', { type: 'button', class: primary ? 'primary' : '', onclick, disabled }, label);

async function act(name, work) {
  if (state.busy) return;
  state.busy = name; state.message = ''; render();
  try { await work(); } catch (error) { state.message = String(error?.message || error); }
  state.busy = ''; await refresh();
  dispatchEvent(new Event('jaco:model-changed')); // the stage header shows which model answers
}

const explainKey = code => ({
  KEY_REJECTED: t('Tjänsten sa nej till nyckeln. Kontrollera att du kopierade hela nyckeln.', 'The service did not accept the key. Check that you copied all of it.'),
  UNREACHABLE: t('Ingen kontakt med tjänsten. Kontrollera internetanslutningen.', 'No contact with the service. Check your internet connection.'),
  AMBIGUOUS: t('Nyckeln passar flera tjänster. Välj tjänst i listan och försök igen.', 'The key fits several services. Pick the service in the list and try again.'),
  UNKNOWN_KEY: t('Nyckeln känns inte igen. Välj tjänst i listan och försök igen.', 'The key is not recognised. Pick the service in the list and try again.'),
}[code] || t('Något gick fel. Försök igen om en stund.', 'Something went wrong. Try again in a moment.'));

// --- The operator's ChatGPT plan ("Continue with ChatGPT") ---
const PLAN = '/api/aura/workbench/chatgpt-plan';
let planTimer = 0;
const planAction = async (name, body) => {
  const r = await post(`${PLAN}/${name}`, body, name === 'test' ? 180000 : 45000);
  if (!r.ok) throw new Error(t('ChatGPT svarade inte som väntat: ', 'ChatGPT did not respond as expected: ') + String(r.data.error || r.status));
  return r.data;
};
async function readPlan() { const r = await get(PLAN); state.plan = r?.success ? r : null; return state.plan; }
// While the operator signs in on OpenAI's page, wait for the result and then read the plan's models.
function watchSignIn() {
  clearTimeout(planTimer);
  planTimer = setTimeout(async () => {
    const plan = await readPlan();
    if (plan?.state === 'waiting') return watchSignIn();
    if (plan?.connected && !plan.models?.length) { try { state.plan = await planAction('models'); } catch (error) { state.message = String(error.message); } }
    render(); dispatchEvent(new Event('jaco:model-changed'));
  }, 2500);
}
function signIn() {
  // The window is opened by the click itself, or the browser blocks it.
  const popup = window.open('', '_blank');
  return act('chatgpt', async () => {
    try {
      const r = await planAction('login');
      const url = new URL(r.url);
      if (url.origin !== 'https://auth.openai.com') throw new Error('SIWC_URL_INVALID');
      if (popup) { popup.opener = null; popup.location.replace(url.href); } else state.signInUrl = url.href;
      state.message = t('Logga in hos OpenAI i fönstret som öppnades.', 'Sign in with OpenAI in the window that opened.');
      watchSignIn();
    } catch (error) { popup?.close(); throw error; }
  });
}
function planOption() {
  const plan = state.plan;
  const title = el('strong', {}, t('ChatGPT (ditt abonnemang)', 'ChatGPT (your plan)'));
  const about = el('p', {}, t('Ingen API-nyckel behövs. Det du skriver går till OpenAI och räknas mot din plan.', 'No API key needed. What you write goes to OpenAI and counts against your plan.'));
  if (!plan) return null;
  if (!plan.connected) return el('div', { class: 'setup-option' }, title, about,
    button(plan.state === 'expired' ? t('Logga in igen', 'Sign in again') : t('Fortsätt med ChatGPT', 'Continue with ChatGPT'), signIn, { primary: true, disabled: Boolean(state.busy) || plan.state === 'waiting' }),
    state.signInUrl && plan.state === 'waiting' ? el('p', {}, el('a', { href: state.signInUrl, target: '_blank', rel: 'noopener noreferrer' }, t('Öppna inloggningen', 'Open the sign-in'))) : null,
    plan.state === 'waiting' ? button(t('Avbryt', 'Cancel'), () => act('chatgpt', async () => { clearTimeout(planTimer); await planAction('disconnect'); })) : null);
  const model = el('select', { 'aria-label': t('ChatGPT-modell', 'ChatGPT model') }, ...(plan.models || []).map(m => el('option', { value: m.id, selected: m.id === plan.use?.model }, m.label)));
  return el('div', { class: 'setup-option' }, title, el('p', { class: 'held-mark' }, `${t('✓ Inloggad', '✓ Signed in')} ${plan.account || ''}`),
    plan.use?.enabled ? el('p', {}, `${t('Vald ChatGPT-modell', 'Selected ChatGPT model')}: ${plan.use.model}`) : about,
    el('p', {}, plan.verifiedAt ? t('Ett modellsvar har observerats.', 'A model response has been observed.') : t('Inloggning är inte ett verifierat modellsvar.', 'Sign-in is not a verified model response.')),
    el('p', {}, t('Bakgrundsanrop kräver separat godkännande i IDE.', 'Background requests require separate consent in the IDE.')),
    plan.models?.length ? el('div', { class: 'setup-row' }, model,
      button(t('Testa och välj ChatGPT (använder kvot)', 'Test and select ChatGPT (uses quota)'), () => {
        const selected = model.value;
        return act('chatgpt', async () => {
          const receipt = await planAction('test', { model: selected });
          if (receipt.model !== selected || !receipt.verifiedAt) throw new Error('SIWC_MODEL_RESULT_MISMATCH');
          const result = await planAction('use', { enabled: true, model: selected });
          if (!result.use?.enabled || result.use.model !== selected) throw new Error('SIWC_SELECTION_NOT_CONFIRMED');
          state.message = t('ChatGPT-modellen svarade och valdes.', 'ChatGPT model answered and was selected.');
        });
      }, { primary: true, disabled: Boolean(state.busy) }))
      : button(t('Hämta modeller', 'Discover models'), () => act('chatgpt', async () => { await planAction('models'); }), { disabled: Boolean(state.busy) }),
    button(t('Koppla från', 'Disconnect'), () => act('chatgpt', async () => { await planAction('disconnect'); }), { disabled: Boolean(state.busy) }));
}

// --- Step panels ---
function apiPanel() {
  return el('div', {}, el('p', {}, state.checking
    ? t('Kontrollerar att JACO svarar. På en upptagen dator kan det ta upp till en minut…', 'Checking that JACO answers. On a busy computer this can take up to a minute…')
    : state.error
      ? t('JACO svarar inte än. Starta det på datorn (kommandot "npm run jaco:start" eller programmet JACO) och kontrollera igen.', 'JACO does not answer yet. Start it on this computer (the command "npm run jaco:start", or the JACO app) and check again.')
      : t('Kontrollerar att JACO svarar…', 'Checking that JACO answers…')), button(t('Kontrollera igen', 'Check again'), () => act('api', async () => {}), { primary: true, disabled: Boolean(state.busy || state.checking) }));
}

// The key field and the service list live as long as the page: a status check redraws the panel while the
// operator is typing, and a new field would drop what was typed. The value is only ever in the field itself.
let keyFields = null;
function keyControls() {
  keyFields ??= {
    key: el('input', { type: 'password', autocomplete: 'off', placeholder: t('Klistra in din nyckel', 'Paste your key'), 'aria-label': t('API-nyckel', 'API key') }),
    which: el('select', { 'aria-label': t('Tjänst', 'Service') }),
  };
  const { which } = keyFields;
  if (which.options.length !== state.catalog.length + 1) {
    const chosen = which.value;
    which.replaceChildren(el('option', { value: '' }, t('Känn igen från nyckeln', 'Detect from the key')), ...state.catalog.map(id => el('option', { value: id }, id)));
    which.value = state.catalog.includes(chosen) ? chosen : '';
  }
  return keyFields;
}

function brainPanel() {
  const suggestion = suggestModel(state.providers), localOk = state.providers.some(p => p.local && p.credentialReady !== false && p.models?.length);
  const { key, which } = keyControls();
  const connect = () => act('key', async () => {
    if (!plausibleKey(key.value)) throw new Error(t('Det där ser inte ut som en nyckel.', 'That does not look like a key.'));
    const r = await post('/api/aura/workbench/providers/key', { key: key.value.trim(), ...(which.value ? { provider: which.value } : {}) });
    if (!r.ok || r.data.result?.state !== 'READY') throw new Error(explainKey(r.data.result?.state));
    key.value = '';
    state.message = t('Nyckeln fungerar och är sparad krypterad.', 'The key works and is stored encrypted.');
  });
  return el('div', {},
    el('p', {}, t('JACO tänker med en AI-modell. Välj hur:', 'JACO thinks with an AI model. Choose how:')),
    el('div', { class: 'setup-choice' },
      planOption(),
      el('div', { class: 'setup-option' }, el('strong', {}, t('Lokal modell (inget lämnar datorn)', 'Local model (nothing leaves your computer)')),
        el('p', {}, localOk ? t('En lokal modell hittades. Den är gratis och privat.', 'A local model was found. It is free and private.')
          : t('Ingen lokal modell hittades. Starta din lokala modellserver (t.ex. llama.cpp eller Ollama) och kontrollera igen.', 'No local model found. Start your local model server (e.g. llama.cpp or Ollama) and check again.')),
        localOk ? button(t('Använd lokal modell', 'Use the local model'), () => { state.local = true; state.message = t('Lokal modell vald. Nästa steg kopplar den.', 'Local model chosen. The next step connects it.'); render(); }, { primary: true }) : button(t('Sök igen', 'Look again'), () => act('scan', async () => {}))),
      el('div', { class: 'setup-option' }, el('strong', {}, t('Molnmodell med nyckel', 'Cloud model with a key')),
        el('p', {}, t('Till exempel Gemini (gratis nivå) från aistudio.google.com/apikey. Nyckeln sparas krypterad på din dator.', 'For example Gemini (free tier) from aistudio.google.com/apikey. The key is stored encrypted on your computer.')),
        which, key, button(t('Koppla in nyckeln', 'Connect the key'), connect, { primary: true, disabled: Boolean(state.busy) }))),
    suggestion && !state.report?.providers?.some(p => p.active) ? el('p', { class: 'setup-hint' }, t('Redan tillgängligt: ', 'Already available: '), `${suggestion.provider} / ${suggestion.model}`) : null);
}

function vaultPanel() {
  const rows = vaultRows(state.vault), pending = rows.filter(row => row.state === 'PENDING').map(row => row.name);
  const fetch1 = async name => {
    const r = await post('/api/aura/workbench/vault/import-windows', { name });
    return r.ok || r.data.error === 'SECRET_ALREADY_EXISTS';
  };
  const fetchSome = names => async () => {
    const failed = [];
    for (const name of names) if (!(await fetch1(name).catch(() => false))) failed.push(name);
    if (failed.length) throw new Error(t('Kunde inte hämta: ', 'Could not fetch: ') + failed.join(', '));
    state.message = t(`Hämtat: ${names.join(', ')}`, `Fetched: ${names.join(', ')}`);
  };
  const labels = { FETCHED: t('✓ Hämtad', '✓ Fetched'), PRESENT: t('✓ Finns redan', '✓ Already set') };
  const list = rows.map(({ name, state: held }) => el('li', { class: held === 'PENDING' ? 'pending' : 'held' }, el('code', {}, name), ' ',
    held === 'PENDING' ? button(t('Hämta', 'Fetch'), () => act('vault-' + name, fetchSome([name])), { disabled: Boolean(state.busy) }) : el('span', { class: 'held-mark' }, labels[held])));
  const summary = !rows.length ? t('Inga sparade nycklar hittades i Windows-valvet.', 'No saved keys were found in the Windows vault.')
    : !pending.length ? t(`Alla ${rows.length} nycklar är hämtade.`, `All ${rows.length} keys are fetched.`)
    : t(`${rows.length - pending.length} av ${rows.length} nycklar är hämtade.`, `${rows.length - pending.length} of ${rows.length} keys are fetched.`);
  return el('div', {},
    el('p', {}, t('Sparade nycklar i Windows-valvet kan hämtas in i JACO:s egna krypterade förvar. Värdena visas aldrig.', 'Credentials saved in the Windows vault can be fetched into JACO\'s own encrypted store. The values are never shown.')),
    el('p', { class: 'setup-hint', role: 'status' }, summary),
    rows.length ? el('ul', { class: 'setup-list' }, list) : null,
    el('p', {}, t('Lokalt identifierade nycklar (värden visas inte).', 'Locally identified credentials (values are not displayed).')),
    el('ul', { class: 'setup-list' }, (state.vault?.configured || []).map(name => el('li', {}, name))),
    button(t('Kontrollera modellnycklar', 'Check model credentials'), () => act('credential-scan', async () => {
      const result = await get('/api/aura/workbench/providers/scan', 90000);
      if (!result?.success || !Array.isArray(result.providers)) throw new Error('PROVIDER_SCAN_FAILED');
      state.credentialScan = result.providers;
    }), { disabled: Boolean(state.busy) }),
    state.credentialScan ? el('ul', { class: 'setup-list' }, state.credentialScan.map(p => el('li', {}, p.id, ' — ', p.state, ' · ', String(p.models ?? 0), ' ', t('modeller', 'models')))) : null,
    pending.length ? el('div', { class: 'setup-row' }, button(t('Hämta alla', 'Fetch all'), () => act('vault-all', fetchSome(pending)), { primary: true, disabled: Boolean(state.busy) }),
      button(t('Hoppa över', 'Skip'), () => { state.skippedVault = true; remember('jaco.setup.skipVault', '1'); state.view = null; render(); refresh(); })) : null);
}

function providerPanel() {
  const usable = state.providers.filter(p => p.credentialReady !== false && p.models?.length);
  const preferred = state.local ? usable.find(p => p.local) : null;
  const suggestion = (preferred && { provider: preferred.id, model: preferred.defaultModel && preferred.models.includes(preferred.defaultModel) ? preferred.defaultModel : preferred.models[0] }) || suggestModel(usable);
  const prov = el('select', { 'aria-label': t('Tjänst', 'Service') }, ...usable.map(p => el('option', { value: p.id, selected: p.id === suggestion?.provider }, `${p.id}${p.local ? ' (' + t('lokal', 'local') + ')' : ''}`)));
  const model = el('select', { 'aria-label': t('Modell', 'Model') });
  const fill = () => { const p = usable.find(x => x.id === prov.value); model.replaceChildren(...(p?.models || []).map(m => el('option', { value: m, selected: m === suggestion?.model && p.id === suggestion.provider }, (String(m).startsWith('models/') ? String(m).slice(7) : String(m))))); };
  prov.addEventListener('change', fill); fill();
  const address = el('input', { type: 'url', value: 'http://127.0.0.1:9380/v1', 'aria-label': t('Lokal modelladress', 'Local model address') });
  const connectLocal = () => {
    const url = address.value.trim();
    return act('local-provider', async () => {
      const endpoint = new URL(url);
      if (!['http:', 'https:'].includes(endpoint.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || endpoint.username || endpoint.password) throw new Error(t('Ange en lokal HTTP-adress utan inloggningsuppgifter.', 'Enter a loopback HTTP address without credentials.'));
      const r = await post('/api/aura/workbench/providers/connect', { url }, 60000);
      if (!r.ok || r.data.discovery?.state !== 'READY' || !r.data.provider) throw new Error(String(r.data.discovery?.state || r.data.error || 'PROVIDER_UNREACHABLE'));
      state.message = t('Lokal provider ansluten. Välj och testa modellen ovan.', 'Local provider connected. Select and test the model above.');
    });
  };
  return el('div', {},
    el('p', {}, t('Välj modellen Aura ska tänka med. JACO ställer en testfråga innan den godkänns.', 'Choose the model Aura thinks with. JACO asks a test question before it is accepted.')),
    usable.length ? el('div', { class: 'setup-row' }, prov, model, button(t('Koppla', 'Connect'), () => {
      const selected = { provider: prov.value, model: model.value };
      return act('provider', async () => {
        const r = await post('/api/aura/model', selected, 180000);
        if (!r.ok || r.data.choice?.model !== selected.model || r.data.choice?.provider !== selected.provider) throw new Error(String(r.data?.probe?.error || r.data?.error || t('Modellen svarade inte på testfrågan.', 'The model did not answer the test question.')).slice(0, 160));
        state.message = t('Modellen svarade. Den är kopplad.', 'The model answered. It is connected.');
      });
    }, { primary: true, disabled: Boolean(state.busy) })) : el('p', {}, t('Ingen verifierad modell är tillgänglig än.', 'No verified model is available yet.')),
    planOption(),
    el('p', { class: 'setup-hint' }, t('Registrerade providers (även otillgängliga)', 'Registered providers (including unavailable)')),
    el('ul', { class: 'setup-list' }, state.providers.map(p => el('li', {}, p.id, p.local ? ' (local)' : '', ' — ', p.credentialReady === false ? t('nyckel saknas', 'missing credential') : p.models?.length ? `${p.models.length} ${t('modeller', 'models')}` : t('inga modeller svarar', 'no models responding')))),
    el('p', {}, t('Anslut en lokal modellserver, exempelvis Bonsai via llama.cpp. Ingen API-nyckel krävs för en lokal server utan autentisering.', 'Connect a local model server, e.g. Bonsai via llama.cpp. No API key is required for an unauthenticated local server.')),
    el('div', { class: 'setup-row' }, address, button(t('Anslut lokal provider', 'Connect local provider'), connectLocal, { disabled: Boolean(state.busy) })),
    el('div', { class: 'setup-row' }, button(t('Uppdatera modeller', 'Refresh models'), () => act('provider-scan', async () => {}), { disabled: Boolean(state.busy) }),
      el('a', { href: '/ide', target: '_blank', rel: 'noopener' }, t('Fullständig providerhantering i IDE', 'Full provider management in IDE'))));
}

function activatePanel() {
  const tools = state.report?.tools;
  return el('div', {},
    el('p', {}, t('Sista steget startar verktygen (webbläsare, filer, git och fler) så att Aura kan arbeta på riktigt.', 'The last step starts the tools (browser, files, git and more) so Aura can really work.')),
    tools ? el('p', { class: 'setup-hint' }, `${tools.toolCount} ${t('verktyg', 'tools')} · ${tools.ready ?? 0} ${t('redo', 'ready')}`) : null,
    button(state.busy === 'activate' ? t('Startar…', 'Starting…') : t('Starta allt', 'Start everything'), () => act('activate', async () => {
      const r = await post('/api/jaco/activate', {}, 180000);
      if (!r.ok) throw new Error(t('Verktygen kunde inte startas. Se detaljer i IDE:n.', 'The tools could not be started. See the details in the IDE.'));
    }), { primary: true, disabled: Boolean(state.busy) }));
}

const PANELS = { api: apiPanel, brain: brainPanel, vault: vaultPanel, provider: providerPanel, activate: activatePanel };

export function render() {
  const body = $('setupBody'); if (!body) return;
  // Taken before the panel is built: building it moves the key field out of the page, which drops its focus.
  const typing = document.activeElement;
  const { steps, current, ready } = setupSteps({ report: state.report, error: state.error, vault: state.vault, skippedVault: state.skippedVault, plan: state.plan });
  const shown = state.view && steps.some(s => s.id === state.view) ? state.view : current;
  $('setupBtn').dataset.incomplete = String(!ready);
  // How many vault keys JACO holds, readable from the step list without opening the step.
  const held = vaultRows(state.vault), heldCount = held.length ? ` ${held.filter(row => row.state !== 'PENDING').length}/${held.length}` : '';
  const list = el('ol', { class: 'setup-steps' }, steps.map((step, i) => el('li', { class: `${step.done ? 'done' : step.skipped ? 'skipped' : step.id === shown ? 'current' : ''}`, onclick: () => { state.view = step.id; render(); } },
    el('span', { class: 'mark', 'aria-hidden': 'true' }, step.done ? '✓' : step.skipped ? '–' : String(i + 1)), el('span', {}, TITLES[step.id], step.id === 'vault' ? heldCount : null, step.optional ? el('em', {}, ' ' + t('(valfritt)', '(optional)')) : null))));
  // A finished setup still opens every step: a step the operator picked is shown, so a key can be added or changed.
  const panel = ready && !state.view
    ? el('div', {}, el('h3', {}, t('Klart! Aura kan arbeta.', 'Done! Aura can work.')), el('p', {}, t('Skriv vad du vill ha hjälp med, eller tryck Talk.','Write what you want help with, or press Talk.')), button(t('Börja', 'Start'), close, { primary: true }), ' ', button(t('Lägg till eller byt nyckel', 'Add or change a key'), () => { state.view = 'brain'; render(); }))
    : el('div', {}, el('h3', {}, TITLES[shown]), PANELS[shown](), state.busy ? el('p', { class: 'setup-busy', role: 'status' }, t('Arbetar…', 'Working…')) : null, state.message ? el('p', { class: 'setup-message', role: 'status' }, state.message) : null);
  body.replaceChildren(list, panel);
  if (typing && typing !== document.activeElement && body.contains(typing)) typing.focus();
}

export function open() { state.open = true; state.view = null; $('setup').hidden = false; render(); void refresh(); }
export function close() { state.open = false; if (keyFields) keyFields.key.value = ''; $('setup').hidden = true; }

export async function init({autoOpen=true}={}) {
  $('setupBtn').addEventListener('click', open);
  $('setupClose').addEventListener('click', close);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !$('setup').hidden) close(); });
  const result = await refresh();
  // A new user lands in the setup; a finished one is not interrupted.
  if (!result.ready && autoOpen) open();
}
