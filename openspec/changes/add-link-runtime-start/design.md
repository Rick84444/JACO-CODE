# Design

Reuse the existing `projectDesktopStart` status contract and `jaco://start` handler. Link does not introduce a second startup service. Keep the existing setup and wake paths under the primary action. The button invokes the protocol only in a Windows browser; a mobile browser retries the account connection. A protocol click is a request, never proof. Only a successful `/api/runtime/identity` reply for the selected host clears the disconnected view. An identity failure stays visible across polling.
