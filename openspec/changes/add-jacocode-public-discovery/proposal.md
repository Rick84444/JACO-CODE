# Add JACOcode public service discovery
Expose a read-only tool in the existing Connect MCP server that checks the canonical public JACOcode service catalog and discovery documents. An external agent needs accurate information about what is actually reachable, not a local repository snapshot represented as a live offering. No public remote MCP deployment or new execution authority.
Acceptance: a real tool call returns observed public metadata or explicit unavailable/invalid states; a forged, truncated, redirected, or absent catalog never yields services. No credentials, writes, or arbitrary target URLs.

Extend the existing agent directory with a guided cross-client connection path and an anonymous, fail-closed read-only OAuth bridge check. Do not equate public metadata with an authenticated customer account or verified client. Reuse the canonical site/Link/OAuth routes and require owner-approved OAuth grants for each client.
