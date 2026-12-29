# Design

Question: how can a task reach one chat when the server only knows which app is calling?

| Alternative | Why not |
| --- | --- |
| One sign-in per chat | Chats in one app share the connector's sign-in; the owner cannot separate them. |
| A code JACO issues per chat | The chat must remember it across summaries, and it is still self-reported. |
| Show the full task to every chat in the app | Today's behaviour; the wrong chat takes it. |
| The chat states its name, others get a notice without the task text | Chosen. |

- `runtime/src/lib/chatInbox.mjs` still owns the rules and is specified by the Lab task `chat-inbox`. The shared memory
  is still the only store. No new inbox, store or tool is added.
- `route` on a task holds who is next, what was tried and why. Tasks saved before this change have no `route` and are
  never moved or escalated by it.
- Moving is allowed only while nobody has picked the task up. After a pickup the outcome is unknown, so silence, a
  block or a refusal asks for a check instead.
- A former recipient that reports DONE after the task moved stops the new assignment until somebody has checked.
- Compatibility: the gateway sends the app and the chat in separate fields. An older computer ignores the chat and the
  answer then shows that the exact chat was not addressed.

Falsifiers: another chat of the same app can take or finish the task; a picked-up task is handed to somebody else; a
task with a next recipient stays after the time limit; a task is saved for nobody without a warning.
