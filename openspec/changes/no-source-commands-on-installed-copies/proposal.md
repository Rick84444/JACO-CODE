## Why
Since #721 the GitHub control inbox starts by default. Only Lite was exempt, so a Setup installation without a repository of its own reads commands from the maintainers' repository, for example when GH_TOKEN is present on the computer.

## What Changes
- An installed copy (no `.git` beside JACO's own code) has no default control repository. The inbox stays off with a readable reason and makes no Git or network call.
- A source checkout and a repository chosen with `JACO_GITHUB_CONTROL_REPO` work as before.

## Impact
An installed computer that relied on the default must set `JACO_GITHUB_CONTROL_REPO`.

Falsifier: an installed copy without that setting contacts any repository.
