import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { conversation, goalTree, goalOrder, newLines, plainWords, programs } from '../../site/jacocode.com/public/link/live-view.mjs';
import { createLiveView } from '../../runtime/src/server/connected/liveView.mjs';
import { encodePng, screenImage, MAX_IMAGE_BYTES } from '../../runtime/src/server/connected/liveImage.mjs';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

const at = s => new Date(s * 1000).toISOString();
function world(extra = {}) {
  const w = { t: 1_000_000, windows: ['code'], frame: { state: 'OK', at: at(1000), sha256: 'a', png: Buffer.from('x') }, access: 'act', allowed: true, renders: 0, times: { idle: 0, all: 0 }, ...extra };
  w.view = createLiveView({ access: () => w.access, receipts: () => [{ actionId: 'action-1', createdAt: at(1), type: 'exec', label: 'Claude ran code', status: 'DONE', verified: true, sha256: 'hidden', path: 'C:/secret' }],
    team: () => ({ connected: true, tasks: [], talk: [] }), frame: () => w.frame, listWindows: async () => w.windows && { ok: true, data: { windows: w.windows.map(processName => ({ processName })) } },
    imagesAllowed: () => w.allowed, blockedProcesses: ['KeePass'], render: () => { w.renders++; return { png: Buffer.from('p'), width: 2, height: 1 }; }, cpu: () => w.times, now: () => w.t });
  w.see = async (seconds, have) => { w.t = seconds * 1000; return (await w.view.read({ image: true, have })).screen; };
  return w;
}

test('no picture is read or sent until it is asked for, and the receipts carry no paths', async () => {
  const w = world(), d = await w.view.read({});
  assert.equal(d.screen, null); assert.equal(w.renders, 0);
  assert.deepEqual(Object.keys(d.done[0]).sort(), ['at', 'id', 'label', 'status', 'type', 'verified']);
});

test('a picture is shown only between two checks without a password manager', async () => {
  const w = world();
  assert.equal((await w.see(1000)).state, 'CHECKING', 'nothing is known about the time before the first check');
  w.frame = { ...w.frame, at: at(1001) };
  const live = await w.see(1003); assert.equal(live.state, 'LIVE'); assert.equal(live.data, Buffer.from('p').toString('base64'));
  w.windows = ['code', 'KeePass.exe'];
  assert.deepEqual(await w.see(1006), { state: 'HIDDEN', reason: 'CREDENTIAL_WINDOW_OPEN' });
  // It was closed a moment ago, but the last frame was taken while it was open.
  w.windows = ['code']; w.frame = { ...w.frame, at: at(1006), sha256: 'b' };
  assert.equal((await w.see(1007)).state, 'CHECKING');
  assert.equal((await w.see(1008)).state, 'CHECKING', 'the old frame stays hidden');
  w.frame = { ...w.frame, at: at(1009), sha256: 'c' };
  assert.equal((await w.see(1010)).state, 'LIVE');
  w.windows = null; assert.equal((await w.see(1012)).reason, 'WINDOWS_NOT_READABLE');
});

test('an unchanged screen is not sent or drawn again, and the operator’s switches decide', async () => {
  const w = world(); await w.see(1000); w.frame = { ...w.frame, at: at(1001) }; await w.see(1002, null);
  w.frame = { ...w.frame, at: at(1003) };
  assert.equal((await w.see(1004, 'a')).state, 'SAME'); assert.equal(w.renders, 1);
  w.allowed = false; assert.equal((await w.see(1006)).reason, 'SCREEN_IMAGES_NOT_ALLOWED');
  w.access = 'off'; assert.equal((await w.see(1008)).reason, 'WORKSPACE_TOOLS_OFF');
  assert.deepEqual((await w.view.read({})).done, []);
});

test('processor load is measured over the time between two readings', async () => {
  const w = world(); w.t += 2000; w.times = { idle: 75, all: 100 };
  assert.equal((await w.view.read({})).load.cpuPct, 25);
});

test('a detailed screen still fits what Link carries', () => {
  const width = 1920, height = 1080, data = Buffer.alloc(width * height * 3); let n = 7;
  for (let i = 0; i < data.length; i++) data[i] = (n = (n * 1103515245 + 12345) & 0x7fffffff) >> 23 & 63;
  const out = screenImage(encodePng({ width, height, data }));
  assert.ok(out === null || out.png.length <= MAX_IMAGE_BYTES);
});

test('the phone may read the live view, and only by its exact path', () => {
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/live'), true);
  assert.equal(permittedRemoteCall('GET', '/api/aura/workbench/link/live'), false);
  assert.equal(permittedRemoteCall('POST', '/api/aura/workbench/link/live/x'), false);
});

