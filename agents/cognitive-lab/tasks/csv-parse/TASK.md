# Tool: parseCsv

Write an ES module that exports `function parseCsv(text, { delimiter = ',', header = false } = {})` that parses
CSV as described by RFC 4180.

- Returns an array of rows; each row is an array of strings. With `header: true`, the first row gives the keys and
  every following row becomes an object (missing fields become `''`; extra fields throw a `SyntaxError`).
- Records end with `\n` or `\r\n`. A final line break does not create an extra empty row. Empty input returns `[]`.
- A field may be quoted with `"`. Inside quotes, delimiters and line breaks are literal and `""` means one `"`.
- Text after a closing quote other than a delimiter or line break, a quote inside an unquoted field, or an
  unterminated quote throws a `SyntaxError` whose message includes a 1-based line number: the line of the
  offending character, or for an unterminated quote the line where that quoted field starts.
- `delimiter` is a single character other than `"`, `\r` or `\n`; otherwise throw a `RangeError`.
- Do not trim whitespace.
