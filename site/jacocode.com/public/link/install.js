import { projectDesktopStart, desktopStartText, START_TIMEOUT_MS } from './start-state.mjs';
// JACO Desktop is the main system; this page only opens it and shows its
// status in plain language. Account presence does not identify this browser
// or prove an installation. The native download link is the only way this
// page can start a download, and the jaco://start link only starts an
// already installed Desktop. Every press answers visibly, never silence.
const $ = id => document.getElementById(id);
const platform = (navigator.userAgentData?.platform || navigator.platform || '') + ' ' + navigator.userAgent;
const windows = /Win/i.test(platform) && !/Phone|Android/i.test(platform);
const lang = navigator.language || 'en';
if (!windows) $('download-text').textContent = 'On the Windows computer you want to connect, open this page. If JACO is installed there, start it from the Start menu instead.';

let startPressedAt = null;
let lastHosts = null;
let signedIn = true;
let checking = true;
let startTimer;
function showStatus() {
  const projection = projectDesktopStart({ signedIn, hosts: lastHosts, windows, checking, startPressedAt });
  const node = $('desktop-status');
  const label = desktopStartText(projection, lang);
  if (node && node.textContent !== label) node.textContent = label;
  return projection;
}
const startButton = $('start-desktop');
if (startButton && !windows) startButton.hidden = true;
if (startButton && windows) startButton.addEventListener('click', () => {
  startPressedAt = Date.now();
  // Confirm the click, not a local launch: the deep link sends no reply.
  showStatus();
  clearTimeout(startTimer);
  startTimer = setTimeout(showStatus, START_TIMEOUT_MS);
});
showStatus();

async function poll() {
  const account = $('account');
  try {
    const r = await fetch('/link/v1/hosts', { cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(8000) });
    checking = false;
    if (r.status === 401) {
      signedIn = false;
      lastHosts = null;
      const link = document.createElement('a');
      link.href = '/auth/google?next=' + encodeURIComponent('/link/install.html');
      link.textContent = 'Sign in with Google';
      account.replaceChildren('Sign in to check paired computers. Signing in does not download anything. ', link);
      $('done-text').textContent = 'Account status is unavailable until you sign in.';
      showStatus();
      return;
    }
    if (!r.ok) throw Error('ACCOUNT_UNAVAILABLE');
    const { hosts } = await r.json();
    if (!Array.isArray(hosts)) throw Error('ACCOUNT_STATUS_INVALID');
    signedIn = true;
    lastHosts = hosts;
    account.textContent = '';
    const online = hosts.filter(h => h?.online === true);
    if (online.length) {
      const labels = online.map(h => typeof h.label === 'string' && h.label ? h.label : 'Windows computer');
      $('done-text').textContent = 'Online for this account: ' + labels.join(', ') + '. This does not confirm JACO is installed on this device. Ask your chat to check again.';
    } else if (hosts.length) {
      $('done-text').textContent = 'Previously paired computers are offline. Start JACO on the computer you want, then use Devices → JACO Link to reconnect. No reinstall is needed just because a computer is offline.';
    } else {
      $('done-text').textContent = 'No computers are paired with this account. Start JACO if it is already installed, then connect it from Devices → JACO Link.';
    }
    showStatus();
  } catch {
    checking = false;
    lastHosts = null;
    account.textContent = 'Could not check the account right now.';
    $('done-text').textContent = 'Account status could not be verified. No installation action was taken.';
    showStatus();
  }
}
(async function loop() {
  await poll();
  setTimeout(loop, 5000);
})();
