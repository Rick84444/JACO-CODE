import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createCodingWorkspace, codingWorkspaceExecutionEnv} from '../../agents/lib/coding-workspace.mjs';
import {execSync} from 'node:child_process';
import {normalizeCodingContract} from '../../agents/lib/coding-contract.mjs';

function fixture(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-rw-boundary-'));
  const root=path.join(base,'repo'); fs.mkdirSync(root);
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const contract=normalizeCodingContract({objective:'bounded edit',scope:{allowed:['src/**']},acceptance:['verified read/write']});
  fs.mkdirSync(path.join(root,'src'));
  const workspace=createCodingWorkspace({root});
  return {base,root,contract,workspace};
}

test('canonical workspace writes and reads allowed source with matching evidence',async t=>{
  const {root,contract,workspace}=fixture(t);
  const write=await workspace.execute({type:'repo-write',data:{path:'src/new/file.txt',content:'verified'}},contract);
  const read=await workspace.execute({type:'repo-read',data:{path:'src/new/file.txt'}},contract);
  assert.equal(read.content,'verified'); assert.equal(write.afterSha256,read.sha256);
  assert.deepEqual(fs.readdirSync(path.join(root,'src/new')),['file.txt']);
  await assert.rejects(workspace.execute({type:'repo-write',data:{path:'outside.txt',content:'no'}},contract),/SCOPE_DENIED/);
});

test('packaged Node directory is visible to contracted npm tests without forwarding secrets', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jaco-npm-bin-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const nodePath = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
  const basePath = process.platform === 'win32' ? 'C:\\Windows\\System32' : '/usr/bin';
  const env = codingWorkspaceExecutionEnv({
    env:{ PATH:basePath, GEMINI_API_KEY:'private-test-value', NODE_TEST_CONTEXT:'child' },
    execPath:nodePath, platform:process.platform,
  });
  assert.equal(env.PATH, dir + path.delimiter + basePath);
  assert.equal('GEMINI_API_KEY' in env, false);
  assert.equal('NODE_TEST_CONTEXT' in env, false);
  assert.equal(codingWorkspaceExecutionEnv({env,execPath:nodePath,platform:process.platform}).PATH,env.PATH);
  if (process.platform !== 'win32') {
    const npm = path.join(dir, 'npm');
    fs.writeFileSync(npm, ['#!/bin/sh', 'echo verified-npm-sibling', ''].join(String.fromCharCode(10)), { mode: 0o755 });
    assert.equal(execSync('npm --version', { env, encoding:'utf8' }).trim(), 'verified-npm-sibling');
  }
});

test('directory junction cannot redirect read or write outside the workspace',async t=>{
  const {base,root,contract,workspace}=fixture(t);
  const external=path.join(base,'external');fs.mkdirSync(external);fs.writeFileSync(path.join(external,'file.txt'),'unchanged');
  fs.symlinkSync(external,path.join(root,'src/link'),process.platform==='win32'?'junction':'dir');
  for(const type of ['repo-read','repo-write','repo-list']) await assert.rejects(workspace.execute({type,data:{path:type==='repo-list'?'src/link':'src/link/file.txt',content:'bad'}},contract),/LINK_DENIED/);
  assert.equal(fs.readFileSync(path.join(external,'file.txt'),'utf8'),'unchanged');
});

test('hardlinked source cannot reveal or replace another file',async t=>{
  const {base,root,contract,workspace}=fixture(t);
  const external=path.join(base,'private.txt');fs.writeFileSync(external,'private fixture');
  fs.linkSync(external,path.join(root,'src/alias.txt'));
  for(const type of ['repo-read','repo-write']) await assert.rejects(workspace.execute({type,data:{path:'src/alias.txt',content:'bad'}},contract),/HARDLINK_DENIED/);
  assert.equal(fs.readFileSync(external,'utf8'),'private fixture');
});

test('directory listing excludes forbidden entries and linked directories',async t=>{
  const {base,root,contract,workspace}=fixture(t);
  fs.writeFileSync(path.join(root,'src/.env'),'fixture only');fs.writeFileSync(path.join(root,'src/file.txt'),'ok');
  fs.symlinkSync(base,path.join(root,'src/link'),process.platform==='win32'?'junction':'dir');
  const listed=await workspace.execute({type:'repo-list',data:{path:'src'}},contract);
  assert.deepEqual(listed.entries.map(e=>e.name),['file.txt']);
});

