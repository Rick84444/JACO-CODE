The hair sheet is flat, so its opacity follows the angle between the head's forward direction and the camera: full below 0.17 rad, gone above 0.34 rad. The model's front strands are restored with hysteresis inside the same range.

Framing is a small damped value owned by the body-motion module: close while thinking, speaking or listening and for a few seconds afterwards; full while walking, when idle and with reduced motion.

Chat and activity text are tokenised by a pure module and built as DOM text nodes; no HTML is parsed from model or tool output.

Falsifiers: the hair sheet is visible at a side angle; her boots are hidden while she is idle; model output is interpreted as HTML.
