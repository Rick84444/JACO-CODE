# Agents learn from the Gameboard's shared memory

## Why

Chats write decisions, facts and results to the shared memory (`runtime/src/server/connected/sharedMemory.mjs`),
mostly tied to a Gameboard goal. Only chats read it back. Aura's missions see the goal's Gameboard comments but not
this memory, and the tool workshop neither reads it nor reports what it learned to it. What one agent learns does
not reach the others.

## What changes

- The shared memory stays the single store. It gains `forAgent({ goalId })`: a bounded, read-only selection (the
  goal's latest entries plus the newest decisions and facts) with clipped text.
- Aura missions: the runtime's mission preflight context carries `sharedMemory`; the planner prompt shows it as
  untrusted notes, after the mission's own context and never above the contract.
- Tool workshop: a job is given the same selection for its goal as hints in the developer prompt (recorded in the
  journal by hash), and a finished job writes its outcome (`result`) and its verified lessons (`fact`, only from
  an accepted, promoted tool) back to the shared memory with source `tool-workshop` and the job's goal.
- Chats already read and write it through `jaco_memory_read` / `jaco_memory_write`; no change.

No new store, no new permission: memory is advice. It cannot widen a mission's tools, approve anything or change
the locked strategic root. The operator's private long-term vision is not in the shared memory and is not read.
Secrets are already refused on write.
