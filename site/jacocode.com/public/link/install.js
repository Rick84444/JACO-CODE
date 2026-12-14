// Account presence does not identify this browser or prove an installation.
// The native download link is the only way this page can start a download.
const $ = id => document.getElementById(id);
const platform = (navigator.userAgentData?.platform || navigator.platform || '') + ' ' + navigator.userAgent;
const windows = /Win/i.test(platform) && !/Phone|Android/i.test(platform);
if (!windows) $('download-text').textContent = 'On the Windows computer you want to connect, open this page. If JACO is installed there, start it from the Start menu instead.';

async function poll() {
  const account = $('account');
  try {
    const r = await fetch('/link/v1/hosts', { cache: 'no-store', credentials: 'same-origin' });
    if (r.status === 401) {
      const link = document.createElement('a');
      link.href = '/auth/google?next=' + encodeURIComponent('/link/install.html');
      link.textContent = 'Sign in with Google';
      account.replaceChildren('Sign in to check paired computers. Signing in does not download anything. ', link);
      $('done-text').textContent = 'Account status is unavailable until you sign in.';
      return;
    }
    if (!r.ok) throw Error('ACCOUNT_UNAVAILABLE');
    const { hosts } = await r.json();
    if (!Array.isArray(hosts)) throw Error('ACCOUNT_STATUS_INVALID');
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
  } catch {
    account.textContent = 'Could not check the account right now.';
    $('done-text').textContent = 'Account status could not be verified. No installation action was taken.';
  }
}
(async function loop() {
  await poll();
  setTimeout(loop, 5000);
})();
