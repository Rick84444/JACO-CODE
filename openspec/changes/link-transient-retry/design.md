# Design
Detach the failed candidate before closing it. Reuse the host retry timer for 408 and 5xx. Ignore stale callbacks including stale credential refusals. Preserve explicit stop and current authority refusal. Test injected socket events without a relay.
