## ADDED Requirements

### Requirement: The same tools in every account
The gateway SHALL offer every scoped tool to every signed-in account and SHALL limit each call to that account's own computers.

#### Scenario: Ordinary account
- **WHEN** a member lists tools in any chat
- **THEN** the list equals the owner's list and needs no separate grant

#### Scenario: Computer of another account
- **WHEN** a call names a computer that the account has not paired
- **THEN** it is refused and nothing is sent to any computer

### Requirement: Verification is stated, not enforced by hiding
The account response SHALL name the tools without a verified live receipt.

#### Scenario: Tool without a receipt
- **WHEN** a chat reads `jaco_account`
- **THEN** the tool is listed in `notYetLiveVerified`

### Requirement: Screen tools need the current terms
The gateway SHALL refuse to see or act on the screen unless the account's acceptance of the current terms was read as true.

#### Scenario: Older terms
- **WHEN** the account accepted an earlier version
- **THEN** the call returns `TERMS_REQUIRED` and nothing is sent
