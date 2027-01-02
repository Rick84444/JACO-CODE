import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SV, translator } from '../../site/jacocode.com/public/link/words.mjs';
import { messageParts } from '../../site/jacocode.com/public/link/message-view.mjs';

const dir = 'site/jacocode.com/public/link/';
const html = readFileSync(`${dir}remote.html`, 'utf8');
const js = readFileSync(`${dir}remote.js`, 'utf8');
const css = readFileSync(`${dir}link-app.css`, 'utf8');
const loggedIn = html.slice(html.indexOf('<main id="workspace"'));
const core = loggedIn.slice(loggedIn.indexOf('<section id="core"'), loggedIn.indexOf('<div class="taskline"'));

test('the question and its answer share one conversation, and there is one message box', () => {
  assert.ok(core.indexOf('id="messages"') < core.indexOf('id="question"'));
  assert.ok(core.indexOf('id="question"') < core.indexOf('<aside'));
  assert.equal((html.match(/<textarea/g) || []).length, 1);
  assert.doesNotMatch(html + js, /linkChatInput|data-view="chat"/);
  assert.match(core, /id="send"[^>]*>Send/);
  assert.match(core, /id="start"[^>]*>Start mission/);
});

test('examples only fill the message box; nothing is sent by choosing one', () => {
  const use = js.slice(js.indexOf('function useExample('), js.indexOf("$('question').addEventListener('input'"));
  assert.doesNotMatch(use, /sendChat|startGoal|wsSend/);
  for (const name of ['check', 'desktop', 'note']) {
    assert.match(core, new RegExp(`data-example="${name}"`));
    assert.match(html, new RegExp(`data-draft="${name}"`), 'the same example survives signing in');
  }
});

test('nothing on the page pretends to work', () => {
  assert.doesNotMatch(html, /\bDemo\b|ai-demo/i);
  assert.match(core, /href="\/link\/live\.html"><strong>Aura Eyes &amp; Hands/);
  assert.match(core, /data-example="web"><strong>Aura on the web/);
});

test('every view is directly in the navigation; there is no More menu', () => {
  const nav = loggedIn.slice(loggedIn.indexOf('<nav class="tabs"'), loggedIn.indexOf('</nav>'));
  assert.doesNotMatch(nav, /nav-more|<summary>/);
  for (const view of ['core', 'plan', 'decisions', 'call', 'chats', 'memory', 'ide']) assert.match(nav, new RegExp(`data-view="${view}"`));
  assert.match(nav, /data-desktop-nav data-view="ide">Desktop/);
  assert.match(nav, /data-view="desktop" hidden/);
});

test('the first screen carries no telemetry dashboard', () => {
  for (const id of ['kpiPc', 'kpiMissions', 'kpiDecisions', 'kpiMemory', 'integrityRing', 'latency', 'flow', 'events', 'chatStrip']) {
    assert.doesNotMatch(html, new RegExp(`id="${id}"`), id);
  }
  assert.doesNotMatch(js, /drawFlow|drawEvents|telemetry\(|logEvent/);
});

test('one visible connection status, green only after runtime identity reply', () => {
  assert.equal((html.match(/id="state"/g) || []).length, 1);
  assert.equal((html.match(/id="pcstate"/g) || []).length, 1);
  assert.match(html, /id="runtimeIdentity" hidden/);
  assert.match(js, /verifiedHost=identity\.startsWith\('v'\)\?hostAtStart:null/);
  assert.match(js, /verifiedHost\?'Connected':'Runtime identity not verified'/);
  assert.match(css, /\.state\[data-connected=true\]/);
  assert.match(html, /id="retry"/);
});

test('signed-out path leads to account sign-in', () => {
  const login = html.slice(html.indexOf('<section id="login"'), html.indexOf('<section id="pair"'));
  assert.match(login, /Tell your computer what to do/);
  assert.ok(login.indexOf('Sign in with Google') < login.indexOf('data-draft'), 'sign-in comes before the examples');
  assert.match(css, /prefers-reduced-motion:reduce/);
});

test('every word on the page has a Swedish text, and unknown words stay English', () => {
  const body = html.slice(html.indexOf('<body>')).replace(/<script[\s\S]*?<\/script>/g, '');
  const decode = s => s.replace(/&amp;/g, '&').trim();
  const words = [...body.matchAll(/>([^<]+)</g)].map(m => decode(m[1])).filter(w => /[A-Za-z]{2}/.test(w));
  for (const m of body.matchAll(/(?:aria-label|placeholder|title)="([^"]+)"/g)) words.push(decode(m[1]));
  assert.deepEqual([...new Set(words)].filter(w => !Object.hasOwn(SV, w)), []);
  const used = [...js.matchAll(/\bt\('((?:[^'\\]|\\.)*)'/g)].map(m => m[1]);
  assert.ok(used.length > 40);
  assert.deepEqual([...new Set(used)].filter(w => !Object.hasOwn(SV, w)), []);
  for (const [en, sv] of Object.entries(SV)) assert.deepEqual((sv.match(/\{\w+\}/g) || []).sort(), (en.match(/\{\w+\}/g) || []).sort(), en);
  assert.equal(translator('sv-SE')('{n} min ago', { n: 4 }), 'för 4 min sedan');
  assert.equal(translator('de')('Send'), 'Send');
  assert.equal(translator('sv')('constructor'), 'constructor');
});

test('messages split into text and code without losing or inventing anything', () => {
  assert.deepEqual(messageParts('Run:\n```js\nlet a = 1;\n\nb();\n```\nDone.'), [
    { kind: 'text', text: 'Run:' }, { kind: 'code', language: 'js', text: 'let a = 1;\n\nb();' }, { kind: 'text', text: 'Done.' }]);
  assert.deepEqual(messageParts('<img src=x onerror=alert(1)>'), [{ kind: 'text', text: '<img src=x onerror=alert(1)>' }]);
  assert.deepEqual(messageParts('```\nnever closed'), [{ kind: 'code', language: '', text: 'never closed' }]);
  assert.deepEqual(messageParts(null), []);
  assert.doesNotMatch(readFileSync(`${dir}message-view.mjs`, 'utf8') + js, /innerHTML|insertAdjacentHTML/);
});

test('phone chat has a focus view with an explicit way back and the original composer',()=>{
  assert.match(html,/id="focusChat"[^>]*>Full screen chat/);
  assert.match(html,/id="backFromChat"[^>]*>Back/);
  assert.match(js,/function setMobileChatFocus\(on\)/);
  assert.match(css,/#app\.mobile-chat-expanded #surface #core/);
  assert.match(css,/#app\.mobile-chat-expanded #core \.side[^}]*display:none/);
  assert.match(css,/#app\.mobile-chat-expanded \.talk-scroll[^}]*overflow:auto/);
  assert.equal((html.match(/<textarea/g)||[]).length,1);
});
