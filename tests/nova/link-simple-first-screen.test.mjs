import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dir = 'site/jacocode.com/public/link/';
const html = readFileSync(`${dir}remote.html`, 'utf8');
const js = readFileSync(`${dir}remote.js`, 'utf8');
const css = readFileSync(`${dir}hub.css`, 'utf8');

test('Link first screen is one plain path with three examples', () => {
  const ws = html.indexOf('<main id="workspace"');
  const hero = html.slice(html.indexOf('link-simple', ws), html.indexOf('desktop-launch'));
  assert.match(hero, /Tell your computer what to do/);
  assert.match(hero, /shows a receipt when it is done/);
  assert.equal((hero.match(/data-example=/g) || []).length, 3);
  assert.doesNotMatch(hero, /harness|mandate|runtime|pairing|TLS|integrity/i);
});

test('advanced dashboard details exist but start hidden', () => {
  const open = html.indexOf('<details class="link-advanced">');
  const close = html.indexOf('</details>', open);
  assert.ok(open > html.indexOf('desktop-launch'));
  assert.match(html.slice(open, close), /More details/);
  assert.ok(html.indexOf('Link integrity') > open && html.indexOf('Link integrity') < close);
  assert.doesNotMatch(html.slice(open, open + 60), /open/);
});

test('an example opens the chat prefilled, never sent by itself', () => {
  assert.match(js, /data-example/);
  assert.match(js, /selectView\('chat'\)/);
  assert.match(js, /q\.value=b\.dataset\.example/);
  assert.doesNotMatch(js, /data-example[^;]*sendChat/);
});

test('the simple hero is visible before sign-in, examples lead to sign-in', () => {
  const login = html.slice(html.indexOf('<section id="login"'), html.indexOf('<section id="pair"'));
  assert.match(login, /Tell your computer what to do/);
  assert.match(login, /shows a receipt when it is done/);
  assert.match(login, /Connected\. Working\. Done\. Money and deleting always ask first\./);
  assert.equal((login.match(/<a href="\/auth\/google\?next=%2Flink%2Fremote\.html">/g) || []).length, 3);
  assert.match(login, /Sign in with Google/);
  assert.ok(login.indexOf('Tell your computer what to do') < login.indexOf('Sign in with Google'));
  assert.doesNotMatch(login, /harness|mandate|runtime|pairing|TLS|integrity/i);
});


test('Intelligens Connect: advanced names, plain meaning, orange AI Run Computer demo', () => {
  assert.ok((html.match(/Intelligens Connect/gi) || []).length >= 5);
  assert.doesNotMatch(html, />Gameboard</);
  assert.match(html, /Your chats, connected to your computer/);
  assert.match(html, /AI RUN COMPUTER/);
  assert.match(html, /LaserVision<\/b> sees your screen/);
  assert.match(html, /ChatGPT can run your computer/);
  assert.match(html, /AI RUN YOUR WEB/);
  assert.match(html, /CDP<\/b> drives your browser/);
  assert.match(html, /aria-label="Demo: ChatGPT asks, the computer works, a receipt lands"/);
  assert.match(css, /\.ai-run-computer\{border-color:#ff7a1a/);
  assert.match(css, /@keyframes ai-cursor/);
  assert.match(css, /prefers-reduced-motion:reduce/);
});

test('Link is chat first: clean chat, IDE access one press away, compact plan strip', () => {
  const core = html.slice(html.indexOf('ide-base'), html.indexOf('link-simple', html.indexOf('ide-base')));
  assert.match(core, /ide-base/);
  assert.match(core, /JACO LINK/);
  assert.doesNotMatch(html, /LINK = LOCAL/);
  assert.doesNotMatch(html, /\\u2014/);
  assert.match(core, /Clean chat, full access/);
  assert.match(core, /same receipt/);
  assert.match(core, /id="linkChatInput"/);
  assert.match(core, /data-go="ide">Open IDE/);
  assert.match(core, /Intelligens Connect/);
  assert.ok(html.indexOf('ide-base') < html.indexOf('link-simple', html.indexOf('ide-base')));
  assert.match(html, />IDE<\/button>/);
  assert.match(js, /linkChatInput/);
  assert.match(js, /sendChat/);
  assert.match(js, /chatRefreshGen/);
  assert.match(js, /host!==selected\|\|gen!==chatRefreshGen/);
  assert.match(js, /linkChatInput'\);if\(draft\)draft\.value=''/);
  assert.match(css, /\.ide-base\{/);
});
