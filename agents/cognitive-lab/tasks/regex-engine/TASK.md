# Tool: compileRegex

Write an ES module that exports `function compileRegex(pattern, flags = '')`. It implements a backtracking regular
expression engine whose behaviour matches JavaScript's `RegExp` (without the `u`/`v`/`y`/`g` flags) for the syntax
below. **Do not use JavaScript's built-in regular expressions anywhere** (no `RegExp`, no regex literals, no
string methods called with a regex).

It returns `{ test(input), exec(input, start = 0) }`. `exec` returns `null` or `{ index, match, groups }` where
`match` is the matched text and `groups` is an array of the capture groups (`undefined` for groups that did not
participate), searching from `start`.

Syntax: literal characters; `.`; escapes `\d \D \w \W \s \S \b \B \n \t \r \f \v \0` and escaped metacharacters
(`\.` `\*` `\\` `\/` and so on); character classes `[...]` and `[^...]` with ranges and the class escapes inside;
anchors `^` and `$`; groups `( )`, non-capturing `(?: )`, lookahead `(?= )` and `(?! )`; alternation `|`;
quantifiers `* + ? {n} {n,} {n,m}`, each optionally lazy with `?`; backreferences `\1` … `\9`.
`\s` must match the same characters as JavaScript's `\s`.

Flags: `i` (case-insensitive, ASCII and the simple case mapping of `toLowerCase`/`toUpperCase` is enough), `m`
(`^`/`$` match at line terminators `\n` `\r` `\u2028` `\u2029`), `s` (`.` matches line terminators).
Capture groups inside a quantified group are reset on each iteration, as in JavaScript. Throw a `SyntaxError` for an
invalid pattern (unbalanced parentheses or brackets, nothing to repeat, `{m,n}` with m > n, a range out of order,
invalid flags). An empty-matching quantified group must not loop forever.
