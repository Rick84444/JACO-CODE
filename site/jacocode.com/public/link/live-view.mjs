// Turns what the computer reports into what a person can take in at a glance. Pure, so it can be tested.
const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const cap = value => value ? value[0].toUpperCase() + value.slice(1) : '';
const NAMES = { chatgpt: 'ChatGPT', claude: 'Claude', muse: 'Muse', gemini: 'Gemini', aura: 'Aura', rick: 'Rick', alla: 'alla', team: 'Teamet' };
export const personName = value => {
  const plain = clean(value).replace(/^meta\s+/i, '').replace(/\s+(schema|boss|web|chatt)$/i, '');
  return NAMES[plain.toLowerCase()] || cap(plain).slice(0, 40);
};
// Ids, hashes and form words are for machines. The text without them is what the assistants said.
export function plainWords(value) {
  return clean(String(value ?? '')
    .replace(/\b(?:action|mandate|mission|nova|goal)[-:][\w:.-]{8,}/gi, '').replace(/\b[cmUPM]-[a-f0-9]{8,}\b/g, '').replace(/\b[a-f0-9]{12,64}\b/gi, '')
    .replace(/\b(?:requestId|memory_refs|sourceCommit|sha256)\b:?/gi, '').replace(/\(\s*[,;]?\s*\)/g, '').replace(/\s+([.,;:])/g, '$1'));
}
export function headline(value, max = 150) {
  const words = plainWords(value);
  if (words.length <= max) return words;
  const stop = words.slice(40, max).search(/[.!?](\s|$)/);
  return stop >= 0 ? words.slice(0, 41 + stop) : words.slice(0, words.lastIndexOf(' ', max)) + '…';
}
const HEAD = /^TILL:\s*([^|\n]+)\|\s*FR[ÅA]N:\s*([^|\n]+)\|\s*(?:ÄRENDE:\s*)?([^\n]*)\n?/i;

/** One conversation from the team's messages and the shared memory: newest last, without repeats. */
export function conversation({ talk = [], notes = [], goals = [] }, limit = 30) {
  const goalName = new Map(goals.map(g => [g.id, clean(g.intuition || g.objective || g.title)]));
  const said = [
    ...talk.map(m => ({ id: m.id, at: m.at, from: personName(m.from), to: (m.to || []).map(personName), mine: personName(m.from) === 'Rick', title: headline(m.subject), text: plainWords(m.text), on: m.on || null })),
    ...notes.map(n => {
      const head = HEAD.exec(n.text || ''), body = head ? n.text.slice(head[0].length) : n.text;
      return { id: n.id, at: n.at, from: personName(head ? head[2] : n.chat), to: head ? head[1].split(',').map(personName) : [], mine: Boolean(head) && personName(head[2]) === 'Rick', title: headline(head ? head[3] || body : body), text: plainWords(body), on: n.goalId ? headline(goalName.get(n.goalId) || '', 90) || null : null };
    }),
  ].filter(m => m.title && Number.isFinite(Date.parse(m.at))).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const seen = new Set();
  return said.filter(m => { const key = m.from + '|' + m.title.toLowerCase(); if (seen.has(key)) return false; seen.add(key); return true; }).slice(-limit);
}

const DONE = new Set(['VERIFIED', 'SUPERSEDED', 'CANCELLED']);
/** The goal as a tree read backwards: what it needs, and what each of those needs. A step shared by two parents is shown once. */
export function goalTree(plan) {
  const nodes = (plan?.nodes || []).filter(n => n?.key && n.status !== 'SUPERSEDED'), byKey = new Map(nodes.map(n => [n.key, n]));
  const needed = new Set(nodes.flatMap(n => n.dependencies || [])), shown = new Set();
  const branch = node => {
    shown.add(node.key);
    const below = (node.dependencies || []).map(k => byKey.get(k)).filter(n => n && !shown.has(n.key));
    return { key: node.key, title: headline(node.title || node.objective, 110), detail: clean(node.objective), status: node.status, words: node.statusText || node.status, failure: clean(node.failure).slice(0, 240) || null, children: below.map(n => shown.has(n.key) ? null : branch(n)).filter(Boolean) };
  };
  const tops = nodes.filter(n => !needed.has(n.key)).map(branch);
  return [...tops, ...nodes.filter(n => !shown.has(n.key)).map(n => shown.has(n.key) ? null : branch(n)).filter(Boolean)];
}
/** Goals still open first, then the newest finished ones. */
export function goalOrder(plans) {
  const open = p => !DONE.has(p.status) && !['COMPLETED', 'EXHAUSTED'].includes(p.status);
  return [...(plans || [])].sort((a, b) => Number(open(b)) - Number(open(a)));
}
/** Programs with the memory of all their processes together. A program with a protected process cannot be closed from here. */
export function programs(processes, limit = 8) {
  const groups = new Map();
  for (const p of processes || []) {
    const name = clean(p.name).replace(/\.exe$/i, ''); if (!name) continue;
    const g = groups.get(name.toLowerCase()) || { name, ramMb: 0, protected: false, processes: [] };
    g.ramMb += Number(p.ramMb) || 0; g.protected ||= Boolean(p.protected); g.processes.push({ pid:p.pid,name:p.name,ramMb:Number(p.ramMb)||0,...(p.stopIdentityAvailable===true&&typeof p.birthId==='string'&&/^\d{12,20}$/.test(p.birthId)?{birthId:p.birthId}:{}) });
    groups.set(name.toLowerCase(), g);
  }
  return [...groups.values()].sort((a, b) => b.ramMb - a.ramMb).slice(0, limit).map(g => ({ ...g, ramMb: Math.round(g.ramMb), processes: g.processes.sort((a, b) => b.ramMb - a.ramMb) }));
}
/** What is new since the last reading, oldest first, for the running text. */
export const canCloseProgram = group => Boolean(group&&!group.protected&&group.processes?.length&&group.processes.every(p=>Number.isSafeInteger(p.pid)&&p.pid>4&&typeof p.birthId==='string'&&/^\d{12,20}$/.test(p.birthId)));
export function newLines(seen, done) {
  const fresh = (done || []).filter(d => seen.get(d.id) !== d.status).reverse();
  for (const d of fresh) seen.set(d.id, d.status);
  return fresh.map(d => ({ id: d.id, at: d.at, text: headline(d.label, 200), state: d.status === 'DONE' ? (d.verified ? 'ok' : 'done') : ['FAILED', 'REJECTED'].includes(d.status) ? 'bad' : 'wait' }));
}
/** What the owner writes to the agents, in the form they already read. */
export const noteFor = (to, words) => `TILL: ${to === 'alla' ? 'Claude, ChatGPT, Muse' : to} | FRÅN: Rick | ÄRENDE: ${headline(words, 80)}\n${String(words).trim()}`;
