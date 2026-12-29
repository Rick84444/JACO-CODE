# Tool: chatInbox

Write an ES module that exports `function chatInbox({ max = 2, againMs = 600000, times = 3, ttlMs = 604800000, staleMs = 1800000 } = {})`.
It decides which messages an assistant app is handed when it next uses JACO. It returns an object with:

- `appKey(label)`: a stable key for an app name: `"ChatGPT"` -> `"chatgpt"`, `"Claude"` -> `"claude"`,
  `"Claude Code"` -> `"claude-code"`, `"Meta Muse"` and `"Muse"` -> `"muse"`, `"Gemini"` -> `"gemini"`. Other names are
  lower-cased with every run of other characters than letters and digits as one `-`, no `-` at the ends, at most 40
  characters. Anything without letters or digits, or that is not a string, gives `""`.
- `reply(text)`: `{ id, state, text }` when the text starts with `RE <id> <STATE>`, where the id is `m-` and ten hex
  digits and STATE is `ACCEPTED`, `PICKUP`, `PICKED_UP`, `BLOCKED`, `DONE` or `DECLINED` (any letter case); `PICKUP` and `PICKED_UP` read as `accepted`, followed by the end, white space or `:`.
  `state` is lower case, `text` is the rest without the leading `:` and white space. Otherwise `null`.
- `due(entries, app, now)`: the entries to hand over now, oldest first, at most `max`. `now` is in milliseconds.
- `status(entry, now)`: `null` without recipients, else `"done"`, `"accepted"`, `"done_without_pickup"`, `"blocked"`, `"declined"`, `"unanswered"`, `"pickup_stale"`, `"delivered"` or
  `"waiting"`.

An entry is `{ id, at, kind, to: [appKey], app?, mail?: { [appKey]: { n, at, state? } } }`. `at` is an ISO time, `app` the
app that wrote it, and `mail` says how many times (`n`) and when it was last handed to an app and what that app answered.

Rules for `due`:
- Only entries addressed to the app, never the app's own, never older than `ttlMs`, never with an unreadable time.
- An entry with kind `todo` is a task. It is handed over again when `againMs` has passed since the last time, at most
  `times` times. Any answer from the app ends it. When any app has accepted or done it, nobody else is handed it.
  An app that is blocked or declined leaves it for the others.
- Any other kind is a message. It is handed over once.
- The input is never changed. Malformed entries are skipped.

Rules for `status`: the furthest answer of any recipient counts, in the order done, accepted, done_without_pickup
(a DONE reported by an app that never picked the task up; recorded, never a clean completion), blocked. `declined` only when
every recipient declined. A task is `unanswered` when every recipient that has not declined was handed it `times`
times. A task with no answer `staleMs` after it was left is `pickup_stale`, so silence escalates instead of waiting
quietly. `delivered` when any recipient was handed it, else `waiting`.