// Operator 2026-10-03: exact text replacement, as Claude's Edit tool.
test('repo-edit replaces exactly the named text, keeps CRLF line endings, and refuses ambiguous or missing text',async t=>{
  const {root,contract,workspace}=fixture(t);
  const file=path.join(root,'src','a.js');
  fs.writeFileSync(file,'const a = 1;\r\nconst b = 2;\r\nconst b2 = 2;\r\n');
  const r=await workspace.execute({type:'repo-edit',data:{path:'src/a.js',old:'const a = 1;\nconst b = 2;',new:'const a = 10;\nconst b = 20;'}},contract);
  assert.equal(fs.readFileSync(file,'utf8'),'const a = 10;\r\nconst b = 20;\r\nconst b2 = 2;\r\n');
  assert.deepEqual([r.ok,r.verified,r.replacements],[true,true,1]);
  await assert.rejects(workspace.execute({type:'repo-edit',data:{path:'src/a.js',old:'zzz',new:'y'}},contract),/CODING_EDIT_OLD_NOT_FOUND/);
  await assert.rejects(workspace.execute({type:'repo-edit',data:{path:'src/a.js',old:'const',new:'let'}},contract),/CODING_EDIT_OLD_NOT_UNIQUE:3/);
  const all=await workspace.execute({type:'repo-edit',data:{path:'src/a.js',old:'const',new:'let',replaceAll:true}},contract);
  assert.equal(all.replacements,3);
  assert.equal(fs.readFileSync(file,'utf8'),'let a = 10;\r\nlet b = 20;\r\nlet b2 = 2;\r\n');
  await assert.rejects(workspace.execute({type:'repo-edit',data:{path:'outside.js',old:'x',new:'y'}},contract),/SCOPE_DENIED/);
  await assert.rejects(workspace.execute({type:'repo-edit',data:{path:'src/a.js',old:'let',new:'let'}},contract),/CODING_EDIT_NO_CHANGE/);
  await assert.rejects(workspace.execute({type:'repo-edit',data:{path:'src/a.js',old:'let'}},contract),/CODING_EDIT_NEW_INVALID/);
});

test('repo-read reports raw bytes, not a lossy UTF-8 reconstruction of a changed file',async t=>{
  const {root,contract,workspace}=fixture(t);
  const {createHash}=await import('node:crypto');
  const file=path.join(root,'src','read.txt');
  const initial=await workspace.execute({type:'repo-write',data:{path:'src/read.txt',content:'\uFFFD'}},contract);
  const bad=Buffer.from([0xff]);fs.writeFileSync(file,bad);
  const result=await workspace.execute({type:'repo-read',data:{path:'src/read.txt'}},contract);
  assert.equal(result.verified,true,'raw digest is real even when text is not decodable');
  assert.equal(result.bytes,1);
  assert.equal(result.sha256,createHash('sha256').update(bad).digest('hex'));
  assert.notEqual(result.sha256,initial.afterSha256,'invalid byte is not the previous replacement character');
  assert.equal(result.binary,true);assert.equal(result.content,undefined);
  const good=Buffer.from('\uFEFFåäö\r\n','utf8');fs.writeFileSync(file,good);
  const text=await workspace.execute({type:'repo-read',data:{path:'src/read.txt'}},contract);
  assert.equal(text.bytes,good.length);assert.equal(text.content,good.toString('utf8'));
  assert.equal(text.sha256,createHash('sha256').update(good).digest('hex'));
});
test('a write planned from a verified file read cannot overwrite a later external edit',async t=>{
  const {root,contract,workspace}=fixture(t);
  const {validateCodingTask}=await import('../../agents/lib/coding-contract.mjs');
  const file=path.join(root,'src','shared.txt');fs.writeFileSync(file,'original');
  const read=await workspace.execute({type:'repo-read',data:{path:'src/shared.txt'}},contract);
  const receipt={actionId:'fixture:turn:1',type:'repo-read',ok:true,verified:true,result:read};
  const admitted=validateCodingTask({type:'repo-write',data:{path:'src/shared.txt',content:'planned change'}},contract,[receipt]);
  fs.writeFileSync(file,'external edit');
  await assert.rejects(workspace.execute(admitted,contract),/CODING_FILE_CHANGED/);
  assert.equal(fs.readFileSync(file,'utf8'),'external edit');
  const fresh=await workspace.execute({type:'repo-read',data:{path:'src/shared.txt'}},contract);
  const updated=validateCodingTask({type:'repo-edit',data:{path:'src/shared.txt',old:'external',new:'reviewed'}},contract,[receipt,{...receipt,actionId:'fixture:turn:2',result:fresh}]);
  const result=await workspace.execute(updated,contract);
  assert.ok(result.verified);assert.equal(fs.readFileSync(file,'utf8'),'reviewed edit');
});
test('file changed while scratch file is being synced is not overwritten',async t=>{
  const {root,contract,workspace}=fixture(t);
  const target=path.join(root,'src','shared.txt');fs.writeFileSync(target,'original');
  const sync=fs.fsyncSync;
  fs.fsyncSync=function(fd){const result=sync(fd);fs.writeFileSync(target,'concurrent change');return result;};
  try{
    await assert.rejects(workspace.execute({type:'repo-write',data:{path:'src/shared.txt',content:'planned change'}},contract),/CODING_FILE_CHANGED/);
  }finally{fs.fsyncSync=sync;}
  assert.equal(fs.readFileSync(target,'utf8'),'concurrent change');
  assert.deepEqual(fs.readdirSync(path.dirname(target)),['shared.txt']);
});

