# Keep the computer connected to Link
Three faults in the Windows host connector could leave a paired computer unreachable:
- Any HTTP 403 at the handshake deleted the pairing, also when it did not come from the relay.
- A 4xx other than 401, 403 and 408 showed RECONNECTING without planning a new attempt.
- A connection that died silently (sleep, changed network) could stay CONNECTED.
