// Account acknowledgement of the terms and the connection permissions. The server keeps the version and the time per account and only
// accepts the version it serves itself, so this page cannot grant anything the account has not said yes to.
const $ = id => document.getElementById(id);
const sv = /^sv\b/i.test(navigator.language || '');
const t = (swedish, english) => sv ? swedish : english;
if (sv) {
  document.documentElement.lang = 'sv';
  document.title = 'Jaco Chat Harness: villkor och anslutningsbehörigheter';
  for (const el of document.querySelectorAll('[data-sv]')) el.textContent = el.dataset.sv;
}
const NEXT = ['/link/connect.html', '/link/assistants.html', '/link/remote.html', '/oauth/authorize?resume=1'];
const raw = new URLSearchParams(location.search).get('next') || '';
const next = raw.length < 200 && NEXT.some(p => raw === p || (p !== '/oauth/authorize?resume=1' && raw.startsWith(p + '?'))) ? raw : '/link/assistants.html';
const here = '/link/terms.html?next=' + encodeURIComponent(next);
$('continue').href = next;
const say = (text, href, label) => {
  $('account').textContent = text;
  if (href) { const a = document.createElement('a'); a.href = href; a.textContent = label; $('account').append(' ', a); }
};
const update = () => { $('go').disabled = !($('read').checked && $('full').checked); };
$('read').addEventListener('change', update);
$('full').addEventListener('change', update);
let version = '';
async function load() {
  const me = await fetch('/link/v1/me', { cache: 'no-store' });
  if (me.status === 401) return say(t('Skapa konto eller logga in med Google för att fortsätta.', 'Create an account or sign in with Google to continue.'), '/auth/google?next=' + encodeURIComponent('/link/terms.html'), t('Logga in med Google', 'Sign in with Google'));
  if (me.status === 403) return say(t('JACO Cloud är i privat förhandsversion och ditt konto har inte tillgång än.', 'JACO Cloud is in private preview and your account does not have access yet.'));
  if (!me.ok) throw Error();
  say(t('Inloggad som ', 'Signed in as ') + (await me.json()).email);
  const r = await fetch('/link/v1/terms', { cache: 'no-store' });
  if (!r.ok) throw Error();
  const state = await r.json();
  version = state.currentVersion;
  $('version').textContent = t('Version av villkoren: ', 'Version of the terms: ') + version;
  if (state.accepted) {
    $('response').textContent = t('Godkända ', 'Accepted ') + new Date(state.acceptedAt).toLocaleString(sv ? 'sv-SE' : undefined) + '.';
    $('continue').hidden = false;
  } else $('accept').hidden = false;
}
$('go').addEventListener('click', async () => {
  if (!version || !$('read').checked || !$('full').checked) return;
  $('go').disabled = true;
  try {
    const r = await fetch('/link/v1/terms', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version, read: true, fullAccess: true }) });
    if (!r.ok) throw Error();
    $('accept').hidden = true;
    $('response').textContent = t('Godkänt. Du kan nu fortsätta.', 'Accepted. You can now continue.');
    location.assign(next);
  } catch { $('response').textContent = t('Godkännandet kunde inte sparas. Försök igen.', 'The acceptance could not be saved. Try again.'); update(); }
});
load().catch(() => say(t('JACO Cloud svarar inte. Ladda om sidan.', 'JACO Cloud does not answer. Reload the page.')));
