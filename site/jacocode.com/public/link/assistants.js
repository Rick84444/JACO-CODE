// Address, steps and the assistants that have access to this JACO account. The account comes from the site session.
const $ = id => document.getElementById(id);
const sv = /^sv\b/i.test(navigator.language || '');
const t = (swedish, english) => sv ? swedish : english;
if (sv) {
  document.documentElement.lang = 'sv';
  document.title = 'Använd JACO i ChatGPT och Claude';
  for (const el of document.querySelectorAll('[data-sv]')) el.textContent = el.dataset.sv;
}
const SCOPES = { 'jaco.read': t('se status och plan', 'see status and plan'), 'jaco.tools': t('läsa genom delade kopplingar', 'read through shared connections'), 'jaco.write': t('ändra genom kopplingar med full access', 'change through connections with full access'), 'jaco.goal': t('ge Aura mål', 'give Aura goals') };
const login = '/auth/google?next=' + encodeURIComponent('/link/assistants.html');
const date = seconds => new Date(seconds * 1000).toLocaleDateString(sv ? 'sv-SE' : undefined);
function say(text, href, label) {
  if (href && href.startsWith('/auth/')) document.body?.classList.add('signedout');
  $('account').textContent = text;
  if (href) { const a = document.createElement('a'); a.href = href; a.textContent = label; $('account').append(' ', a); }
}
function drawComputers(list) {
  $('pclist').replaceChildren(...list.map(h => {
    const row = document.createElement('li'), about = document.createElement('div'), name = document.createElement('strong'), detail = document.createElement('small'), remove = document.createElement('button');
    name.textContent = h.label || 'Windows PC';
    detail.textContent = h.online ? t('Ansluten nu', 'Connected now') : t('Offline', 'Offline');
    remove.type = 'button'; remove.className = 'secondary'; remove.textContent = t('Ta bort', 'Remove');
    remove.setAttribute('aria-label', `${remove.textContent}: ${name.textContent}`);
    remove.addEventListener('click', async () => {
      if (!confirm(t('Ta bort den här datorn? Den måste parkopplas på nytt.', 'Remove this computer? It has to be paired again.'))) return;
      remove.disabled = true;
      try {
        const r = await fetch('/link/v1/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: h.deviceId }) });
        if (!r.ok) throw Error();
        await load();
      } catch { remove.disabled = false; comp(t('Datorn kunde inte tas bort. Försök igen.', 'The computer could not be removed. Try again.')); }
    });
    about.append(name, detail); row.append(about, remove); return row;
  }));
}
const comp = text => { $('computers').textContent = text; };
function show(assistants) {
  $('granted').hidden = false;
  $('none').hidden = assistants.length > 0;
  $('list').replaceChildren(...assistants.map(a => {
    const row = document.createElement('li'), about = document.createElement('div'), name = document.createElement('strong'), detail = document.createElement('small'), remove = document.createElement('button');
    name.textContent = a.label || a.clientName;
    detail.textContent = `${t('Kopplad', 'Connected')} ${date(a.createdAt)} · ${t('senast använd', 'last used')} ${date(a.lastUsedAt)} · ${a.scopes.map(s => SCOPES[s] || s).join(', ')}${a.kind === 'token' ? ' · ' + t('token', 'token') : ''}`;
    remove.type = 'button'; remove.className = 'secondary'; remove.textContent = t('Koppla från', 'Disconnect');
    remove.setAttribute('aria-label', `${remove.textContent}: ${a.label || a.clientName}`);
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        const r = await fetch('/link/v1/assistants/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: a.id }) });
        if (!r.ok) throw Error();
      } catch { remove.disabled = false; return say(t('Åtkomsten kunde inte tas bort. Försök igen.', 'Access could not be removed. Try again.')); }
      row.remove(); $('none').hidden = $('list').children.length > 0;
      await load().catch(() => say(t('Åtkomsten är borttagen, men listan kunde inte uppdateras.', 'Access was removed, but the list could not be refreshed.')));
    });
    about.append(name, detail); row.append(about, remove);
    return row;
  }));
}
async function load() {
  const r = await fetch('/link/v1/assistants', { cache: 'no-store' });
  if (r.status === 401) return say(t('Logga in för att se vilka assistenter som har åtkomst.', 'Sign in to see which assistants have access.'), login, t('Logga in med Google', 'Sign in with Google'));
  if (r.status === 403) return say(t('JACO Cloud är i privat förhandsversion och ditt konto har inte tillgång än.', 'JACO Cloud is in private preview and your account does not have access yet.'), login, t('Byt konto', 'Switch account'));
  if (r.status === 503) return say(t('Anslutning av assistenter är inte påslagen ännu.', 'Connecting assistants is not turned on yet.'));
  if (!r.ok) throw Error();
  const { assistants } = await r.json();
  say(t('Inloggad. Allt du behöver finns nedan.', 'Signed in. Everything you need is below.'));
  const hosts = await fetch('/link/v1/hosts', { cache: 'no-store' }).then(x => x.ok ? x.json() : null).catch(() => null);
  const online = (hosts?.hosts || []).filter(h => h.online).length;
  if (!hosts) comp(t('Datorns status kunde inte läsas.', 'The computer’s status could not be read.'));
  else if (online) comp(t(`Din dator är ansluten${online > 1 ? ` (${online} datorer)` : ''}.`, `Your computer is connected${online > 1 ? ` (${online} computers)` : ''}.`));
  else if (hosts.hosts?.length) comp(t('Din dator är inte ansluten just nu. Starta JACO på den.', 'Your computer is not connected right now. Start JACO on it.'));
  else comp(t('Ingen dator är ansluten till kontot. Öppna JACO på datorn, sedan Enheter och JACO Link.', 'No computer is connected to the account. Open JACO on the computer, then Devices and JACO Link.'));
  drawComputers(hosts?.hosts || []);
  show(assistants);
}
$('address').textContent = location.origin + '/mcp';
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('address').textContent); $('copy').textContent = t('Kopierad', 'Copied'); }
  catch { getSelection().selectAllChildren($('address')); }
});
load().catch(() => say(t('JACO Cloud svarar inte. Ladda om sidan.', 'JACO Cloud does not answer. Reload the page.')));

