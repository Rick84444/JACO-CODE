// Header JACO Link entry. Signed out it leads to /login (the Link sign-in page). Signed in (from /auth/me) it opens
// JACO Link directly and a separate button signs out, so opening Link never signs anyone out by accident.
(() => {
  const link = document.getElementById('signin');
  if (!link) return;
  fetch('/auth/me', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(me => {
    if (!me || !me.signedIn) return;
    link.textContent = 'Open JACO Link';
    link.setAttribute('href', '/link/remote.html');
    if (me.email) link.title = 'Signed in as ' + me.email;
    const out = document.createElement('button');
    out.type = 'button';
    out.className = 'signout';
    out.textContent = 'Sign out';
    out.addEventListener('click', () => {
      out.disabled = true;
      fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).finally(() => location.reload());
    });
    link.after(out);
  }).catch(() => {});
})();
