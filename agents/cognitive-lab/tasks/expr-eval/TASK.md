# Tool: evaluate

Write an ES module that exports `function evaluate(source, variables = {})` for a small, safe expression language.
Never use `eval`, `Function` or similar.

Values are finite numbers and booleans. Grammar, from lowest to highest precedence:

1. `c ? a : b` (right-associative; `c` must be a boolean; only the chosen branch is evaluated)
2. `||` then 3. `&&` (left-associative, booleans only, short-circuit: the right side is not evaluated when not needed)
4. `==` `!=` and 5. `<` `<=` `>` `>=` (non-associative: `1 < 2 < 3` and `1 == 1 == true` are syntax errors;
   `==`/`!=` compare two numbers or two booleans, relational operators need numbers)
6. `+` `-` then 7. `*` `/` `%` (left-associative, numbers only)
8. unary `-` `+` `!` (`!` needs a boolean)
9. `**` (right-associative, binds tighter than unary on its left: `-2 ** 2` is `-4`, `2 ** -1` is `0.5`)
10. atoms: number literals (`12`, `1.5`, `.5`, `1e3`, `2.5E-2`), `true`, `false`, identifiers
    (`[A-Za-z_][A-Za-z0-9_]*`) looked up as own properties of `variables`, calls `min(a, …)`, `max(a, …)` (one or
    more numbers) and `abs(x)` (exactly one number), and parentheses. Whitespace is spaces, tabs and newlines.

Errors (the message must contain `column N`, the 1-based column in the source; for errors that are not about
syntax, the column of the start of the offending operator, call or identifier):
- `SyntaxError` for invalid syntax, an unknown function, or a wrong number of arguments; at the end of input use
  the column just after the last character.
- `ReferenceError` for an unknown variable.
- `TypeError` for an operand of the wrong type (including a non-number or non-boolean variable value).
- `RangeError` for division or remainder by zero, and for a non-finite result.
