# Simplify the Windows installation, not the system

## Current state
Since #740 the main download gives JACO Lite, a smaller system, through a script the user must right-click and run with PowerShell. The Start JACO button and Start menu text on the same page belong to the full Setup. Setup shows an information page, four choices (one creates a virtual machine) and a summary page before it installs.

## Target and acceptance
The main buttons download the full JACO Setup. Setup shows one page before installation, and its button says Install. Programs that start by themselves remain a visible choice. The virtual machine stays available from the Start menu and asks before it downloads anything. Lite stays available as a named, smaller alternative.

## Falsifier
The change fails if a main download button gives Lite, if Setup needs more than one press before it installs on a clean computer, if automatic start is enabled without being shown, or if any capability of the full system is removed.
