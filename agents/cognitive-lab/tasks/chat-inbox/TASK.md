# Tool: chatInbox

Write an ES module that exports `function chatInbox({ max = 2, againMs = 600000, times = 3, ttlMs = 604800000, staleMs = 1800000, workStaleMs = 7200000 } = {})`.
It decides which messages an assistant app is handed when it next uses JACO. It returns an object with:

- `appKey(label)`: a stable key for an app name: `"ChatGPT"` -> `"chatgpt"`, `"Claude"` -> `"claude"`,
  `"Claude Code"` -> `"claude-code"`, `"Meta Muse"` and `"Muse"` -> `"muse"`, `"Gemini"` -> `"gemini"`. Other names are
  lower-cased with every run of other characters than letters and digits as one `-`, no `-` at the ends, at most 40
  characters. Anything without letters or digits, or that is not a string, gives `""`.
- `reply(text)`: `{ id, state, text }` when the text starts with `RE <id> <STATE>`, where the id is `m-` and ten hex
  digits and STATE is `ACCEPTED`, `PICKUP`, `PICKED_UP`, `READ`, `BLOCKED`, `DONE` or `DECLINED` (any letter case); `PICKUP` and `PICKED_UP` read as `accepted`, followed by the end, white space or `:`.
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

## Exact chats, one holder and the next route

An entry may also have `toChat` (the name of one chat in the only app of `to`), `notice: { n, at }` and, for a task,
`route: { since?, next: [{ app, chat }], tried: [{ to, toChat? }], check? }`. A `mail` record may have `chat` (who
answered), `answeredAt` and `picked: true` (it took the task at some time). Time limits count from `route.since` when set,
otherwise from `at`.

- `sameChat(a, b)`: names are equal without regard to letter case and to anything but letters and digits; two empty
  names are never equal.
- `address(label)`: `"Claude / Project thread"` -> `{ app: "claude", chat: "Project thread" }`; without `/` the chat is `""`.
- `due(entries, app, now, chat = "")`: an entry with `toChat` only for that chat, also when its own app wrote it.
  Nobody is handed an entry with `route.check`, or a task that somebody `picked` and then answered `blocked` or `declined`.
- `notices(entries, app, now, chat = "")`: only when the caller gives no chat name: the entries with `toChat` that wait
  for that chat and were not handed over yet, oldest first, at most `max`. Given again after `againMs`, then twice as
  long each time.
- `apps(entries, now)`: the apps that have something open, exact chats included, each once.
- `refusal(entry, { app, chat, state })`: why an answer does not count, else `null`. `"ASSIGNMENT_MOVED"` from somebody in
  `route.tried` who is not addressed now, `"WRONG_CHAT"` from another chat of the app, `"NOT_ADDRESSED"` from another app.
  For a task: `"TAKEN_BY_OTHER"` when another chat of the same app holds it (`picked`, or accepted or done), or when another app holds it and
  the state is `accepted` or `done`; `"NEEDS_CHECK"` for `accepted` while `route.check` is set.
- `route(entry, now)`: what to do with a task that has `route` and no `route.check`, else `null`. Nothing when it is done.
  `{ type: "check", outcome }` when work had started: `stopped_after_pickup`, or `work_stale` when an accepted task got no
  answer for `workStaleMs` after `answeredAt`. Otherwise, with outcome `declined` (all declined), `blocked` (all
  declined or blocked) or `no_pickup` (older than `staleMs`): `{ type: "move", outcome, next }` with the first of
  `route.next`, or `{ type: "escalate", outcome }` when it is empty.
- `status` also gives `"needs_check"` (`route.check`, or picked and then declined; only done goes before it), `"work_stale"`
  instead of accepted for a task, and `"read"` before delivered. Reading does not stop `pickup_stale`.
