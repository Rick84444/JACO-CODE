## Decisions
Select the portrait only on the webcam path. Check size, SHA-256 and required joints before use. Replay calibrated right-arm and finger quaternions with a temple morph and a separate hair follow channel. The motion is authored rather than a collision simulation. Reuse the current speech timeline, local engine endpoint and stored user selection.

## Installation
On Windows run runtime/tools/install-aura-local-voice.ps1 with Python 3.12. Select Alma from the voice list if another engine was previously saved. The model comes from the Piper voice distribution (sv_SE-alma-medium). Set JACO_PIPER_STYLE=neutral before starting the runtime to disable expressive processing. The model is not bundled.

## Limitations
Atlas lighting is calibrated for the front camera. Review extreme head angles and rapid transitions manually. The local chuckle uses variations of a synthesized vowel.
