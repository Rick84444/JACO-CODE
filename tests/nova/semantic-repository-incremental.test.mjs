import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SemanticRepositoryModel } from '../../runtime/src/server/continuum/semanticRepositoryModel.mjs';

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
