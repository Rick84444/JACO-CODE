## ADDED Requirements

### Requirement: Standing local access is the operator's own switch

Computer tools for chats SHALL run without a per-chat mandate while standing local access is on. Standing local
access SHALL be on unless the operator turned it off on the local JACO page or with `JACO_LINK_STANDING_ACCESS=0`,
and SHALL NOT be changeable by a chat or by code a chat runs.

#### Scenario: the operator turns it off
- **WHEN** the operator unticks standing local access on the local page
- **THEN** the next `jaco_exec` or file change answers `MANDATE_REQUIRED` and nothing runs

#### Scenario: an explicit read-only choice
- **WHEN** "Computer tools for assistants" is set to Read-only
- **THEN** changes answer `WORKSPACE_TOOLS_READ_ONLY` even while standing local access is on

### Requirement: Home-folder paths stay inside their limits

With standing local access, file tools SHALL accept absolute paths inside the operator's home folder and SHALL
refuse paths outside it, secret names, `.git`, JACO state, protected roots, symlinks and hard links.

#### Scenario: a secret file in the home folder
- **WHEN** a chat reads an absolute path to `~/.ssh/id_ed25519`
- **THEN** the answer is `PATH_NOT_ALLOWED` and nothing is read
