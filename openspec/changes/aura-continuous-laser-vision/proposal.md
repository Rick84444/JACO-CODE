# Aura continuous Laser Vision on her own virtual Windows machine

## Why
The intended design was a separate virtual Windows desktop for Aura with her own virtual mouse and keyboard, a persistent Chrome profile, continuous visual perception (LASER VISION) that notices changes and checks the effect of each action, and an operator view of her working. What shipped is mission-bound PNG screenshots: perception happens only when the planner asks for a screenshot, and the operator view polls stills every 2.5 s. The guest path also assumed Hyper-V, which the operator's Windows 11 Home host does not have.

## What changes
- LASER VISION becomes a continuous perception loop in the desktop executor: read-only capture on its own bridge worker (never queued behind input), in-memory frame ring, grid-based change detection with changed regions in screen coordinates.
- Every dispatched raw mouse/keyboard input gets `visualConsequence` in its receipt: whether the target window visibly changed after dispatch, where, and how fast. It never sets `postconditionVerified`.
- The operator's Windows Desktop panel shows the continuous stream (about 2-3 frames/s) whenever the executor runs, falling back to the latest mission screenshot.
- VirtualBox guests are accepted as Aura's sandbox (`JACO_AURA_DESKTOP_SANDBOX=virtualbox-guest`, identity `innotek GmbH` / `VirtualBox`) alongside Hyper-V.
- Chrome Remote Desktop remains the operator's full-video viewer and takeover path into the same guest session. Aura acts inside the guest; she does not drive the CRD client and never uses the operator's own mouse.

## Not changed
No new approval gates. Existing screen-view opt-in and mandate checks are reused as they are; continuous perception is on whenever virtual input is allowed (`JACO_LASER_VISION_CONTINUOUS=0` turns it off).
