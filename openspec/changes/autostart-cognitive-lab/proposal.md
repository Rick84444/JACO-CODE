# Autostart the Cognitive Lab

## Why
The operator wants the lab active without granting a lease. The panel buttons also cannot work when GATEWAY_TOKEN is set (401).

## What changes
- The runtime issues the existing zero-cloud lease at start and runs the remaining cycles (max 33).
- The panel drops the Grant, Run and Stop buttons; runtime pause and emergency stop still halt the lab.
- Opt out with JACO_COGNITIVE_LAB_AUTOSTART=off. HTTP authorization is unchanged.
