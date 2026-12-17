# Tool: run

Write an ES module that exports `function run(source, { print })`: a tree-walking interpreter for a subset of
JavaScript in strict mode. It must behave exactly like JavaScript for every program in the subset: the same values
passed to `print`, in the same order, and the same error type thrown. Do not use `eval`, `Function`, `import()` or
any other way to run JavaScript.

Values are JavaScript values: numbers, strings, booleans, `null`, `undefined`, arrays and plain objects (use real
JavaScript arrays and objects), and functions. Functions defined in the program must be callable by the built-in
methods below (for example as `map` callbacks). `print(value)` is called with the interpreter's value.

Statements: `let` and `const` (block scope, temporal dead zone, assigning to a `const` is a `TypeError`), function
declarations (hoisted within their block or function), `if`/`else`, `while`, `for (init; test; update)` with a fresh
`let` binding per iteration (closures capture each iteration's value), `break`, `continue`, `return`, blocks,
`throw`, `try`/`catch (e)`/`finally` (also `catch` without a binding), expression statements. Semicolons are
required after statements that are not blocks; no automatic semicolon insertion.

Expressions: numbers (integers, decimals), strings in single or double quotes with escapes `\n \t \\ \' \"`,
`true`, `false`, `null`, `undefined`, array literals, object literals (identifier or string keys, `key: value`),
identifiers, member access `a.b` and `a[i]`, calls, function expressions, arrow functions (single parameter without
parentheses, or a parenthesized list; expression or block body), the operators `+ - * / % **` (right-associative),
unary `- + ! typeof`, prefix and postfix `++` and `--` on identifiers and members, `< > <= >= === !==`,
`instanceof`, `&& || ??`, `?:`, `=`, `+=`, `-=`, `*=`, with JavaScript's precedence and short-circuit rules, and parentheses.
The `+` operator follows JavaScript (string concatenation when either side is a string, otherwise numeric).

Built-ins: the error classes `Error`, `TypeError`, `ReferenceError`, `SyntaxError`, `RangeError` (for `instanceof`), `Math.floor`, `Math.max`, `Math.min`, `Math.abs`, `String(x)`, `Number(x)`; on arrays `length`, `push`,
`pop`, `join`, `slice`, `map`, `filter`, `reduce`, `indexOf`; on strings `length`, `slice`, `toUpperCase`,
`split` (string separator), `indexOf`, and indexing.

Errors: a `SyntaxError` is thrown before anything runs. At run time, using an undeclared variable or a `let`/`const`
before its declaration is a `ReferenceError`; assigning to an undeclared variable is a `ReferenceError`; calling a
non-function or reading a property of `null`/`undefined` is a `TypeError`; `throw` throws the given value. Errors
thrown by the program must be real `Error` objects of those types (catchable by the program with `try`/`catch`,
where `e instanceof TypeError` and `e.message` work as usual; the message text does not need to match).
