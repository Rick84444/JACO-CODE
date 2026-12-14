// Sign-in state: header link and the account panel in the JACO Link section. The state comes from /auth/me; without a
// session every login link goes to Google and returns to JACO Remote. Nothing here stores anything in the browser.
(() => {
  const header = document.getElementById('signin');
  const status = document.getElementById('account-status');
  const login = document.getElementById('account-login');
  const remote = document.getElementById('account-remote');
  const logout = document.getElementById('account-logout');
  const signOut = event => {
    event.preventDefault();
    fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).finally(() => location.reload());
  };
  fetch('/auth/me', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(me => {
    if (!me || !me.signedIn) return;
    if (header) {
      // The header keeps leading to JACO Link; signing out is its own button, never a surprise on the same spot.
      header.textContent = 'Open JACO Link';
      header.setAttribute('href', '/link/remote.html');
      const out = document.createElement('button');
      out.type = 'button'; out.className = 'signout'; out.textContent = 'Sign out';
      out.setAttribute('aria-label', 'Sign out ' + me.email);
      out.addEventListener('click', signOut);
      header.after(out);
    }
    if (status) status.textContent = 'Logged in as ' + me.email + '. Open JACO Remote to choose one of your approved computers. A new computer still needs your approval from JACO Link on that computer.';
    if (login) login.hidden = true;
    if (remote) remote.hidden = false;
    if (logout) { logout.hidden = false; logout.addEventListener('click', signOut); }
  }).catch(() => {});
})();
