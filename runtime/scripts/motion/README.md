# Recorded face performance — first stage
An optional local performance library for V31, separate from TTS. This is **not** motion matching, full-body capture, head retargeting or a verified photorealistic performance. No bundled actor footage, no camera permission request, and no new provider.

## Record
Use your own consenting performer and authorized source; no ripped GTA/Emma footage. Make separate 6–15 second constant-frame-rate clips of natural resting, attentive listening, and silent conversational reactions. Frontal, unmirrored, evenly lit, shoulders relaxed. Include natural blinks and varied expressions, not exaggerated acting. Record multiple takes. Keep all source video private.

## Extract offline
In an isolated Python environment install the official MediaPipe Tasks and OpenCV packages after confirming versions and model terms. Obtain the official local Face Landmarker .task model; its model license is separate from the SDK. No auto-download. See https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker?tab=Python and https://github.com/google-ai-edge/mediapipe/blob/master/LICENSE .

Example:
```
python runtime/scripts/motion/capture-face.py authorized-listening.mp4 --model face_landmarker.task --mode listening --output listening.json --authorized-video
```
The extractor rejects missing detections, variable/unsupported nominal frame rates (operator must ensure constant frame rate), missing named scores and out-of-range durations. It stores only 15 time-stamped morph values, no image, audio, names or location. JSON inputs still require explicit rights and local handling. To combine several output files, merge their clips arrays with unique IDs, preserving the exact channel order and schema (max six clips). Inspect original/derived data privately.

Install the vetted JSON **locally**, outside the repository and public/static directories. Set JACO_RECORDED_MOTION_FILE to its absolute local path in the runtime's approved configuration. Restart the existing runtime and reload the UI; do not start a parallel production runtime. The API uses the existing local same-origin guard, does not accept paths from the browser, and returns only validated clip data with no-store caching. Remote UI clients fall back. Unset the configuration and restart to revert. Never commit the recording or derived personal motion data. The runtime validates the entire asset before enabling it. An absent, corrupt or missing-mode file uses the procedural fallback; explicit TTS remains the mouth owner. No automatic recording or remote uploads.

Inspect data-recorded-motion and data-recorded-clip in the actual canvas. Check 30–60 seconds at rest, during listening and Swedish speech; track face fidelity, naturalness, blink/eyelid overlap, transition continuity, frame intervals, and verify missing-file fallback. Test with the real V31 GLB. Synthetic fixtures establish the playback contract, not capture quality. The extractor and real local clips have not yet been executed here. The next stages are measured shoulder/arm/torso capture with target-specific retargeting, contact constraints, natural head motion, motion matching/inertial transitions, and device profiling.
