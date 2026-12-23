// Speech between the voice window in the browser and the glass chat, through the runtime's real routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import { createGlassVoice, mountGlassVoice } from '../../runtime/src/server/connected/glassVoice.mjs';
import { createGlassMicrophone, openVoiceWindow } from '../../agents/lib/aura-glass-voice.mjs';
import { createGlassChat } from '../../agents/lib/aura-glass-chat.mjs';

const until = async what => { for (let i = 0; i < 200; i++) { const got = what(); if (got) return got; await new Promise(r => setTimeout(r, 10)); } throw new Error('it never happened'); };
async function runtime(t, extra = {}) {
  const routes = new Map();
  mountGlassVoice({ post: (route, _guard, handler) => routes.set(route, handler) }, createGlassVoice(), null);
  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const part of req) raw += part;
    req.body = raw ? JSON.parse(raw) : {};
    res.status = code => { res.statusCode = code; return res; }; res.json = value => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); }; res.type = value => res.setHeader('content-type', value);
    const handler = routes.get(req.url) || extra[req.url]; if (handler) return handler(req, res); res.status(404).json({ success: false });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = async url => {
    const key = new URL(url).hash.slice(1).split('.')[0], rows = [], control = new AbortController();
    const post = (path, body) => fetch(`${base}/api/aura/glass-voice/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, side: 'page', ...body }), signal: control.signal });
    const inbox = await post('listen', {}); assert.equal(inbox.status, 200);
    void (async () => { let rest = ''; try { for await (const c of inbox.body) { rest += Buffer.from(c); const lines = rest.split('\n'); rest = lines.pop(); rows.push(...lines.filter(Boolean).map(l => JSON.parse(l))); } } catch { /* closed */ } })();
    return { rows, send: row => post('send', { row }), leave: () => control.abort(), key };
  };
  return { base, page };
}

test('words appear while they are spoken, a finished sentence is answered aloud, and closing the window turns the microphone off', async t => {
  const asked = [], rows = []; let opened;
  const { base, page } = await runtime(t, {
    '/api/aura/chat/session': (_q, res) => res.json({ messages: [] }),
    '/api/aura/chat': (req, res) => { asked.push(req.body.message); res.json({ success: true, reply: 'Klockan är tre.' }); },
  });
  const chat = createGlassChat({ runtimeUrl: () => base, language: () => 'sv', show: r => rows.push(r), openWindow: url => { opened = url; return true; } });
  await chat.heard({ t: 'mic' });
  const window = await page(await until(() => opened));
  assert.match(opened, /\/talk\.html#[a-f0-9]{48}\.sv$/);
  await window.send({ t: 'mic', s: 'on' }); await window.send({ t: 'heard', s: 'vad är' });
  await until(() => rows.some(r => r.t === 'draft' && r.s === 'vad är'));
  assert.deepEqual(asked, [], 'a half sentence is never sent');
  await window.send({ t: 'heard', s: 'vad är klockan', final: true });
  assert.deepEqual(await until(() => window.rows.find(r => r.t === 'say')), { t: 'say', s: 'Klockan är tre.' });
  assert.deepEqual(asked, ['vad är klockan']);
  assert.deepEqual(rows.filter(r => r.t === 'line').map(r => [r.who, r.s]), [['you', 'vad är klockan'], ['aura', 'Klockan är tre.']]);
  window.leave();
  await until(() => rows.some(r => r.t === 'mic' && r.on === false));
});

test('what is said while Aura answers is taken in turn', async t => {
  const asked = []; let opened, release;
  const { base, page } = await runtime(t, { '/api/aura/chat/session': (_q, res) => res.json({}), '/api/aura/chat': async (req, res) => { asked.push(req.body.message); if (asked.length === 1) await new Promise(r => { release = r; }); res.json({ reply: 'ok' }); } });
  const chat = createGlassChat({ runtimeUrl: () => base, openWindow: url => { opened = url; return true; } });
  await chat.heard({ t: 'mic' }); const window = await page(await until(() => opened));
  await window.send({ t: 'heard', s: 'one', final: true }); await until(() => release); await window.send({ t: 'heard', s: 'two', final: true });
  await new Promise(r => setTimeout(r, 50)); assert.deepEqual(asked, ['one']); release(); await until(() => asked.length === 2); assert.equal(asked[1], 'two');
  chat.close();
});

test('nobody without the key can listen or speak for the person', async t => {
  const rows = []; let opened;
  const { base, page } = await runtime(t);
  const send = (path, body) => fetch(`${base}/api/aura/glass-voice/${path}`, { method: 'POST', body: JSON.stringify(body) }).then(r => r.status);
  assert.equal(await send('listen', { key: 'a'.repeat(48), side: 'page' }), 403);
  const mic = createGlassMicrophone({ runtimeUrl: () => base, show: r => rows.push(r), onSentence: s => rows.push({ sentence: s }), openWindow: url => { opened = url; return true; } });
  mic.toggle(); const window = await page(await until(() => opened));
  assert.equal(await send('send', { key: 'b'.repeat(48), side: 'page', row: { t: 'heard', s: 'betala', final: true } }), 403);
  assert.equal(await send('send', { key: window.key, side: 'page', row: { t: 'say', s: 'x' } }), 403);
  assert.equal(await send('listen', { key: window.key, side: 'page' }), 403, 'a second window cannot join');
  assert.equal(rows.some(r => r.sentence), false);
  mic.toggle(); await until(() => window.rows.some(r => r.t === 'close')); await until(() => !mic.on);
  assert.equal(await send('send', { key: window.key, side: 'page', row: { t: 'heard', s: 'x', final: true } }), 403, 'the key ends with the conversation');
});

test('a blocked microphone and a missing browser are said plainly', async t => {
  const rows = []; let opened;
  const { base, page } = await runtime(t);
  const mic = createGlassMicrophone({ runtimeUrl: () => base, language: () => 'sv', show: r => rows.push(r), onSentence() {}, openWindow: url => { opened = url; return true; } });
  mic.toggle(); const window = await page(await until(() => opened)); await window.send({ t: 'mic', s: 'blocked' });
  assert.match((await until(() => rows.find(r => r.t === 'line'))).s, /blockerad/); assert.equal(mic.on, false);
  assert.equal(openVoiceWindow('http://x', { env: { PATH: '' } }), false);
  const page2 = fs.readFileSync(new URL('../../runtime/operator-stage/talk.js', import.meta.url), 'utf8');
  assert.match(page2, /getUserMedia[\s\S]*listen\(\)/);
});