test('the conversation says who told whom what, without machine words or repeats', () => {
  const rows = conversation({ goals: [{ id: 'g', objective: 'First customer' }],
    notes: [{ id: '1', at: at(2), chat: 'x', goalId: 'g', text: 'TILL: Muse, ChatGPT | FRÅN: Meta Muse boss | ÄRENDE: ny post\nLäs filen. mandate-1797517518792-485941f0' }, { id: '2', at: at(3), chat: 'Claude', text: 'Samma sak' }, { id: '3', at: at(4), chat: 'Claude', text: 'Samma sak' }],
    talk: [{ id: '4', at: at(1), from: 'claude', to: ['muse'], subject: 'Hej', text: 'Hej', on: 'Uppgift' }] });
  assert.deepEqual(rows.map(r => [r.from, r.to.join(), r.title, r.text, r.on]), [['Claude', 'Muse', 'Hej', 'Hej', 'Uppgift'], ['Muse', 'Muse,ChatGPT', 'ny post', 'Läs filen.', 'First customer'], ['Claude', '', 'Samma sak', 'Samma sak', null]]);
  assert.equal(plainWords('Klart 7e1b6006ab12cd34ef, action-1797895031896-be65fe9c.'), 'Klart,');
});

test('subgoals open downwards, a circle or a missing step cannot hang the page', () => {
  const n = (key, ...dependencies) => ({ key, title: key, status: 'READY', dependencies });
  const shape = s => [s.key, ...s.children.map(shape)];
  assert.deepEqual(goalTree({ nodes: [n('goal', 'a', 'b'), n('a', 'c'), n('b', 'c', 'gone'), n('c')] }).map(shape), [['goal', ['a', ['c']], ['b']]]);
  assert.deepEqual(goalTree({ nodes: [n('x', 'y'), n('y', 'x')] }).map(shape), [['x', ['y']]]);
  assert.deepEqual(goalOrder([{ id: 1, status: 'VERIFIED' }, { id: 2, status: 'ACTIVE' }]).map(p => p.id), [2, 1]);
});

test('a program with a protected process is never offered for closing, and the text shows each change once', () => {
  const list = programs([{ pid: 1, name: 'node.exe', ramMb: 10 }, { pid: 2, name: 'node', ramMb: 5, protected: true }, { pid: 3, name: 'Code', ramMb: 12 }]);
  assert.deepEqual(list.map(p => [p.name, p.ramMb, p.protected]), [['node', 15, true], ['Code', 12, false]]);
  const seen = new Map(), one = { id: 'a', at: at(1), label: 'Ran', status: 'RUNNING' };
  assert.equal(newLines(seen, [one]).length, 1); assert.equal(newLines(seen, [one]).length, 0);
  assert.equal(newLines(seen, [{ ...one, status: 'DONE', verified: true }])[0].state, 'ok');
});

test('the page writes text as text, and closing a program always asks first', () => {
  const js = readFileSync('site/jacocode.com/public/link/live.js', 'utf8');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|localStorage/);
  assert.equal(js.match(/workspace\/kill-process/g).length, 1);
  assert.match(js, /\$\('ask-yes'\)\.addEventListener\('click', \(\) => void closeProgram\(\)\)/);
});

test('what the owner writes reaches the agents in their form and comes back as his own message', async () => {
  const { noteFor } = await import('../../site/jacocode.com/public/link/live-view.mjs');
  const text = noteFor('alla', 'Ta tjänsterna först.\nSedan starten.');
  assert.match(text, /^TILL: Claude, ChatGPT, Muse \| FRÅN: Rick \| ÄRENDE: Ta tjänsterna först\. Sedan starten\.\n/);
  const [row] = conversation({ notes: [{ id: '1', at: at(1), chat: 'Rick', text }] });
  assert.equal(row.mine, true); assert.deepEqual(row.to, ['Claude', 'ChatGPT', 'Muse']);
  assert.equal(conversation({ notes: [{ id: '2', at: at(1), chat: 'Claude', text: 'Hej' }] })[0].mine, false);
});

test('a grouped program is closable only with exact birth tokens for every member',async()=>{
 const {canCloseProgram}=await import('../../site/jacocode.com/public/link/live-view.mjs');
 const row={pid:101,name:'fixture',ramMb:1,birthId:'638000000000000000',stopIdentityAvailable:true};
 assert.equal(canCloseProgram(programs([row])[0]),true);
 assert.equal(canCloseProgram(programs([row,{...row,pid:102,birthId:undefined}])[0]),false);
 assert.equal(canCloseProgram(programs([{...row,stopIdentityAvailable:false}])[0]),false);
 assert.equal(canCloseProgram(programs([{...row,protected:true}])[0]),false);
 const js=readFileSync('site/jacocode.com/public/link/live.js','utf8');
 assert.match(js,/expectedBirth:one.birthId/);assert.match(js,/r.birthId!==one.birthId/);assert.doesNotMatch(js,/MB was freed/);
});
