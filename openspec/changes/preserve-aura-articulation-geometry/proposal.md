# Preserve approved Aura articulation geometry

## Problem
The operator reports worse realism after merged PR #472. The load-time face warp in applyOfficeLook applies the body mesh's UV-derived coordinate frame to every skinned mesh's base positions, including teeth/tongue, without transforming relative morph deltas or validating the other mesh coordinate systems. Unit tests cover the warp in isolation, not lip contact in the warped mesh. This is a credible regression mechanism, not a proven explanation for every reported visual defect.

## Hypothesis
Keep the pinned V40 geometry and facial morph targets intact. Retain the independent skin, lighting and gaze changes for controlled comparison. Do not globally revert PR #472, the dialogue interruption work or approval UI.

## Design
Remove automatic load-time face-shape warp and its unused helper/test code. Preserve source GLB and all base/morph position buffers. Face-shape redesign, if needed, belongs in an offline authored asset revision with coordinated retargeting and measured lip contact. Existing material and normal corrections are separate and outside this patch.

## Verification
- Actual tests must confirm the production look pass contains no position-writing warp, and that base/morph positions remain unchanged in a fixture with non-zero morph deltas.
- Compare neutral, AA, PP/MB and FV frames of both revisions with fixed camera, speech, lighting and laptop; report visible result separately from source/unit evidence.
- Preserve all current speech/turn-taking and installation behavior. Run existing office look and speech tests, affected CI. Do not merge until relevant CI and laptop visual verification are obtained.

## Tasks
- [x] Identify uncalibrated geometry mutation in main source and verify PR #472 merged.
- [ ] Remove runtime warp and add regression coverage.
- [ ] Run targeted tests.
- [ ] Compare real target-host rendering and confirm improvement with operator.
- [ ] Merge only when release gates pass.

Related: #470, #472. No new runtime or dependency.