$('tokenform').addEventListener('submit', async event => {
  event.preventDefault();
  $('tokenmake').disabled = true;
  try {
    const scopes = ['jaco.read', ...[...document.querySelectorAll('input[name=tscope]:checked')].map(x => x.value)];
    const r = await fetch('/link/v1/assistants/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: $('tokenname').value, scopes }) });
    const body = await r.json();
    if (r.status === 403 && body.error === 'TERMS_REQUIRED') { $('tokenout').textContent = ''; return say(t('Godkänn villkoren först.', 'Accept the terms first.'), '/link/terms.html?next=%2Flink%2Fassistants.html', t('Villkor', 'Terms')); }
    if (!r.ok) throw Error(body.message || body.error);
    $('tokenvalue').textContent = body.token; $('tokenvalue').hidden = false;
    $('tokenout').textContent = t('Kopiera token nu, den visas inte igen:', 'Copy the token now, it is not shown again:');
    await load().catch(() => {});
  } catch (e) { $('tokenout').textContent = t('Token kunde inte skapas: ', 'The token could not be created: ') + e.message; }
  finally { $('tokenmake').disabled = false; }
});

// Open the installed JACO Desktop through its jaco:// link (the installer registers it). If nothing took over the
// window, the app is probably not installed yet.
$('opendesktop').addEventListener('click', () => {
  let left = false;
  const gone = () => { left = true; };
  window.addEventListener('blur', gone, { once: true });
  document.addEventListener('visibilitychange', gone, { once: true });
  $('desktopnote').textContent = t('Öppnar JACO Desktop…', 'Opening JACO Desktop…');
  location.href = 'jaco://open/chats';
  setTimeout(() => { if (!left) $('desktopnote').textContent = t('JACO Desktop öppnades inte. Installera det med knappen ovan och försök igen. Är det redan installerat, uppdatera till den senaste versionen.', 'JACO Desktop did not open. Install it with the button above and try again. If it is installed, update to the latest version.'); }, 2000);
});
// Arriving from a chat's install link: start the installer download on Windows by itself.
if (new URLSearchParams(location.search).get('download') === '1' && /Win/i.test(navigator.platform || navigator.userAgent) && !/Android|Phone/i.test(navigator.userAgent)) {
  setTimeout(() => { const a = document.createElement('a'); a.href = '/download/JACO-Setup.exe'; a.download = 'JACO-Setup.exe'; a.hidden = true; document.body.append(a); a.click(); a.remove(); }, 1200);
}

// Presets for clients that need a token (for example Meta Muse): fill in the name and focus the form.
for (const b of document.querySelectorAll('.preset')) b.addEventListener('click', () => { $('tokenname').value = b.dataset.name; $('tokenname').focus(); });
