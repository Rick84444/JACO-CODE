# JACO preview reviewer runbook

Internal checklist for preparing an external reviewer or first-tester run.
This document is not submission evidence and authorizes no external post,
listing claim, outreach, or checkout. Supersedes the version-pinned
`windows/product/PREVIEW-REVIEWER-0.25.6.md` for current preview work;
that file remains a historical 0.25.6 candidate note.

## Current baseline (re-verify before every run)

Observed 2026-12-26; treat every line as stale until rechecked live:

- Release: JACO Desktop 0.25.27 for Windows x64, unsigned installer.
  Windows may show a SmartScreen warning. Never tell a reviewer to
  disable security protection.
- Public MCP catalog: exactly ten verified tools — `jaco_account`,
  `jaco_computer_health`, `jaco_exec`, `jaco_read_file`,
  `jaco_write_file`, `jaco_plan`, `jaco_plan_comment`,
  `jaco_memory_read`, `jaco_memory_write`, `jaco_eyes_hands`.
  Hidden tools are not available to a reviewer and must not be named
  in guidance, error text, or submission copy.
- Tester path: `docs/PREVIEW-FIRST-THREE-MINUTES.md` (install, Google
  sign-in, pairing, MCP OAuth at `https://jacocode.com/mcp`, one
  synthetic write/read/hash receipt, one negative out-of-scope refusal).
- MCP Registry listing `io.github.Rick84444/jaco-agentic-chat-harness`
  1.0.0 was live when last checked. Directory availability elsewhere
  is a separate claim per channel and needs its own live check.

## Prerequisites before inviting a reviewer

Each item needs a named owner and a receipt; "merged" is not "deployed"
and "accepted" is not "verified".

1. Terms approved by the owner for the pilot. Draft terms block any
   non-owner consent test; a substantive terms change needs a new
   version and re-acceptance.
2. Pilot invitation/post text approved by the owner, exact wording.
   No external contact before that approval.
3. One clean non-owner run proven end to end: Google sign-in, terms
   acceptance, pairing, MCP OAuth consent, `jaco_account` showing the
   reviewer's own computer online, synthetic write/read with matching
   SHA-256 and a verified action ID, and an out-of-workspace write
   refused. Record `TERMS_REQUIRED` separately from Google, pairing,
   and MCP errors.
4. Error guidance names only verified tools. A missing-file read must
   point at `jaco_account`, never at a hidden tool.
5. Host computer health checked the same day (disk headroom, runtime
   version, Link connected). A nearly full disk blocks the run.
6. Payment stays off during preview review. No checkout, no price
   claim, and no subscription purchase is part of the test.

## Run procedure

1. Freeze the target: installer version and SHA-256, site state, and
   the exact guide revision the reviewer will follow.
2. Reviewer follows only the public guide on a clean Windows profile
   with their own Google account. No operator screen-sharing rescue;
   every place they get stuck is a finding, recorded verbatim.
3. Time each phase separately: download, install, sign-in/pairing,
   client connection, first verified task.
4. Capture evidence: action IDs, verified status, file SHA-256,
   exact non-sensitive error codes, approval count. Never capture
   tokens, passwords, private file names, or screenshots with
   personal content.
5. Stop conditions: any request to paste a credential in chat, any
   write outside the disposable test folder, any silent failure with
   no error code, or guidance naming a tool the reviewer cannot see.
   Stop, record, and fix before inviting the next reviewer.

## Submission checklist (per channel, no submission from this doc)

- Recheck the channel's current requirements on its official page;
  do not reuse another channel's rules.
- Copy claims only from the verified baseline above; remove any tool,
  platform, or directory claim that was not live-checked that day.
- Owner approves the exact submission text and any account/identity
  step. Payment activation is a separate owner decision.
- After submission, record the channel's receipt ID and state.
  Submitted is not listed; listed is not verified working.
