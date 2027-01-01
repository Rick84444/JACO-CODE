# Every account gets every tool, for its own computers

## Why
Since 2026-12-21 the gateway showed ten tools and hid 23 that had no verified live receipt. A tool that nobody can call never earns a receipt, and the owner had to open a 15-minute grant for one chat at a time. The computer already decides what a chat may do, so the hiding added a second lock without adding a decision. The operator asked on 2026-12-29 that every account has the same tools, each in its own account.

## What changes
- Signed-in accounts see and can call every tool, in every chat, without a new share or a time limit.
- `jaco_account` reports which tools have a verified live receipt and which do not. Nothing is hidden.
- A window chosen by the owner, or an open reviewer lease, still limits the tools it names while it lasts.

## Boundaries that do not change
- An account reaches only its own paired computers. A foreign computer id is refused before anything is sent.
- OAuth scopes, the computer's own access setting and mandates, payment and deletion checks, and at-most-once request ids still apply.
- Seeing and acting on the screen needs the current terms. A state that cannot be read is reported as such, never as a refusal.
- Tools that need a newer JACO, or the tool workshop when it is off, say so.
