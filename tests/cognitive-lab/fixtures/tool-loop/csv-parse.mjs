export function parseCsv(text, { delimiter = ',', header = false } = {}) {
  if (typeof delimiter !== 'string' || delimiter.length !== 1 || '"\r\n'.includes(delimiter)) throw new RangeError('delimiter');
  const rows = []; let row = [], field = '', i = 0, line = 1, quoted = false, wasQuoted = false, quoteLine = 0;
  const endField = () => { row.push(field); field = ''; wasQuoted = false; };
  const endRow = () => { endField(); rows.push(row); row = []; };
  if (text === '') return [];
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } quoted = false; wasQuoted = true; i++; continue; }
      if (ch === '\n') line++;
      field += ch; i++; continue;
    }
    if (ch === delimiter) { endField(); i++; continue; }
    if (ch === '\r' && text[i + 1] === '\n') { endRow(); line++; i += 2; continue; }
    if (ch === '\n') { endRow(); line++; i++; continue; }
    if (wasQuoted) throw new SyntaxError(`Unexpected character after closing quote on line ${line}`);
    if (ch === '"') { if (field !== '') throw new SyntaxError(`Unexpected quote on line ${line}`); quoted = true; quoteLine = line; i++; continue; }
    field += ch; i++;
  }
  if (quoted) throw new SyntaxError(`Unterminated quote on line ${quoteLine}`);
  if (field !== '' || row.length || wasQuoted) endRow();
  if (!header) return rows;
  const [keys = [], ...body] = rows;
  return body.map((r, n) => { if (r.length > keys.length) throw new SyntaxError(`Too many fields on line ${n + 2}`); return Object.fromEntries(keys.map((k, j) => [k, r[j] ?? ''])); });
}
