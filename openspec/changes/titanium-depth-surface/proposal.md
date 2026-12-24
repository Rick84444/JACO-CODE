## Why
The operator asked for a metallic titanium grey workspace with depth: glowing frame lines that stand still, shadows that move, and one faint wave behind everything. The chat's old backdrop redrew dots in script on every frame and was barely visible.

## What Changes
- One CSS-only backdrop, `TitaniumField`, behind the workspace and the Gameboard. It replaces the scripted dots.
- Raised plates get a fixed metal line and glow; the shadow under them drifts with the wave.
- Status colours keep their meaning.

## Impact
Presentation only. No new tool, permission, network call or stored data.

Falsifiers: a frame line moves; text on the backdrop falls below 4.5:1 at the brightest point of the wave; main-thread time rises; anything moves with reduced motion.
