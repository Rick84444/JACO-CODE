# Design

First remove implicit cancellation from dispatch reconciliation, preserving explicit operator stop and unknown-outcome safeguards. Further tool registration and Gameboard integration require migration of existing contracts and remain pending.

Blueprint is a bounded dispatch-time snapshot of the existing graph, carried in the existing mission metadata and planning context. It is not authoritative or a live revision. Existing lease and receipt handling remain authoritative.

Allow disabling an expired ChatGPT plan locally without reconnecting; enabling still requires a connected session. This recovers conflicting model settings without removing the stored account.

Local IDE document visits open the same-origin Desktop iframe. Recognized other JACO releases on the configured runtime port stop the launcher from starting a second runtime. This does not discover manually launched runtimes on other ports.
