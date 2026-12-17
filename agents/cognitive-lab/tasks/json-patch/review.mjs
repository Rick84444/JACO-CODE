export const entry = 'applyPatch';
const j = v => JSON.stringify(v);
const eq = (a, b) => j(a) === j(b) || `got ${j(a)?.slice(0, 160)}`;
const throws = (m, doc, patch) => { const before = j(doc); try { m.applyPatch(doc, patch); return 'no error'; } catch (e) { return e instanceof Error && j(doc) === before || 'input changed'; } };
export const cases = [
  { name: 'add object member', run: m => eq(m.applyPatch({ a: 1 }, [{ op: 'add', path: '/b', value: 2 }]), { a: 1, b: 2 }) },
  { name: 'add inserts into array at index', run: m => eq(m.applyPatch({ a: [1, 3] }, [{ op: 'add', path: '/a/1', value: 2 }]), { a: [1, 2, 3] }) },
  { name: 'add with - appends', run: m => eq(m.applyPatch([1], [{ op: 'add', path: '/-', value: 2 }]), [1, 2]) },
  { name: 'add at index equal to length appends, beyond throws', run: m => { const ok = eq(m.applyPatch([1], [{ op: 'add', path: '/1', value: 2 }]), [1, 2]); return ok === true ? throws(m, [1], [{ op: 'add', path: '/3', value: 2 }]) : ok; } },
  { name: 'empty pointer replaces the whole document', run: m => eq(m.applyPatch({ a: 1 }, [{ op: 'replace', path: '', value: [9] }]), [9]) },
  { name: 'pointer escapes ~1 and ~0', run: m => eq(m.applyPatch({ 'a/b': { 'c~d': 1 } }, [{ op: 'replace', path: '/a~1b/c~0d', value: 2 }]), { 'a/b': { 'c~d': 2 } }) },
  { name: 'remove and replace', run: m => eq(m.applyPatch({ a: 1, b: [1, 2, 3] }, [{ op: 'remove', path: '/a' }, { op: 'replace', path: '/b/0', value: 0 }, { op: 'remove', path: '/b/2' }]), { b: [0, 2] }) },
  { name: 'remove or replace a missing path throws', run: m => { const r = throws(m, { a: 1 }, [{ op: 'remove', path: '/x' }]); return r === true ? throws(m, { a: 1 }, [{ op: 'replace', path: '/x', value: 1 }]) : r; } },
  { name: 'move and copy', run: m => eq(m.applyPatch({ a: { x: 1 }, b: [] }, [{ op: 'copy', from: '/a/x', path: '/b/-' }, { op: 'move', from: '/a', path: '/c' }]), { b: [1], c: { x: 1 } }) },
  { name: 'move into its own child throws', run: m => throws(m, { a: { b: {} } }, [{ op: 'move', from: '/a', path: '/a/b/c' }]) },
  { name: 'test compares deeply, ignoring key order', run: m => eq(m.applyPatch({ a: { x: 1, y: [1, { z: 2 }] } }, [{ op: 'test', path: '/a', value: { y: [1, { z: 2 }], x: 1 } }]), { a: { x: 1, y: [1, { z: 2 }] } }) },
  { name: 'test failure throws, 1 is not "1"', run: m => throws(m, { a: 1 }, [{ op: 'test', path: '/a', value: '1' }]) },
  { name: 'atomic: a later failure leaves input unchanged', run: m => { const doc = { a: [1], b: 1 }; return throws(m, doc, [{ op: 'add', path: '/a/-', value: 2 }, { op: 'remove', path: '/b' }, { op: 'test', path: '/a', value: [] }]); } },
  { name: 'does not mutate input on success', run: m => { const doc = { a: { b: [1] } }; m.applyPatch(doc, [{ op: 'add', path: '/a/b/-', value: 2 }, { op: 'add', path: '/a/c', value: 3 }]); return eq(doc, { a: { b: [1] } }); } },
  { name: 'array index with leading zero or non-digits throws', run: m => { const r = throws(m, [1, 2], [{ op: 'replace', path: '/01', value: 0 }]); return r === true ? throws(m, [1, 2], [{ op: 'replace', path: '/1e0', value: 0 }]) : r; } },
  { name: 'unknown op and missing value throw', run: m => { const r = throws(m, {}, [{ op: 'merge', path: '/a', value: 1 }]); return r === true ? throws(m, {}, [{ op: 'add', path: '/a' }]) : r; } },
  { name: 'pointer without leading slash throws', run: m => throws(m, { a: 1 }, [{ op: 'replace', path: 'a', value: 2 }]) },
];
