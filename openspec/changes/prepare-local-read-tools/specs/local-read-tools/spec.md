## ADDED Requirements
### Requirement: Typed local observations
The runtime SHALL offer explicit, parameter-minimal local readers for the current Node version, isolated file fixture metadata and the runtime's own health.

#### Scenario: An out-of-scope request
- **WHEN** a caller supplies a path outside the fixture, a symlink, extra parameters, a command or URL
- **THEN** it receives neither file content nor an external request nor private error details

#### Scenario: Valid scoped file observation
- **WHEN** a caller requests a regular single-link fixture basename within the configured directory
- **THEN** only the name and size in bytes are returned