export const entry = 'parseCsv';
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b) || `got ${JSON.stringify(a).slice(0, 160)}`;
const syntaxAt = (m, text, line) => { try { m.parseCsv(text); return 'no error'; } catch (e) { return e instanceof SyntaxError && new RegExp(`\\b${line}\\b`).test(e.message) || `${e?.name}: ${e?.message}`; } };
export const cases = [
  { name: 'simple rows', run: m => eq(m.parseCsv('a,b\n1,2\n'), [['a', 'b'], ['1', '2']]) },
  { name: 'CRLF and no trailing newline', run: m => eq(m.parseCsv('a,b\r\n1,2'), [['a', 'b'], ['1', '2']]) },
  { name: 'empty input', run: m => eq(m.parseCsv(''), []) },
  { name: 'empty fields kept', run: m => eq(m.parseCsv(',,\n'), [['', '', '']]) },
  { name: 'quoted delimiter, newline and doubled quote', run: m => eq(m.parseCsv('"a,b","line1\nline2","say ""hi"""\n'), [['a,b', 'line1\nline2', 'say "hi"']]) },
  { name: 'whitespace is not trimmed', run: m => eq(m.parseCsv(' a , b \n'), [[' a ', ' b ']]) },
  { name: 'custom delimiter', run: m => eq(m.parseCsv('a;b\n"x;y";z', { delimiter: ';' }), [['a', 'b'], ['x;y', 'z']]) },
  { name: 'header objects with missing fields', run: m => eq(m.parseCsv('id,name\n1,Ann\n2\n', { header: true }), [{ id: '1', name: 'Ann' }, { id: '2', name: '' }]) },
  { name: 'header extra field throws SyntaxError', run: m => { try { m.parseCsv('a\n1,2\n', { header: true }); return 'no error'; } catch (e) { return e instanceof SyntaxError; } } },
  { name: 'text after closing quote reports line 2', run: m => syntaxAt(m, 'a\n"x"y\n', 2) },
  { name: 'quote inside unquoted field reports line 1', run: m => syntaxAt(m, 'ab"c\n', 1) },
  { name: 'unterminated quote reports line 3', run: m => syntaxAt(m, 'a\nb\n"open\n', 3) },
  { name: 'invalid delimiter throws RangeError', run: m => { let n = 0; for (const d of ['"', '\n', ';;', '']) { try { m.parseCsv('a', { delimiter: d }); } catch (e) { if (e instanceof RangeError) n++; } } return n === 4 || `${n}/4 rejected`; } },
];
