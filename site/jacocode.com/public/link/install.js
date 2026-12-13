// First-run page. A chat that finds no computer gives the user this link. The page starts the installer download
// by itself on Windows, then waits and shows when the computer has connected to the account.
const $ = id => document.getElementById(id);
const FILE = '/download/JACO-Setup.exe';
const params = new URLSearchParams(location.search);
const platform = (navigator.userAgentData?.platform || navigator.platform || '') + ' ' + navigator.userAgent;
const windows = /Win/i.test(platform) && !/Phone|Android/i.test(platform);
const mobile = /Android|iPhone|iPad|iPod/i.test(platform);
const mark = (id, cls) => $(id).classList.add(cls);

function startDownload() {
  const a = document.createElement('a');
  a.href = FILE; a.download = 'JACO-Setup.exe'; a.hidden = true;
  document.body.append(a); a.click(); a.remove();
}
function setup() {
  mark('s-download', 'active');
  if (!windows) {
    $('download-text').textContent = mobile
      ? 'JACO installs on a Windows computer. Open this page on that computer: ' + location.origin + '/link/install.html'
      : 'JACO for this system is not started automatically. The Windows installer is below if you need it.';
    return;
  }
  if (params.get('auto') === '0') { $('download-text').textContent = 'Press the button to download JACO.'; return; }
  $('download-text').textContent = 'Your download starts in a moment.';
  setTimeout(() => {
    startDownload();
    $('download-text').textContent = 'Downloading JACO-Setup.exe. Open it when it has finished. If nothing downloaded, press the button.';
    mark('s-download', 'done'); mark('s-approve', 'active');
  }, 1200);
}

async function poll() {
  let r;
  try { r = await fetch('/link/v1/hosts', { cache: 'no-store', credentials: 'same-origin' }); } catch { return; }
  const account = $('account');
  if (r.status === 401) {
    if (!account.querySelector('a')) {
      const link = document.createElement('a');
      link.href = '/auth/google?next=' + encodeURIComponent('/link/install.html'); link.textContent = 'Sign in with Google';
      account.replaceChildren('Sign in first so this page can see your computer: ', link);
    }
    return;
  }
  if (!r.ok) return;
  account.textContent = '';
  const { hosts = [] } = await r.json();
  const online = hosts.filter(h => h.online);
  if (online.length) {
    mark('s-download', 'done'); mark('s-approve', 'done'); mark('s-done', 'done');
    $('lead').textContent = 'Your computer is connected.';
    $('approve-text').textContent = 'Approved.';
    $('done-text').textContent = `Connected: ${online.map(h => h.label).join(', ')}. Go back to your chat and ask it to check again.`;
    return true;
  }
  if (hosts.length) $('approve-text').textContent = 'You have paired a computer before, but it is not running now. Start JACO on it, or install it as above.';
}
setup();
(async function loop() { if (await poll()) return; setTimeout(loop, 3000); })();
