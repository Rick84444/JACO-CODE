# Reconcile JACO Link validation origin

The existing Render validation service's verified hostname is `jaco-cloud-relay-validation.onrender.com`, but the Windows host connector trusts a different validation hostname. Align the exact allowlist with the repository Blueprint and documentation; retain the production origin and origin-bound pairing. No deployment or permission changes.
