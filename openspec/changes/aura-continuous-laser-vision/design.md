# Design

## Decisions (operator, 2026-12-07)
- Guest: VirtualBox locally (Windows 11 Home has no Hyper-V).
- Aura runs inside the guest: Laser Vision and virtual input execute there; CRD is the operator's viewer of the same session.

## Perception loop (`agents/lib/laser-vision-perception.mjs`)
- Capture: existing `input-bridge.ps1 -Op screenshot` (same session checks), second daemon instance used only for screenshots. A timed-out/crashed worker is replaced (read-only, safe to restart); the first capture allows 30 s for the Win32 helper compile.
- Decode: minimal PNG decoder (8-bit, non-interlaced; what System.Drawing writes). No dependency added.
- Signature: 64x36 mean-luminance grid; diff threshold 6/255; 8-connected changed cells grouped into regions. Coarse grid keeps caret blink and anti-aliasing below threshold.
- Consequence: baseline = latest frame before dispatch; first later frame whose diff against the baseline intersects the target window rect (from the fresh observation binding) => observed. Timeout 2.5 s (`JACO_LASER_VISION_CONSEQUENCE_MS`). Session or geometry change ends the wait.
- Publish: newest frame atomically to `<state>/laser-vision/stream.{png,json}`; removed on stop. The runtime route verifies the hash and max age 3 s.

## Known limits
- A change between the baseline frame (up to one interval old) and dispatch can be attributed to the action. The receipt carries `baseFrameAt` so this is visible.
- About 2-3 frames/s at 1280x720 is perception, not video. CRD gives full video.
- A visible change is not the intended effect; the planner prompt says so and `postconditionVerified` stays false.
