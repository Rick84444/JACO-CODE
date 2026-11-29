# ADDED Requirements

### Requirement: Durable development continuity
The workstream SHALL preserve a plan and evidence-bound handoff in GitHub for every material development iteration.
#### Scenario: An iteration stops before completion
- **WHEN** an activation reaches its execution limit
- **THEN** the next activation SHALL read the last recorded base/head SHA, unfinished tasks, actual CI status and next action before changing code.

### Requirement: Verified delivery
The workstream SHALL distinguish inspected code, automated tests, exact-revision CI, target-host evidence and approved release.
#### Scenario: CI is green but the live client is untested
- **WHEN** automated checks succeed without live client acceptance
- **THEN** the capability SHALL remain unverified for live operation and SHALL NOT be released on that evidence alone.

### Requirement: Canonical execution ownership
Cloud and local integrations SHALL reuse existing canonical Aura responsibilities without duplicating mission authority.
#### Scenario: A user requests an installation
- **WHEN** an authorized client provisions a workspace
- **THEN** the system SHALL identify its intended isolated runtime and preserve its operator mandate.

### Requirement: Account-bound access
OAuth and workspace access SHALL validate authority and resource ownership before disclosure or mutation.
#### Scenario: A foreign account requests another workspace
- **WHEN** the resource owner does not match the verified principal
- **THEN** the system SHALL deny access without disclosing private data or dispatching work.

### Requirement: Safe lifecycle
Provisioning and updates SHALL be bounded, idempotent and recoverable; uncertain writes SHALL NOT be blindly repeated.
#### Scenario: Provisioning response is lost
- **WHEN** an external resource creation outcome is unknown
- **THEN** the system SHALL reconcile actual state before any new creation attempt.

### Requirement: Cost and financial authority
New paid resources, live customer charges, production release and advertising spend SHALL require explicit owner approval; approved resource ceilings SHALL be enforced before dispatch.
#### Scenario: Budget is missing or exceeded
- **WHEN** an operation could create an unapproved financial commitment
- **THEN** the system SHALL deny the operation and report the required decision.

### Requirement: Customer acceptance
The product SHALL demonstrate authorized onboarding, Android IDE access, real mission evidence, reconnect, isolation and data lifecycle before public release.
#### Scenario: Pilot user completes onboarding
- **WHEN** an authorized test user completes the supported customer journey
- **THEN** the system SHALL retain evidence for each acceptance criterion without exposing credentials or customer content in Git.
