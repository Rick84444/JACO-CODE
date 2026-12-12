import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJacoLinkHost } from '../../runtime/src/server/connected/jacoLinkHost.mjs';

for (const scenario of ['revoked','401','403','healthy']) {
  test('explicit Link pairing: '+scenario, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-link-explicit-'));
    t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
    const file = path.join(dir,'host.json'), sockets = [];
    let starts = 0;
    fs.writeFileSync(file, JSON.stringify({ hostToken:'z'.repeat(100), deviceId:'old-device' }));
    const host = createJacoLinkHost({
      file,
      fetchImpl: async (url, opts) => {
        assert.equal(url, 'https://jacocode.com/link/v1/start');
        assert.equal(opts.method, 'POST');
        starts++;
        return Response.json({ code:'a'.repeat(20), pollToken:'p'.repeat(40), expiresIn:600 });
      },
      websocketFactory: () => {
        const ws = new EventEmitter();
        ws.readyState = 0;
        ws.terminate = () => { ws.emit('error', Error('closed')); ws.emit('close',1006); };
        sockets.push(ws);
        return ws;
      },
      schedule: () => 1,
      cancel: () => {},
    });
    host.resume();
    assert.equal(sockets.length, 1);
    const old = sockets[0];
    if (scenario === 'revoked') old.emit('close',4003);
    else if (scenario === 'healthy') { old.readyState = 1; old.emit('open'); }
    else old.emit('unexpected-response',null,{ statusCode:Number(scenario), resume(){} });
    assert.equal(starts, 0, 'connection failures must never automatically re-enroll');
    const [a,b] = await Promise.all([host.startPairing(),host.startPairing()]);
    if (scenario === 'healthy') {
      assert.equal(a.state,'CONNECTED');
      assert.equal(starts,0);
    } else {
      assert.equal(a.state,'AWAITING_ACCOUNT_APPROVAL');
      assert.equal(a.pairing.code,b.pairing.code);
      assert.equal(starts,1);
      assert.equal(sockets.length,1);
      assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).hostToken,undefined);
      old.emit('close',4003);
      assert.equal(host.status().state,'AWAITING_ACCOUNT_APPROVAL');
      assert.equal((await host.startPairing()).pairing.code,a.pairing.code);
      assert.equal(starts,1);
    }
  });
}
