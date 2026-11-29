## Why
The operator wants the model to direct Aura's whole body, not only a fixed list of nine gestures, and finds her walk and speech robotic.

## What Changes
- A bounded motion language: the model may compose up to four steps per reply from named actions with small numeric parameters (direction, amount, duration), for example `turn left 30`, `step right`, `lean in`, `look up`, `hand heart`, `think`, `nod 2`. Every value is clamped; unknown words are dropped.
- The body rig executes these as poses blended on its existing clock; walking gains arm swing and torso counter-rotation.
- Speech: mouth shapes come from the spoken text's sounds (existing speech timeline) when audio analysis is unavailable, not only from loudness.

## Impact
Presentation only. No joint coordinates, code, tools, device movement or permissions come from the model. Reduced motion still freezes the body.
