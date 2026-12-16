# Connect Android and cloud execution to the existing JACO Harness

## Why

Android should be an execution target in its own right, not only a remote for Windows. The same Link experience should let an operator select Android, an existing computer, or a separately enrolled cloud worker while keeping one Aura and one authoritative Gameboard per mission.

## Evidence at baseline

Reviewed main at `5a4ad157332415b9c0c6164be1f0bc6053664f4d`. Existing code includes the Termux shell-side bridge and native HandsOff service/client/plan runner. The existing Link connector and route contract provide authenticated outbound transport, not production proof that either mobile capability is available through Link. The Pixel AVF Debian delivery is a separate Linux environment with a launcher that explicitly rejects Termux. ARM64 release CI does not establish a physical Android run. No cloud execution fleet is claimed.

## Scope

Start with read-only Android capability discovery and one observable Termux:API battery read through the authenticated device route. Extend the same contract with bounded JACO Shell workspace operations and a native HandsOff test-app workflow. Enroll a cloud worker separately with the same logical tools where supported. No new planner, shell over public HTTP, root, cross-app secret capture, automatic target fallback, or change to the AVF installer. Deployments, new capacity and physical installation are separate decisions.
