# Tool: nextRun

Write an ES module that exports `function nextRun(expression, after)`. `expression` is a standard five-field cron
expression (minute, hour, day of month, month, day of week) as understood by Vixie cron; `after` is a `Date`.
Return the first `Date` strictly after `after`, at a whole minute, when the expression fires, computed in UTC.

- Support `*`, numbers, lists (`,`), ranges (`a-b`), steps (`*/n`, `a-b/n` and `a/n`), month names (`JAN`-`DEC`)
  and day names (`SUN`-`SAT`), case-insensitive, and `7` as Sunday.
- Follow Vixie cron for the interaction between day of month and day of week.
- Return `null` if the expression never fires within five years after `after`.
- Throw a `RangeError` for an invalid expression.
