# Optional Aura portrait in private JACO Link

The chat uses the existing paired-device WebSocket to read a dedicated still
portrait. It does not expose a GLB, capture a screen, operate a camera, save the
image in browser storage, or add a public asset to the Cloudflare site.
Both Cloudflare Link and the Windows runtime require the matching allowlist.

On the intended Windows installation, opt in only after choosing an approved
render of that installation's real Aura. Save the single-frame, metadata-free
WebP to `<JACO workspace state root>/.jaco/link/aura-preview.webp`.
The state root here is where JACO Link already stores its local pairing state;
it does not change with the project opened in the GUI.
Use at most 768 × 768 and 96 KiB. WebP must contain exactly one VP8/VP8L chunk;
animated or extended WebP (including metadata) and redirected files are rejected.
Do not place this file under a website asset directory or commit it to Git.
Set `JACO_LINK_AVATAR_PREVIEW=1` for that runtime. Removing the file or
disabling the flag stops serving the portrait. Until then, the interface shows
the existing neutral Aura light with an explicit unavailability label.

The portrait is visible to the same signed-in Link account on all paired
browser sessions for that device. The relay uses the existing encrypted TLS
transport, not end-to-end encryption. The current view is a still; it has no
GLB rendering, live expressions, audio or lip sync.

Verify: `node --test tests/nova/jaco-link-avatar.test.mjs`.
