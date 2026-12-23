# A calm first start, and JACO's keys stay with JACO

## Current state
Observed 2026-12-23 on a new installation without a model: a Swedish question was answered in English with internal error codes and instructions for Termux. Code run for a connected chat inherited the keys JACO had loaded for itself.

## Target and acceptance
Before a model is connected, Aura says that JACO is running and what is left to do, in the language of the question, with one button. A chat's code gets the user's environment without the keys JACO holds, and their values are removed from its output and receipt.

## Falsifier
The change fails if the first answer shows an error code, if a model that was asked and failed is described as a missing model, if a held key appears in the output or receipt, or if the user's own variables disappear.

## Limits
Code that runs as the user can still read the user's files. Withholding keys lowers the risk of a leak; it is not a sandbox.
