# Aura V37 — skin & cloth experiment

Status: **experimental; not deployed; binary asset not included**.

The candidate produced on 2026-12-01 uses V36.2 as a baseline, separate skinned garment panels with lapels and buttons, independent albedo/normal/roughness maps, and a bounded spring for the clothInertia morph channels. The existing suit is a fit proxy; hidden skin may be incomplete. This is not a physical sewing pattern or a cloth collision solver.

The isolated module and its two tests are included here. Run:
```sh
node --test runtime/experiments/aura-v37/clothInertia.test.mjs
```

The generated GLB, source/texture archive, pattern crops and CPU previews are delivered separately to the operator; neither binary is present in this commit. No claim of full reproducibility or runtime deployment is made. Verify the SHA-256 values before any future import.

| Artifact | SHA-256 |
| --- | --- |
| Aura-V37-cloth-experiment.glb | `7a9b80177f9767bff1b8254731001c69a9e86266825dca96c0954b23b7509615` |
| Aura-V37-skin-cloth-kit.zip | `08affeaa9b6f154d674a3a17c547b2cb216bad57a9b0192c778de95da82b3fb6` |
| Aura-V36.2-curved-photo-chat.glb (baseline) | `b93e71aa596a164d90f4ae716d0066ee5315f26dcab8d25226c4c42fcf56de6c` |

Observed build report: 14 garment components, 7,367 added triangles, 67 joints, 505 original accessors unchanged, 121 animation samples. Maximum skin weight error 1.1920928955078125e-7. Independent importer reported 38 geometries. CPU previews use simplified directional lighting, not full PBR. Two spring tests passed in the authoring environment on 2026-12-01.

## Promotion gate
- Transfer exact GLB and source archive and verify hashes.
- Check front, side, rear and motion in the actual JACO renderer.
- Check fit, seams, clipping and collision during arm/torso movement.
- Check runtime materials, preserve authored garment meshes, bind spring only to clothInertia channels, verify facial morphs and frame time.
- Keep production V31 pin and fallback intact until separate visual acceptance. No runtime wiring, loader changes or binary asset activation in this experiment commit.
