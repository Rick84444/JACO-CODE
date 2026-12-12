# Local Aura portrait media

The Operator Stage uses the gray-hoodie portrait with a silent looping IDE background when the approved pair is present on the local computer. The media itself is not part of this repository or installer.

Place the privately supplied `AuraCam333E2-G-portrait.glb` and `background.mp4` in `%LOCALAPPDATA%\JACO\AuraStageMedia` on Windows. To use a different local folder, set `JACO_AURA_STAGE_MEDIA_DIR` to an absolute path for the runtime. Never place the files in the server's public tree. The runtime exposes only the two fixed names, to the local UI. The renderer verifies the model's length, SHA-256 and rig before using it. Missing or invalid media leaves the standard model available; a missing video leaves a graphite background.

For a local smoke test, open Operator Stage and verify the canvas reports `avatarVersion=333E2-G` and `stageBackground=video`. Check that the gray hoodie does not read as black and the dark undershirt remains distinct. Remove the files from the configured directory and reload to roll back the portrait independently of code.