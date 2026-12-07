import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { linkAvatarPreview, MAX_LINK_AVATAR_BYTES } from '../../runtime/src/server/connected/jacoLinkAvatarPreview.mjs';
import { avatarDataUrl, mountChatAvatar } from '../../site/jacocode.com/public/link/chat-avatar.js';
import { permittedRemoteCall } from '../../site/jacocode.com/link-protocol.mjs';

const thumb = Buffer.from('UklGRjgAAABXRUJQVlA4ICwAAADQAQCdASoQAAoAAUAmJaACdLoB+AADsAD+8sp//G7IVD7ef/n5nduL+cwAAA==','base64');
const root = path.resolve('test-preview');
const file = path.join(root,'.jaco','link','aura-preview.webp');
function source(bytes=thumb, {symlink=false,nlink=1,ino=2}={}) {
  const stat = {isFile:()=>true,dev:1,ino:2,nlink,size:bytes.length,mtimeMs:1};
  return {
    realpathSync: p=>p===file&&symlink ? path.resolve('other.webp') : p,
    lstatSync: p=>{assert.equal(p,file);return stat;},
    openSync: p=>{assert.equal(p,file);return 123;},
    fstatSync: ()=>({...stat,ino}),
    readSync: (fd, out, offset, n)=>bytes.copy(out,offset,offset,offset+n),
    closeSync: fd=>assert.equal(fd,123),
  };
}
test('opt-in exposes one small still WebP through the existing device, disabled touches no disk', ()=>{
  assert.deepEqual(linkAvatarPreview(root,false,{}),{success:true,state:'DISABLED'});
  assert.deepEqual(linkAvatarPreview(root,true,source()),{
    success:true,state:'READY',mime:'image/webp',width:16,height:10,base64:thumb.toString('base64'),
  });
  const result = linkAvatarPreview(root,true,{realpathSync(){throw Object.assign(Error('missing'),{code:'ENOENT'});}});
  assert.equal(result.state,'ABSENT');
});
test('too large, redirected, substituted and unsupported image payloads never leave the host', ()=>{
  for(const sample of [source(Buffer.alloc(MAX_LINK_AVATAR_BYTES+1)),source(thumb,{symlink:true}),
    source(thumb,{nlink:2}),source(thumb,{ino:21}),source(Buffer.from('<img src="https://elsewhere.invalid">'.repeat(2)))])
    assert.deepEqual(linkAvatarPreview(root,true,sample),{success:true,state:'INVALID'});
  const huge=Buffer.from(thumb);huge.writeUInt16LE(4096,26);
  assert.equal(linkAvatarPreview(root,true,source(huge)).state,'INVALID');
  const animated=Buffer.from(thumb);animated.write('VP8X',12);
  assert.equal(linkAvatarPreview(root,true,source(animated)).state,'INVALID');
});
test('allowlist is one read-only route with no user-controlled path', ()=>{
  const p='/api/aura/workbench/link/avatar';
  assert.equal(permittedRemoteCall('GET',p),true);
  assert.equal(permittedRemoteCall('POST',p),false);
  assert.equal(permittedRemoteCall('GET',p+'?file=elsewhere'),false);
  assert.equal(permittedRemoteCall('GET',p+'/elsewhere'),false);
});
test('client uses only data-image URLs and never attributes old replies to a different host', async()=>{
  const ready={state:'READY',mime:'image/webp',width:16,height:10,base64:thumb.toString('base64')};
  assert.ok(avatarDataUrl(ready)?.startsWith('data:image/webp;base64,'));
  assert.equal(avatarDataUrl({...ready,mime:'image/svg+xml'}),null);
  assert.equal(avatarDataUrl({...ready,base64:'https://example.invalid/'}),null);
  const img={removeAttribute:k=>delete img[k],addEventListener(){}}, caption={};
  const node={dataset:{},querySelector:s=>s==='img'?img:caption};
  const pending=[];
  const ctl=mountChatAvatar({node,send:(...params)=>{assert.equal(params[0],'GET');return new Promise(ok=>pending.push(ok));}});
  const a=ctl.show('host-a'), b=ctl.show('host-b');
  pending[0](ready);await a;
  assert.equal(img.src,undefined);
  pending[1](ready);await b;
  assert.equal(img.src,avatarDataUrl(ready));
  await ctl.show('host-b');
  assert.equal(pending.length,2);
  ctl.clear();
  assert.equal(img.src,undefined);
  assert.equal(img.hidden,true);
});
