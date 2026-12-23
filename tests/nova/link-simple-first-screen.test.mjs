import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const dir = 'site/jacocode.com/public/link/';
const html = readFileSync(`${dir}remote.html`, 'utf8');
const js = readFileSync(`${dir}remote.js`, 'utf8');
const css = readFileSync(`${dir}hub.css`, 'utf8');
const loggedIn = html.slice(html.indexOf('<main id="workspace"'));
const core = loggedIn.slice(loggedIn.indexOf('<section id="core"'), loggedIn.indexOf('<details class="link-advanced">'));

test('logged-in Link puts one large command composer before plan and tools', () => {
  assert.ok(core.indexOf('id="linkChatInput"') < core.indexOf('INTELLIGENS CONNECT'));
  assert.ok(loggedIn.indexOf('id="linkChatInput"') < loggedIn.indexOf('id="plan"'));
  assert.match(core, /Tell your computer what to do/);
  assert.match(core, /id="linkChatSend"[^>]*>Send/);
  assert.equal((core.match(/data-example=/g) || []).length, 3);
  assert.match(js, /linkChatInput/);
  assert.match(js, /sendChat\(\)/);
  assert.match(js, /linkChat\.value=b\.dataset\.example;linkChat\.focus\(\)/);
});

test('visible navigation has at most four choices; advanced views remain in More', () => {
  const nav = loggedIn.slice(loggedIn.indexOf('<nav class="tabs"'), loggedIn.indexOf('</nav>'));
  const direct = nav.slice(0, nav.indexOf('<details class="nav-more">'));
  assert.equal((direct.match(/<button /g) || []).length, 3);
  assert.match(direct, /data-desktop-nav data-view="ide">Desktop/);
  assert.match(nav, /<summary>More<\/summary>/);
  for (const view of ['ide', 'call', 'chats', 'chat', 'memory', 'decisions']) assert.match(nav, new RegExp(`data-view="${view}"`));
  assert.match(nav, /data-view="desktop" hidden/);
});

test('one visible connection status, green only after runtime identity reply', () => {
  assert.equal((html.match(/id="state"/g) || []).length, 1);
  assert.equal((html.match(/id="pcstate"/g) || []).length, 1);
  assert.match(html, /id="runtimeIdentity" hidden/);
  assert.match(js, /verifiedHost=identity\.startsWith\('v'\)\?hostAtStart:null/);
  assert.match(js, /verifiedHost\?'Connected':'Runtime identity not verified'/);
  assert.match(css, /\.state\[data-connected="true"\]/);
  assert.match(html, /id="retry"/);
});

test('Windows setup and real compact gauges sit below the chat', () => {
  assert.match(html, /Set up your Windows computer/);
  assert.match(html, /href="\/install\.ps1" download>Download Windows starter/);
  assert.match(core, /id="computerGauges"/);
  for (const name of ['AI RUN COMPUTER', 'AI RUN YOUR WEB', 'LaserVision sees your screen', 'CDP drives your browser']) assert.ok(core.includes(name));
  assert.ok(core.indexOf('id="linkChatInput"') < core.indexOf('id="computerGauges"'));
  assert.match(css, /\.core-view \.gauges-grid\{grid-template-columns:repeat\(4/);
  assert.doesNotMatch(html, />Gameboard</);
});

test('signed-out path still leads to account sign-in', () => {
  const login = html.slice(html.indexOf('<section id="login"'), html.indexOf('<section id="pair"'));
  assert.match(login, /Tell your computer what to do/);
  assert.match(login, /Sign in with Google/);
  assert.match(css, /prefers-reduced-motion:reduce/);
});