test('exclusive scratch collision does not delete a file owned by another operation',async t=>{
  const {root,contract,workspace}=fixture(t);
  const {default:crypto}=await import('node:crypto');
  const target=path.join(root,'src','shared.txt');
  const id='00000000-0000-4000-8000-000000000001';
  const foreign=target+'.'+id+'.tmp';
  fs.writeFileSync(target,'original');fs.writeFileSync(foreign,'other operation');
  const uuid=crypto.randomUUID;crypto.randomUUID=()=>id;
  try {
    await assert.rejects(workspace.execute({type:'repo-write',data:{path:'src/shared.txt',content:'planned change'}},contract),{code:'EEXIST'});
  } finally { crypto.randomUUID=uuid; }
  assert.equal(fs.readFileSync(foreign,'utf8'),'other operation');
  assert.equal(fs.readFileSync(target,'utf8'),'original');
});


test('write and edit refuse verified completion if another writer replaces the installed bytes before readback',async t=>{
  const {root,contract,workspace}=fixture(t);
  const target=path.join(root,'src','shared.txt');
  const rename=fs.renameSync;
  for(const task of [
    {type:'repo-write',data:{path:'src/shared.txt',content:'planned change'}},
    {type:'repo-edit',data:{path:'src/shared.txt',old:'original',new:'planned change'}}
  ]){
    fs.writeFileSync(target,'original');
    fs.renameSync=function(from,to){
      const result=rename(from,to);
      if(to===target)fs.writeFileSync(target,'concurrent change');
      return result;
    };
    try {
      await assert.rejects(workspace.execute(task,contract),/CODING_WRITE_READBACK_MISMATCH/);
    } finally { fs.renameSync=rename; }
    assert.equal(fs.readFileSync(target,'utf8'),'concurrent change');
    assert.deepEqual(fs.readdirSync(path.dirname(target)),['shared.txt']);
  }
});


test('replaceAll rejects oversized expanded output before modifying the source',async t=>{
  const {root,contract,workspace}=fixture(t);
  const target=path.join(root,'src','shared.txt');
  const original='a'.repeat(1000);
  fs.writeFileSync(target,original);
  // A small search term and individually valid replacement can multiply the
  // result enormously. Use a modest fixture, not an actual memory stress test.
  await assert.rejects(workspace.execute({
    type:'repo-edit',data:{path:'src/shared.txt',old:'a',new:'x'.repeat(1500),replaceAll:true}
  },contract),/CODING_EDIT_OUTPUT_TOO_LARGE/);
  assert.equal(fs.readFileSync(target,'utf8'),original);
  assert.deepEqual(fs.readdirSync(path.dirname(target)),['shared.txt']);
  const ok=await workspace.execute({
    type:'repo-edit',data:{path:'src/shared.txt',old:'a',new:'bb',replaceAll:true}
  },contract);
  assert.equal(ok.replacements,1000);
  assert.equal(fs.readFileSync(target,'utf8'),'bb'.repeat(1000));
});
