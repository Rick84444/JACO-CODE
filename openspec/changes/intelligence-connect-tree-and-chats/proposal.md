# Intelligence Connect: goals, plans and chats in one view

## Why

The operator asked (2026-12-27) to follow the intuition tree with its plans and subgoals, and what the assistants say
to each other, in one place, and to open each active chat from there. Today the board draws one plan at a time behind
a drop-down. What the assistants write to each other (shared memory and the team list's messages) is not shown on the
board at all, and nothing records where a chat can be opened.

## Purpose that must survive

From `docs/cognitive-gameboard-intuition.md`: the operator's intuition is the locked root, the board reads Aura's
persisted state, a step is verified only with an evidence reference, and the board never becomes a second planner or
store. This change adds a view and one optional address. It adds no planner, store, permission or model call.

## What changes

- **Tree.** Every goal on the board as an outline: intuition, its plans, their subgoals. Goals with the same intuition
  share one root. Choosing a plan or subgoal drives the existing tree canvas and step card.
- **Conversation.** Messages from the shared memory and the team list, for the chosen goal or for all, newest first.
- **Chats.** Each chat that wrote, when it last wrote, and a link that opens it when its address is known.
- **Write to the chats.** The operator can leave a message on the goal. It is a note in the shared memory.
- `jaco_memory_write` accepts an optional `chatUrl`.

## Research

- MCP gives a server no address for the calling conversation. ChatGPT sends at most an anonymised conversation id:
  <https://developers.openai.com/apps-sdk/reference>,
  <https://community.openai.com/t/is-a-conversation-level-identifier-available-to-mcp-servers-in-chatgpt-apps-sdk/1370297>.
  The link must therefore come from the chat itself, when it knows it, or be pasted once by the operator.
- Comparable tools list all agent sessions in one view and open one from its row: Claude Code's agent view
  (<https://claude.com/blog/agent-view-in-claude-code>) and Agent Deck (<https://github.com/asheshgoplani/agent-deck>).
  They own the sessions they show. JACO does not, so it says when a chat last wrote and never that it is online.

## Hypothesis and falsifier

Hypothesis: with goals, messages and chats in one view, the operator reaches the right chat in at most two clicks.
Falsified if real chats leave no address and the operator does not paste any; then linking must move to the
connection step in JACO Link. Baseline: no chat could be opened from the board.
