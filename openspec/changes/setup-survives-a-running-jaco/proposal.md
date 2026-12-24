# Setup survives a JACO that starts again

## Current state
Setup stops JACO once and then copies files for several minutes. `tools\node\node.exe` comes near the end. On 23 December 2026 a real upgrade to 0.25.15 failed: JACO was started again during the copy, `node.exe` was locked, and Setup rolled back. The rollback removed newly added files but kept the ones already overwritten. 51 files were missing and JACO could still be started in that state.

## Target and acceptance
Nothing can start this installation's JACO while Setup replaces files, whichever version is installed. If Setup still has to give up after it began copying, the unfinished installation cannot start, and running Setup again repairs it.

## Falsifier
The change fails if a program that starts JACO's Node every few seconds makes an upgrade fail or leaves a file missing, if a half replaced installation can start, if Setup stops a process without consent, or if a Setup that is refused or cancelled before copying leaves JACO unable to start.
