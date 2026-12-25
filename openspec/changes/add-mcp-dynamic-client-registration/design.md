# Design

- `registrable(uri)` returns the assistant name for a pinned return address, otherwise null. It is the only gate for registration, and it requires https, no port, query, fragment or credentials.
- `register` requires `application/json`, at most 4096 bytes, 1 to 5 addresses of at most 300 characters, one assistant for all of them, and `token_endpoint_auth_method` of `none` or absent. The response carries only the sealed `client_id`, the derived name and the accepted addresses.
- `clientFor(clientId)` resolves a pinned metadata-document client first, then a `dcr_` id by unsealing it; it also re-checks that the first address is still registrable, so a change of the pinned list revokes old ids.
- authorize, consent, token and revoke all resolve clients through `clientFor`. Grants record the derived name.
- Why stateless: the Worker never fetches or stores caller-chosen data, no rate-limited store is added, and the address check does the work a client secret would do for a public client.
