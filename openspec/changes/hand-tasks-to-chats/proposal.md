# Hand tasks to a chat, and see what became of them

## Why
A task written on Intelligence Connect was a note in the shared memory. No chat was told about it: it arrived only if
the chat happened to search the memory. The owner could not tell a task that was read from one that was not.

## What
- A message can be addressed to an app (ChatGPT, Claude, Meta Muse, Gemini) or to the first of them that answers.
- The next JACO answer to that app carries the message. A task comes back until it is answered, at most three times.
- The chat answers with an ordinary memory note, `RE <id> ACCEPTED|DONE|DECLINED: ...`, so chats with an older tool
  list can answer too.
- The board shows waiting, handed over, taken, reported done, declined or unanswered.

## Limits
An MCP server cannot call a chat. A chat that is not running gets the message when it next uses JACO; the board offers
a link that opens a new chat with a prompt to pick it up. "Handed over" is not proof of reading, and "reported done" is
not verification.
