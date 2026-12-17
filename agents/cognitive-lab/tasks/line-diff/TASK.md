# Tool: diffLines

Write an ES module that exports `function diffLines(a, b)` where `a` and `b` are arrays of strings. It returns a
minimal edit script that turns `a` into `b`: an array of hunks `{ op, lines }` with `op` one of `'equal'`,
`'delete'` or `'insert'` and `lines` a non-empty array of strings.

- Applying the hunks in order (keep `equal` lines, drop `delete` lines, add `insert` lines) must give `b`, and the
  `equal` and `delete` lines in order must give `a`.
- The total number of deleted plus inserted lines must be the minimum possible (the edit distance without
  substitution).
- Adjacent hunks never have the same `op`, and inside each run of changes the `delete` hunk comes before the
  `insert` hunk.
- It must be fast when the inputs are large but similar: two 20 000-line inputs that differ in about 30 places must
  be diffed in well under two seconds, and two completely different 2 000-line inputs in under two seconds, in Node.js
  with 256 MB of memory.
