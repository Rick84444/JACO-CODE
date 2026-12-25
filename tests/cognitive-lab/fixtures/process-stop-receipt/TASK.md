# Exact process stop receipt
Given the requested PID, name and opaque process birth token, accept a receipt only if DONE, verified, terminated, and all three identities match. Names normalize case and .exe. No network, process control, environment or filesystem access is needed for this pure predicate.
