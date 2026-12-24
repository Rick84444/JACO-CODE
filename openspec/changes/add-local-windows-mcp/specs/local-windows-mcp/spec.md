## ADDED Requirements
### Requirement: Installed JACO local MCP has no public listener
Windows Setup SHALL package a stdio server with its bundled Node runtime and existing Aura. No cloud relay, OpenAI API key, inbound port or additional daemon shall be required for a supported local desktop client.
#### Scenario: Discovery and one safe call
- **WHEN** a supported local client authorizes and starts the packaged plugin
- **THEN** it shall discover only jaco_identity and return bounded identity evidence for the matching installed build on loopback.
#### Scenario: Wrong runtime is active
- **WHEN** the local runtime is unavailable or reports a different source commit or version
- **THEN** the tool fails without using an alternate host or disclosing local credentials.
