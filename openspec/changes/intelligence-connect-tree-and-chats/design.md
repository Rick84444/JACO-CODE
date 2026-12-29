# Design

- `sharedMemory.mjs` stays the only store. An entry may carry `chatUrl`; the operator's own links are kept beside the
  entries under `chatLinks`. The operator's link wins over an address a chat reported.
- `lib/chatLink.mjs` accepts only https addresses of a real conversation on known assistant hosts, without
  credentials or port. An assistant can write to the memory, so an open list would let it put any link on the board.
  A refused address never loses the note; the gateway answers `chatLinkSaved: false`.
- `boardConversation.mjs` joins memory entries and team messages. An unreadable team list is reported, not hidden.
- `lib/intelligenceTree.mjs` is pure: it groups plans, orders subgoals and links messages to goals. `VERIFIED`
  without an evidence reference is shown as reported, by the same rule as the canvas.
- Older runtimes ignore `chatUrl`, so the new gateway works with the previous version. Newer runtimes work with an
  older gateway, which simply never sends it.
- Writing a message or a link needs JACO's own page (same origin). A chat or a remote call is refused.

## Subgoals from the intuition

A goal's plan holds executable steps, and an instruction on the operator's own project is one step on purpose
(`planOperatorGoal` does not re-strategise it). The board therefore had nowhere to show what must be true to reach the
goal. Planned moves cannot carry it: the scheduled board offers every READY move to an executor.

- Subgoals are notes on the goal in the shared memory, `{"subgoals":[...]}`; `lib/subgoals.mjs` folds them, oldest
  first. No new store, planner or tool. Older runtimes save the same note and show it as text.
- Chats propose. The operator's own wording and placement are not overwritten by a chat, and only the operator can
  shorten the intuition; the original text stays readable.
- A chat's "done" is shown as reported, never as verified, with or without evidence text.
- The tree starts no work. Verified execution remains in Aura's plans, shown below it.

Not included: starting or steering a chat from the board, and presence. Neither can be observed today.
