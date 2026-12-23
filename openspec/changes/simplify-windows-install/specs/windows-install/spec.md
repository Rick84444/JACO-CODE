## ADDED Requirements

### Requirement: The main Windows download is the full system
The JACO Link pages SHALL offer the full JACO Setup as the main Windows download, and SHALL describe Lite as a smaller alternative.

#### Scenario: New Windows user
- **WHEN** a user presses the main download button
- **THEN** the full JACO Setup is downloaded, without a script the user must run in PowerShell

### Requirement: Setup asks once
Interactive Setup SHALL show one page before installation and SHALL keep automatic start visible as a choice on it.

#### Scenario: Default installation
- **WHEN** a user opens Setup and accepts the default choices
- **THEN** one press on Install starts the installation

#### Scenario: Optional virtual machine
- **WHEN** a user opens Create Aura's computer from the Start menu
- **THEN** its cost is explained and nothing is installed or downloaded before the user agrees
