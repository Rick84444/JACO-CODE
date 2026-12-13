# Local Aura portrait media

The Operator Stage uses a live skinned model and a silent looping IDE background. Keep private media outside the public tree and the repository.

On Windows the media directory is `%LOCALAPPDATA%\JACO\AuraStageMedia`. Set `JACO_AURA_STAGE_MEDIA_DIR` to an absolute path for another location.

1. Place the original `AuraCam333E2-private.glb` in the directory. It takes priority. The supported file is 48,312,052 bytes with SHA-256 `aebeeb56db501f117f0e03ce4b0c16a41abb0fbacdc3cc7c55ae0653c8bbd615`.
2. Existing installations with `AuraCam333E2-G-portrait.glb` retain that fallback. Both candidates require exact size, SHA-256, camera, bones and face controls. The standard renderer remains available if neither passes.
3. Place the silent IDE loop in `background.mp4`. Missing or unplayable video leaves a graphite background. All three fixed routes use the local UI checks.
4. Restart the updated runtime and reload Operator Stage. Verify the canvas reports `avatarVersion=333E2` and `stageBackground=video`, then check a blink and an utterance, minimize and restore. A value of `333E2-G` identifies the fallback. Move the original out of the media directory and reload to return to G.

The portrait uses the existing camera with tighter framing and an adaptive pixel budget. Only Studio00 with its embedded emissive texture receives the skin adjustment. No shape key is edited.
