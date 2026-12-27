# Design

Question: how does a task reach a model in a chat, when only the chat can start a call?

| Alternative | Why not |
| --- | --- |
| Ask chats to read the memory first | This is today's behaviour. Baseline: no delivery, no trace of it. |
| A separate inbox tool | The chat must still choose to call it, and new tools are hidden until the client refreshes. |
| Server push (MCP notifications, sampling) | The gateway is stateless HTTP and the clients do not turn a push into a model turn. |
| Messages on ordinary tool answers | Chosen. |

Prior work: in-context messages in MCP tool responses
(https://dev.to/mattcretzman/building-in-context-messaging-into-mcp-tool-responses-40kb) appends after the answer,
limits per call and stops after three deliveries. MCP Agent Mail (https://github.com/Dicklesworthstone/mcp_agent_mail)
has explicit acknowledgement. JACO combines them and differs on identity: the app comes from the connection's own
sign-in, never from a name in the text.

- `lib/chatInbox.mjs` holds the rules and nothing else. It was specified as the Cognitive Lab task `chat-inbox`; its
  hidden tests run in the lab sandbox, include negative controls, and check the shipped module in CI.
- `sharedMemory.mjs` stays the only store. Recipients and hand-overs live on the entry.
- The computer adds only the names of apps with waiting messages to a link answer. The gateway fetches the text in a
  second call, only for the named app and only with the memory scope. Nothing waiting costs no extra request.
- A failed hand-over never affects the answer it travels with.
- `fromOwner` is true only for messages written on JACO's own page. The answer says that a message grants no
  permission; approvals and mandates are unchanged.
- Compatibility: an older computer never names waiting apps and ignores the new fields; an older gateway ignores the
  names.

Falsifier: a real chat uses JACO after a task was addressed to its app and the task is not in the answer, or the board
does not change after the chat's reply.
