# Gameboard work roles: next-in-line development work for many agents

## Why

Several chats and models work for the same operator. Today each has to be told exactly what to do, and two can
build the same thing. A development task also needs two independent minds: one writes the tests, another the code.
The operator wants agents (including scheduled chats) to be told only "take the Gameboard's next task".

## What changes

The runtime tool workshop (`runtime/src/server/connected/toolWorkshop.mjs`) stays the single owner of development
work. It gains **assignments**: a task described by a spec, on a Gameboard goal, moving through roles:

1. `TESTS`: someone writes the hidden review (`review.mjs`). It is accepted only if it loads, has at least three
   cases and at most a quarter of its cases pass against two negative controls: an empty module and a module whose
   entry function does nothing.
2. `CODE`: someone else makes a module pass the review: a chat with `jaco_develop_submit` (failures come back, up
   to six submissions), or the computer's model in the existing loop, whose tool is verified again against the
   assignment's review before `DONE`. The author of the tests may not take this role.
3. `DEBUG` (after code fails within its limits): a third look decides whether the code or a test is wrong. Neither
   the developer nor the debugger can change the tests: a test verdict sends the assignment back to `TESTS`.
4. `DONE` when a module passes and is promoted; `BLOCKED` after three rounds, for the operator.

`next({ agent })` hands out the oldest open role with a 15-minute lease (expired leases reopen; an agent gets at
most one role at a time). `submit` takes the role's work. The computer can fill roles itself with the signed-in
CLIs (`cliBrains`): a test-writer model (default Codex) and a developer model (default Claude).

Surfaces: MCP `jaco_develop_next` and `jaco_develop_submit` (and `jaco_develop_start` with a spec and no review
creates an assignment); runtime link routes; the Gameboard goal panel creates assignments and shows their stage.
Every stage change is written to the goal's shared memory.

Model execution follows the existing workshop opt-in: the computer's models take roles only while
`JACO_EXPERIMENTAL_TOOL_WORKSHOP=1`, and chats reach assignments only with the remote opt-in. A computer role that
was running when JACO stopped is handed to chats and never restarted automatically. The new MCP tools need runtime
0.25.8, which the release must bump to.

Agent identity is the chat name the agent gives (`chat`) or the CLI provider: separation of roles is advisory
between chats, enforced only between computer models. Budgets stay per job; nothing grants new permissions.
