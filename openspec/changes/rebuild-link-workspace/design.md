# Design

`remote.html` and `remote.js` stay the only owner of the page, and the window manager is reused. The second message box and the separate Aura window are removed. `link-app.css` owns the layout, and rules without markup are deleted. `words.mjs` holds the Swedish text with the English text as key, so a missing word falls back to English. `message-view.mjs` builds text nodes only. Reading history, work and approvals still needs a press, because each read counts against the account's calls. No grant or approval check changes.

While a chat turn runs, the runtime keeps the names and outcomes of the tools used, never arguments or text. The computer reads them locally and sends `rpc_progress` on the socket it already has; the relay passes it only to the browser waiting for that request. An older computer or relay sends or forwards nothing, and the page then shows only the time. The model's answer itself still arrives whole: the provider layer does not stream it.

A proposed file change carries a short preview made from the same text the approval writes. It passes through the relay to the signed-in operator, so files that can hold secrets, and changes that look like they contain one, are replaced by a reason. An answer can only read, so work that changes something is offered as a mission that the person starts.
