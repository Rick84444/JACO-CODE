## ADDED Requirements

### Requirement: A task can be addressed to one exact chat
JACO SHALL let a message name an app and a chat in it, and SHALL accept receipts only from that app and chat.

#### Scenario: another chat of the same app calls
- **WHEN** a chat with another name, or without a name, uses JACO
- **THEN** it is not handed the task, and a chat without a name gets at most a notice with the id and the chat's name

#### Scenario: another chat answers
- **WHEN** it writes `RE <id> PICKUP` or `RE <id> DONE`
- **THEN** the state is unchanged and the answer says why

#### Scenario: two apps use one chat name
- **WHEN** chats in two apps write under the same name
- **THEN** the board offers each of them as its own recipient

### Requirement: Reading and taking are separate receipts
JACO SHALL show read and picked up as different states, and SHALL let one chat hold a task at a time.

#### Scenario: read but not taken
- **WHEN** the recipient writes `RE <id> READ` and nothing more within the time limit
- **THEN** the task is treated as not picked up

### Requirement: Silence leads to a new route
A task without a pickup in time SHALL move to the next recipient its sender named, and the earlier assignment SHALL end.

#### Scenario: nobody is left
- **WHEN** no further recipient is named
- **THEN** the board shows it and the chat that sent the task is told once

#### Scenario: a route that cannot be delivered
- **WHEN** a chat names its own app, without a chat, as the next recipient
- **THEN** the task is refused with a reason instead of being moved to nobody

#### Scenario: work had started
- **WHEN** the task was picked up and then went silent, blocked or was given up
- **THEN** it is not handed on, and the board asks for a check of the result

#### Scenario: a late result
- **WHEN** a former recipient reports DONE after the task moved
- **THEN** nobody else is handed the task until it has been checked

### Requirement: An incomplete address is reported
JACO SHALL say in the answer when a saved task lacks a recipient, an exact chat or a goal.

#### Scenario: no recipient
- **WHEN** a chat saves a task without a recipient
- **THEN** the note is kept and the answer says that it was handed to nobody
