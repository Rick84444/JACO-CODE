import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gaugeModel, desktopStartPlan, downloadPlan, DESKTOP_LOCAL_URL } from '../../site/jacocode.com/public/link/gauges.mjs';

const read = f => readFileSync(new URL('../../' + f, import.meta.url), 'utf8');
const health = {
  collectedAt: '2026-12-22T20:00:00Z',
  cpu: { loadPct: null, cores: 16 },
  memory: { usedPct: 76.1, freeMb: 8123 },
  disk: { usedPct: 88.4, freeGb: 30.2 },
  internet: { ok: true, latencyMs: 23 },
};

test('gauges show only real report values, advanced term with plain explanation', () => {
  const m = gaugeModel({ online: true, stale: false, health });
  assert.equal(m.state, 'live');
  const [cpu, ram, disk, net] = m.gauges;
  assert.equal(cpu.term, 'CPU'); assert.match(cpu.plain, /processor/);
  assert.equal(cpu.pct, null); assert.equal(cpu.value, 'not observed');
  assert.match(cpu.detail, /not observed.*Windows.*16 cores/);
  assert.equal(ram.pct, 76.1); assert.match(ram.value, /76% used/); assert.match(ram.detail, /8123 MB free/);
  assert.equal(disk.pct, 88.4); assert.match(disk.detail, /30\.2 GB free/);
  assert.equal(net.value, 'reachable'); assert.match(net.detail, /23 ms.*throughput not observed/);
});

test('offline, no report and stale never present invented or live-looking values', () => {
  for (const computer of [null, { online: false, health: null }, { online: true, health: null }]) {
    const m = gaugeModel(computer);
    assert.ok(m.gauges.every(g => g.pct === null && g.value === 'not observed' && /not observed/.test(g.detail)));
  }
  assert.equal(gaugeModel({ online: false, health }).state, 'offline');
  assert.equal(gaugeModel({ online: true, stale: true, health }).state, 'stale');
  const broken = gaugeModel({ online: true, health: { cpu: {}, memory: {}, disk: {}, internet: {} } });
  assert.ok(broken.gauges.every(g => g.pct === null && /not observed/.test(g.detail)));
});

test('Desktop press starts local Desktop on Windows, exact reason elsewhere, never silent', () => {
  const win = desktopStartPlan({ windows: true });
  assert.equal(win.action, 'start-local');
  assert.equal(win.startUrl, 'jaco://start');
  assert.equal(win.localUrl, DESKTOP_LOCAL_URL);
  assert.match(win.status, /port 3000/);
  const other = desktopStartPlan({ windows: false });
  assert.equal(other.action, 'explain');
  assert.match(other.status, /Windows computer \(port 3000/);
  assert.ok(win.status.length > 20 && other.status.length > 20);
});

test('light download names the real payload size, missing size is not observed', () => {
  const plan = downloadPlan({ version: '0.25.28', files: { windows: { bytes: 185099405 } } });
  assert.equal(plan.starterUrl, '/install.ps1');
  assert.equal(plan.payloadMb, 177);
  assert.match(plan.label, /Small starter first.*177 MB, checksum-verified/);
  assert.match(downloadPlan(null).label, /size not observed/);
});

test('Link wires gauges, Desktop status and the explicit Desktop and Lite downloads', () => {
  const remote = read('site/jacocode.com/public/link/remote.html');
  assert.match(remote, /id="computerGauges"/);
  assert.match(remote, /\/link\/gauges\.css/);
  assert.match(remote, /id="desktopStartStatus"/);
  assert.match(remote, /href="\/link\/install\.html">Follow the setup guide/); // one place decides which download is offered
  assert.doesNotMatch(remote, /install\.ps1/);
  assert.doesNotMatch(remote, /JACO-Setup\.exe/);
  const install = read('site/jacocode.com/public/link/install.html');
  assert.match(install, /id="download"[^>]*href="\/download\/JACO-Setup\.exe"/);
  assert.match(install, /id="download-lite"[^>]*href="\/install\.ps1"/);
  const remoteJs = read('site/jacocode.com/public/link/remote.js');
  assert.match(remoteJs, /mountGauges\(\{document,t\}\)/);
});
