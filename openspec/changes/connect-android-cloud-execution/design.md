# Design: one Aura, explicit execution targets

## Reuse

- `site/jacocode.com/link-protocol.mjs` and `runtime/src/server/connected/jacoLinkHost.mjs`: evolve the existing account-bound, outbound Link contract; keep Cloudflare as ingress/relay. A green relay is not an executor.
- `runtime/src/server/bridge/androidLocalBridge.ts`: local Termux bridge. It currently accepts executable names and argument text; that is not a sufficient remote authorization boundary. Do not expose this entrypoint or forward strings. Reuse local adapters only behind typed, operation-specific validation and device-scoped authorization.
- `runtime/src/server/android/handsOffClient.ts`, `handsOffPlanRunner.ts` and the existing Android native app: use the existing accessibility and receipt machinery rather than a second controller. User enables the Android service and grants an expiring mandate for named app packages. Verify the intended UI outcome instead of relying on a changed snapshot hash alone.
- `lite/START-PIXEL-TERMINAL.sh` stays AVF Debian only. Keep its VM boundary and packaging unchanged.

## Targets

- **Android / Termux:** provide a local Android companion entry to activate the existing runtime when approved and enabled. Termux:API is for explicitly granted device functions (first: battery). Launching a Termux process from a different app uses a separate integration and consent boundary, not the Termux:API add-on itself. Probe unavailable add-on, feature approval and Android service state separately. Never assume a persistent background process or treat offline as a completed run.
- **Cloud:** enroll the existing JACO runtime in an isolated Linux worker environment. Persistent workspace and time/resource ceilings are required before long-job acceptance. It can execute jobs while the phone is unavailable. It cannot act as the phone or inherit phone permissions. Cloud use is explicit and opt-in per job/plan; no provisioning or spend in this change.
- **Windows:** existing connection, semantics and UI remain intact. Capabilities are discovered per selected device; visibility never grants access.

## JACO Shell and receipts

Start with a named Git-status preset and scratch-file write/read-back. Expand by adding local workspace presets, streaming output, durable job status and cancellation through the same mandate/receipt contract. No raw remote shell, no agent changes to its own policy, no privilege escalation. Use an owned demo project and no outbound network in the first shell acceptance. Store one mission ID before acknowledging intake; bind the route, target/device, scope, result and evidence to it. Failure, unavailable, interrupted and unknown remain distinct. A lost result does not trigger a repeat or a move to another device.

## First proof and falsifier

Use one physical Android device and the existing Link UI with Windows unavailable. The same paired device in Link and its local runtime must agree on identity and receipt ID. Compare a Termux:API battery result with Android's battery UI (allow normal short-term percentage variation, track time); disable the capability and verify that the same probe returns unavailable, not zero or cached success. A routed request or fixture alone fails the acceptance test. For later cloud and shell tests, use the same scratch task and record target, source SHA, exit status, artifact hash and elapsed time. Compare on matched inputs. Report Android process interruption honestly rather than forcing identical platform results.

## Implemented first slice

The existing authenticated `jaco_computer_health` call is the initial read-only carrier. On a Termux runtime with `JACO_TERMUX_BATTERY_SHARE=1` configured in the runtime environment on-device (restart the runtime to apply a configuration change), the explicit health endpoint runs one fixed `termux-battery-status` probe. Periodic Link health broadcasts do not sample it. The optional report contains a source, measured/unavailable state, percentage and measurement time when valid. No Android permission is granted by JACO; missing or denied access yields no percentage. This first slice does not publish a new device capability advertisement, write a Gameboard receipt, or add battery rendering to the Link page.
