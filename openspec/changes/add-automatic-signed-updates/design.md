# Design

- Trust root: Ed25519 pins in `trustedUpdateKeys.mjs`. Anyone holding `JACO_UPDATE_SIGNING_KEY` (or able to
  change workflows on main) can ship code to every installation. Protecting main and the secret is the control.
- Manifest lifetime is at most 400 days (was 7). Replay stays bounded by "strictly newer only".
- Idle = no mutating `/api` request running or in the last 10 minutes, and no claimed or running mission ticket.
  Unknown (runtime unreachable, unreadable history) means do not install.
- A version that was rolled back is never retried automatically; other failures retry after 6 h, at most 3 times.
- Lite never restarts a session. The running build is left in place; a staged build that fails `--check` is rolled back,
  and a build staged once is not forced back after a manual `jaco-lite rollback`.
- A pointer to a side-by-side build is followed only when it is newer than the installed Setup.
- Existing installations have no updater code: they update by hand one last time.
