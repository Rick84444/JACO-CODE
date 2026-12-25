# Proposal: add-glass-working-light

## Why
While an assistant writes files through the Harness, no key is pressed, so the glass keyboard looked idle.

## What changes
After a write or edit succeeds, the glass plays the start of the written text (at most 120 characters) over the keys,
with a caption that says it is a playback. Nothing is typed and no key press is reported. The excerpt passes through
the existing status file in the data folder and is removed from it after 6.5 seconds. Secret-looking files and text
(.env, key files, passwords, tokens, long random strings) are never carried. Commands and their output are not shown.

While Harness work runs, a faint ice blue glow pulses along the edge of the glass. It goes out when the work ends.

## Acceptance and falsifier
Accepted when a successful write lights the keys for its text. Falsified if a key lights for a write that did not
succeed, if a secret value appears on the glass or in the status file, or if the excerpt stays on disk.
