## ADDED Requirements

### Requirement: Income goals need settled payment
A goal whose objective is to earn or receive money SHALL NOT become VERIFIED without evidence of a settled external
payment made after the goal started. Stored VERIFIED goals SHALL NOT be rewritten.

#### Scenario: replanned steps finish without money
- **WHEN** every remaining step of an income goal is verified and no settled payment is observed
- **THEN** the goal stays ACTIVE with reason INCOME_NOT_OBSERVED

#### Scenario: goal about payment code
- **WHEN** every step of "fix the payment page" is verified
- **THEN** the goal becomes VERIFIED
