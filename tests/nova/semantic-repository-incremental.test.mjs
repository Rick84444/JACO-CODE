import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SemanticRepositoryModel, repositorySourceView } from '../../runtime/src/server/continuum/semanticRepositoryModel.mjs';

test('canonical repository extraction reuses unchanged content and rebuilds affected edges',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-extract-'));
  try{
    const workspace=path.join(root,'workspace'),state=path.join(root,'state');
    fs.mkdirSync(workspace);fs.mkdirSync(state);
    const a=path.join(workspace,'a.mjs'),b=path.join(workspace,'b.mjs');
    fs.writeFileSync(a,"import {b} from './b.mjs'; export const a=b;");
    fs.writeFileSync(b,"export const b=1;");
    const opts={workspaceRoot:workspace,stateRoot:state,events:{append(){}}};
    const model=new SemanticRepositoryModel(opts);
    const first=model.scan();
    assert.equal(first.summary.extractedFileCount,2);
    const repeat=new SemanticRepositoryModel(opts).scan();
    assert.equal(repeat.summary.reusedFileCount,2);
    assert.equal(repeat.snapshotHash,first.snapshotHash);
    fs.writeFileSync(a,"export const a=2;");
    const changed=model.scan();
    assert.equal(changed.summary.reusedFileCount,1);
    assert.equal(changed.summary.extractedFileCount,1);
    assert.equal(changed.edges.length,0);
    assert.notEqual(changed.snapshotHash,first.snapshotHash);
  }finally{fs.rmSync(root,{recursive:true,force:true})}
});

test('source outline gives navigable AST declarations without asserting runtime correctness',()=>{
  const text=["import { read } from './io.mjs';","export function run() {","  return read();","}","class Worker {","  start() { return run(); }","}"].join('\n');
  const outline=repositorySourceView(text,'src/work.mjs');
  assert.equal(outline.lineCount,7);
  assert.match(outline.sourceSha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(outline.imports,['./io.mjs']);
  assert.ok(outline.exports.includes('run'));
  if(outline.parser==='typescript-ast'){
    assert.equal(outline.parseDiagnostics,0);
    assert.deepEqual(outline.declarations.find(d=>d.name==='run'),{name:'run',kind:'FunctionDeclaration',startLine:2,endLine:4,exported:true});
    const method=outline.declarations.find(d=>d.name==='Worker.start');
    assert.equal(method.startLine,6);assert.equal(method.endLine,6);
  }else{
    assert.equal(outline.parser,'deterministic-regex-fallback');
    assert.equal(outline.parseDiagnostics,null);
    assert.deepEqual(outline.declarations,[]);
  }
  const lines=repositorySourceView(text,'src/work.mjs',{view:'lines',startLine:2,endLine:4});
  assert.equal(lines.text,"export function run() {\n  return read();\n}");
  assert.equal(lines.sourceSha256,outline.sourceSha256);
  assert.equal(lines.truncated,false);
  assert.notEqual(repositorySourceView(text+'\n','src/work.mjs').sourceSha256,outline.sourceSha256);
});

test('source views are bounded and non-AST files never invent symbol locations',()=>{
  const fallback=repositorySourceView('title\ncontent','README.md');
  assert.equal(fallback.parser,'deterministic-regex-fallback');
  assert.equal(fallback.parseDiagnostics,null);
  assert.deepEqual(fallback.declarations,[]);
  assert.throws(()=>repositorySourceView('one','x.js',{view:'lines',startLine:0}),/REPOSITORY_LINE_RANGE_INVALID/);
  assert.throws(()=>repositorySourceView('one','x.js',{view:'lines',startLine:1,endLine:401}),/REPOSITORY_LINE_RANGE_INVALID/);
  assert.throws(()=>repositorySourceView('one','x.js',{view:'unknown'}),/REPOSITORY_SOURCE_VIEW_INVALID/);
  const clipped=repositorySourceView('x'.repeat(25000),'x.js',{view:'lines'});
  assert.equal(clipped.text.length,20000);assert.equal(clipped.truncated,true);
});
