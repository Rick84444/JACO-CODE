## ADDED Requirements

### Requirement: Goals, plans and subgoals are shown as one tree

The board SHALL list every goal it reads as intuition, plans and subgoals, and SHALL group plans with the same
intuition under one root. A subgoal SHALL be shown as verified only when it carries an evidence reference.

#### Scenario: two plans share an intuition
- **WHEN** two plans have the same intuition text
- **THEN** the tree shows one root with two plans

#### Scenario: a step claims completion without evidence
- **WHEN** a step has status VERIFIED and no evidence reference
- **THEN** it is shown as reported, not as verified

### Requirement: The assistants' messages are shown on their goal

The board SHALL show shared-memory entries and team messages, filtered by goal or for all goals, and SHALL say when a
source could not be read.

#### Scenario: the team list cannot be read
- **WHEN** reading the team list fails
- **THEN** memory messages are still shown together with a notice that team messages are missing

### Requirement: A chat opens from the board only at a known address

The board SHALL link a chat only to an https conversation address on a known assistant host, reported by the chat or
saved by the operator. It SHALL show when the chat last wrote and SHALL NOT claim that it is online.

#### Scenario: an assistant reports another address
- **WHEN** a chat writes an entry with an address on an unknown host
- **THEN** the entry is saved without the address and the chat is told that the link was not saved

#### Scenario: no address is known
- **WHEN** a chat has written but no address is known
- **THEN** the board offers to add a link and shows no link

### Requirement: The tree shows what the intuition needs

The board SHALL draw the subgoals recorded for a goal from the intuition down, each under what it serves. Subgoals
SHALL NOT start work or be shown as verified. The operator SHALL be able to add subgoals.

#### Scenario: a chat changes the operator's subgoal
- **WHEN** a chat writes another title for a subgoal the operator wrote
- **THEN** the operator's title is kept

#### Scenario: a subgoal is reported done
- **WHEN** a chat reports a subgoal as done
- **THEN** it is shown as reported, not as verified

#### Scenario: a goal has no subgoals
- **WHEN** no subgoal is recorded
- **THEN** the board says so and offers to add one or to ask the chats
