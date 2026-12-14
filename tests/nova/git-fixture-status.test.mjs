import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, writeFile, rm, symlink, link, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createGitFixtureStatus } from '../../runtime/src/server/connected/gitFixtureStatus.mjs';

const oid = (body) => createHash('sha1').update('blob ' + Buffer.byteLength(body) + '\0').update(body).digest();
function indexBytes(name = 'fixture.txt', payload = 'approved fixture\n') {
  const size = 12 + Math.ceil((62 + name.length + 1)/8)*8;
  const buf = Buffer.alloc(size);
  buf.write('DIRC');
  buf.writeUInt32BE(2, 4);
  buf.writeUInt32BE(1, 8);
  buf.writeUInt32BE(0o100644, 12+24);
  oid(payload).copy(buf,12+40);
  buf.writeUInt16BE(name.length,12+60);
  buf.write(name,12+62);
  return Buffer.concat([buf,createHash('sha1').update(buf).digest()]);
}
async function repo(t) {
  const tmp = await realpath(await mkdtemp(path.join(os.tmpdir(),'jaco-git-fixture-status-')));
  const root = path.join(tmp,'trusted');
  t.after(() => rm(tmp,{recursive:true,force:true}));
  await mkdir(path.join(root,'.git'),{recursive:true});
  await writeFile(path.join(root,'.git','index'),indexBytes());
  const file = path.join(root,'fixture.txt');
  await writeFile(file,'approved fixture\n');
  return {tmp,root,file,index:path.join(root,'.git','index'),status:createGitFixtureStatus({fixtureRoot:root})};
}
const unavailable = {ok:false,error:'JACO_GIT_FIXTURE_UNAVAILABLE'};
test('fixed tracked fixture status detects raw content changes and absence without listing bytes or paths', async t => {
  const {status,root,file} = await repo(t);
  await writeFile(path.join(root,'.git','config'),'[core]\nfsmonitor = impossible-external-command\n');
  await writeFile(path.join(root,'untracked-secret-name'), 'unknown private content');
  assert.deepEqual(await status({}),{ok:true,data:{status:'CLEAN'}});
  await writeFile(file,'modified PRIVATE contents\n');
  assert.deepEqual(await status({}),{ok:true,data:{status:'MODIFIED'}});
  await rm(file);
  assert.deepEqual(await status({}),{ok:true,data:{status:'MISSING'}});
});
test('refuses caller args, relative or absent root, unknown index layout, corrupt checksum and oversized content', async t => {
  const {status,index,file} = await repo(t);
  for (const bad of [{path:'anything'},{flags:['-c']},{command:'fake'},null,[],{}]) {
    if (bad && Object.keys(bad).length===0 && !Array.isArray(bad)) continue;
    assert.deepEqual(await status(bad),unavailable);
  }
  assert.deepEqual(await createGitFixtureStatus({})({}),unavailable);
  assert.deepEqual(await createGitFixtureStatus({fixtureRoot:'relative'})({}),unavailable);
  await writeFile(file,Buffer.alloc(16*1024+1));
  assert.deepEqual(await status({}),unavailable);
  await writeFile(file,'approved fixture\n');
  await writeFile(index,indexBytes('other-file.txt'));
  assert.deepEqual(await status({}),unavailable);
  const corrupt = indexBytes(); corrupt[10] ^= 1;
  await writeFile(index,corrupt);
  assert.deepEqual(await status({}),unavailable);
  await writeFile(index,Buffer.concat([indexBytes(),Buffer.of(0)]));
  assert.deepEqual(await status({}),unavailable);
});
test('rejects hardlinks, redirected worktrees and gitdir junctions/directory symlinks', async t => {
  const {status,tmp,root,file} = await repo(t);
  const outside = path.join(tmp,'external');
  await writeFile(outside,'approved fixture\n');
  await rm(file);
  await link(outside,file);
  assert.deepEqual(await status({}),unavailable);
  await rm(path.join(root,'.git'),{recursive:true});
  await writeFile(path.join(root,'.git'),'gitdir: ../external\n');
  assert.deepEqual(await status({}),unavailable);
  await rm(path.join(root,'.git'));
  const gitdir = path.join(tmp,'external-git');
  await mkdir(gitdir);
  await writeFile(path.join(gitdir,'index'),indexBytes());
  await symlink(gitdir,path.join(root,'.git'),process.platform==='win32'?'junction':'dir');
  assert.deepEqual(await status({}),unavailable);
});

test('actual Link host only exposes its configured synthetic fixture to own device and never forwards it', async t => {
  const {default:EventEmitter}=await import('node:events');
  const {createJacoLinkHost}=await import('../../runtime/src/server/connected/jacoLinkHost.mjs');
  const {tmp,root}=await repo(t);
  const target='own-synthetic-device-1';
  const file=path.join(tmp,'host.json');
  await writeFile(file,JSON.stringify({hostToken:'fixture-token',deviceId:target,origin:'https://jacocode.com'}));
  class Socket extends EventEmitter {
    readyState=1;
    sent=[];
    send(raw){ this.sent.push(JSON.parse(raw)); }
    close(){ this.readyState=3; }
  }
  let proxyCalls=0;
  for (const [nativeReadEnabled,nativeGitFixtureRoot,expected] of [[false,root,403],[true,undefined,422],[true,root,200]]) {
    const ws=new Socket();
    const host=createJacoLinkHost({file,nativeReadEnabled,nativeGitFixtureRoot,websocketFactory:()=>ws,
      fetchImpl:async()=>{proxyCalls++;throw Error('must not fetch');}});
    host.resume();
    async function send({device=target,body={}}={}) {
      ws.emit('message',Buffer.from(JSON.stringify({type:'rpc',id:'fixture-status-001',method:'POST',
        path:'/api/aura/workbench/link/native/git-fixture-status',target:device,body})));
      // Local file I/O must complete before we test the outbound receipt.
      for (let i=0;i<100 && !ws.sent.length;i++) await new Promise(resolve=>setTimeout(resolve,10));
      return ws.sent.shift();
    }
    assert.equal((await send({device:'wrong-synthetic-device'})).status,403);
    assert.equal((await send({body:{path:'not-allowed'}})).status,403);
    const valid=await send();
    assert.equal(valid.status,expected);
    if(expected===200) assert.deepEqual(valid.body,{status:'CLEAN'});
    host.stop();
  }
  assert.equal(proxyCalls,0);
});
