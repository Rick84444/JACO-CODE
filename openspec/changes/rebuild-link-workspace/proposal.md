# Rebuild JACO Link as one workspace

## Current state
Signed out, the card shrinks inside its flex container: the heading slides under the header and the sign-in button falls outside the screen. Signed in, three rows sit above the work, the answer opens in a window on top of the box the question was written in, and the AI RUN cards do nothing. An animation shows work that never happened. The page mixes Swedish and English.

## Target and acceptance
The conversation is the page: question, answer and message box share one view. Work, approvals and the computer's real values are beside it, or below it on a phone. Every visible control does what it says. The page follows the browser's language, in Swedish or English, and explains technical words where they first appear.

## Falsifier
The change fails if a heading or the sign-in button is covered or outside the screen at 390 px, if an answer appears in another view than its question, if choosing an example sends anything, if message text can become markup, if an idle page makes calls to the computer, or if any approval rule changes.
