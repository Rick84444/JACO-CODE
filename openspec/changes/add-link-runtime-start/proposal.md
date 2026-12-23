# Add one-button runtime start in Link

## Current state
Link shows setup and wake controls when a paired computer is disconnected. The installed Windows Desktop already registers `jaco://start`, but Link does not offer that launch path.

## Target and acceptance
The disconnected Link view gives one prominent action. On Windows it requests the installed Desktop launch; on other devices it retries account connection. The page shows the exact observed state and never marks runtime connected until its identity response is verified. A failed or unconfirmed launch remains visible with a next step.

## Falsifier
If an offline account heartbeat, a protocol click, or a failed identity request makes the UI show Connected, this change fails.
