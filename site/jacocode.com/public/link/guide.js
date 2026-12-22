// Shows one step at a time on the getting started page. The account status comes from install.js; nothing here installs,
// pairs or approves anything.
import { STEPS, guideState } from './guide-state.mjs';
const $ = id => document.getElementById(id);
const sv = /^sv\b/i.test(navigator.language || '');
const t = (swedish, english) => sv ? swedish : english;
if (sv) {
  document.documentElement.lang = 'sv';
  document.title = 'Kom igång med JACO';
  for (const el of document.querySelectorAll('[data-sv]')) if (!['download-text', 'done-text'].includes(el.id)) el.textContent = el.dataset.sv;
}
let current, chats = 0, waiting = 0, installed = false, last = null;

function show(state) {
  for (const step of STEPS) {
    const row = $('step-' + step);
    row.className = state.done[step] ? 'done' : step === state.now ? 'now' : '';
    $('mark-' + step).textContent = state.done[step] ? t('Klart', 'Done') : '';
  }
  // Open the next step when the work moves on, and leave the person's own opening and closing alone in between.
  if (current !== state.now) for (const step of STEPS) $('step-' + step).firstElementChild.open = step === state.now;
  current = state.now;
  $('approve').hidden = !waiting;
  $('approve-text').hidden = waiting > 0;
  $('line-computer').className = 'back' + (state.done.approve ? ' on' : '');
  $('line-chat').className = state.done.chat ? 'on' : '';
  $('node-computer').className = state.done.approve ? 'on' : '';
  $('node-chat').className = state.done.chat ? 'on' : '';
  $('node-jaco').className = state.done.signin ? 'on' : '';
  $('link').setAttribute('aria-label', t(
    `Datorn är ${state.done.approve ? 'ansluten' : 'inte ansluten'}. Chatten är ${state.done.chat ? 'ansluten' : 'inte ansluten'}.`,
    `Your computer is ${state.done.approve ? 'connected' : 'not connected'}. Your chat is ${state.done.chat ? 'connected' : 'not connected'}.`));
  $('ready').hidden = state.now !== null;
  const asleep = !state.online && state.offline > 0;
  $('notice').hidden = !asleep;
  if (asleep) $('notice').textContent = t('Din dator är kopplad men inte igång. Starta JACO på den, du behöver inte installera om.', 'Your computer is paired but not running. Start JACO on it, there is no need to reinstall.');
}
const read = path => fetch(path, { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(8000) }).then(r => r.ok ? r.json() : null).catch(() => null);
document.addEventListener('jaco:account', async event => {
  const { signedIn, hosts } = event.detail;
  if (signedIn && !hosts) {
    $('notice').hidden = false;
    $('notice').textContent = t('Kontot kunde inte läsas just nu. Sidan försöker igen av sig själv.', 'Your account could not be read right now. This page tries again by itself.');
    return;
  }
  const online = (hosts || []).some(h => h?.online === true);
  if (signedIn && !online) waiting = (await read('/link/v1/enrollment/pending'))?.pending?.length || 0;
  else waiting = 0;
  // Read again every time: a chat that lost its access in another tab must not stay marked as connected.
  chats = signedIn ? (await read('/link/v1/assistants'))?.assistants?.length || 0 : 0;
  last = { signedIn, hosts };
  render();
});
function render() { if (last) show(guideState({ ...last, pending: waiting, chats, installed })); }
for (const id of ['installed', 'start-desktop']) $(id).addEventListener('click', () => { installed = true; render(); });

const windows = /Win/i.test(navigator.userAgentData?.platform || navigator.platform || '');
if (!windows) { $('download').hidden = true; $('send-page').hidden = false; for (const id of ['start-note', 'desktop-status', 'publisher-note']) $(id).hidden = true; }
async function copy(text, button) {
  try { await navigator.clipboard.writeText(text); button.textContent = t('Kopierad', 'Copied'); }
  catch { button.textContent = text; }
}
$('send-page').addEventListener('click', async () => {
  const url = location.origin + '/link/install.html';
  if (!navigator.share) return copy(url, $('send-page'));
  try { await navigator.share({ title: 'JACO', url }); } catch { /* the person closed the share sheet */ }
});
$('copy-prompt').addEventListener('click', () => copy($('prompt').textContent, $('copy-prompt')));
