## Why
Windows currently discovers releases when its UI is visible and offers a manual installer. An in-place installer can encounter a locked runtime; a background updater must not reproduce that failure or interrupt work.

## What changes
- Add opt-in, local, bounded release discovery while the existing Windows guardian is online, without requiring an open UI.
- Define signed side-by-side payload preparation separately from activation.
- Require a trusted local updater, an exclusive idle lease, probation and rollback before any automatic switch can be enabled.

## Scope
Discovery and artifact verification first. No remote or model-triggered installation, no self-updating guardian, no new privileges, no production activation until target acceptance.
