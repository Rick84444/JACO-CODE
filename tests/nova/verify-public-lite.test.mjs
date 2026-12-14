import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import { verifyPublicLite } from '../../tools/verify-public-lite.mjs';

const archives = ['jaco-lite.zip', 'jaco-lite-windows.zip', 'jaco-lite-android.zip'];
const checksum = '/download/jaco-lite-windows.zip.sha256';
const windowsZip = '/download/jaco-lite-windows.zip';
const tag = '<script type="module" async fetchpriority="low" src="https://jacocode.com/.webmcp/bridge.js" data-packs="c2pa,mcp-server-client"></script>';
const hash = data => createHash('sha256').update(data).digest('hex');

async function fixture(t, override = () => undefined, badLength = false) {
  const dir = await mkdtemp(join(tmpdir(), 'jaco-public-lite-'));
  const published = new Map([
    ...['index.html', 'agents.html', 'install.sh', 'install.ps1', 'style.css', 'brand/jaco-logo.png',
      'agent-services.json', 'llms.txt', 'sitemap.xml'].map(name => ['/' + name, Buffer.from(name + ' bytes\n')]),
    ...archives.map(name => ['/download/' + name, Buffer.from('archive for ' + name)]),
  ]);
  const files = Object.fromEntries(archives.map(name => {
    const data = published.get('/download/' + name);
    const sha256 = hash(data);
    published.set('/download/' + name + '.sha256', Buffer.from(`${sha256}  ${name}\n`));
    return [name, { file: name, bytes: data.length + (badLength && name === 'jaco-lite-windows.zip' ? 1 : 0), sha256 }];
  }));
  published.set('/download/latest.json', Buffer.from(JSON.stringify({ files })));
  for (const [file, bytes] of published) {
    if (archives.some(name => file === '/download/' + name)) continue;
    const dest = join(dir, file.slice(1));
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
  }
  const seen = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const fresh = url.searchParams.has('_jaco_verify');
    const path = url.pathname === '/' ? '/index.html' : url.pathname.replace('/assets/', '/download/');
    seen.push({ path, fresh, cacheControl: req.headers['cache-control'] });
    res.setHeader('cf-cache-status', fresh ? 'MISS' : 'HIT');
    if (url.pathname === windowsZip) {
      res.writeHead(302, { location: '/assets/jaco-lite-windows.zip' + url.search });
      return res.end();
    }
    const original = published.get(path);
    if (!original) return res.writeHead(404).end();
    const body = override({ path, fresh, seen, original }) ?? (path === '/index.html' ? Buffer.concat([original, Buffer.from(tag)]) : original);
    res.end(body);
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const logs = [];
  return {
    seen, logs,
    verify: () => verifyPublicLite(dir, {
      origin: `http://127.0.0.1:${server.address().port}`,
      delays: [0, 0, 0],
      timeoutMs: 2000, waitMs: 4000,
      log: line => logs.push(line),
    }),
  };
}

test('retries HTTP-200 stale bytes and passes only after the canonical checksum recovers', async t => {
  const f = await fixture(t, ({ path, fresh, seen, original }) => {
    if (path === checksum && !fresh && seen.filter(req => req.path === path && !req.fresh).length === 1) {
      return Buffer.from('0'.repeat(64) + original.toString().slice(64));
    }
  });
  await f.verify();
  assert.ok(f.logs.some(line => line.includes(`PUBLIC_DIAGNOSTIC_ONLY ${checksum} cache-busted=match`)));
  assert.ok(f.logs.some(line => line.includes(`PUBLIC_CANONICAL_VERIFIED ${checksum} attempt=2`)));
  assert.ok(f.seen.some(req => req.path === checksum && req.fresh && req.cacheControl === 'no-cache'));
  assert.ok(f.seen.filter(req => req.path === checksum && !req.fresh).every(req => !req.cacheControl));
  assert.ok(f.logs.some(line => line.includes(`PUBLIC_CANONICAL_VERIFIED ${windowsZip} attempt=1`)));
});

test('a permanently stale canonical link stays red even when its cache-busted request matches', async t => {
  const f = await fixture(t, ({ path, fresh, original }) => {
    if (path === checksum && !fresh) return Buffer.from('0'.repeat(64) + original.toString().slice(64));
  });
  await assert.rejects(f.verify(), /PUBLIC_CANONICAL_MISMATCH .*windows.zip.sha256.*cache-busted=match/);
  assert.equal(f.seen.filter(entry => entry.path === checksum && !entry.fresh).length, 3);
  assert.ok(!f.logs.some(line => line.includes(`PUBLIC_CANONICAL_VERIFIED ${checksum}`)));
});

test('the redirected ZIP stays red when bytes have the correct length but wrong SHA-256', async t => {
  const f = await fixture(t, ({ path, original }) => {
    if (path === windowsZip) return Buffer.alloc(original.length, 7);
  });
  await assert.rejects(f.verify(), /PUBLIC_CANONICAL_MISMATCH .*windows.zip.*sha256=.*cache-busted=mismatch/);
});

test('the ZIP stays red when SHA-256 matches but manifest byte count does not', async t => {
  const f = await fixture(t, undefined, true);
  await assert.rejects(f.verify(), /PUBLIC_CANONICAL_MISMATCH .*windows.zip.*sha256=/);
});
