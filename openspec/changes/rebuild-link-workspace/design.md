# Design

`remote.html` and `remote.js` stay the only owner of the page, and the window manager is reused. The second message box and the separate Aura window are removed. `link-app.css` owns the layout, and rules without markup are deleted. `words.mjs` holds the Swedish text with the English text as key, so a missing word falls back to English. `message-view.mjs` builds text nodes only. Reading history, work and approvals still needs a press, because each read counts against the account's calls. No route, grant or approval check changes.
