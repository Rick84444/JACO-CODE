import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCognitiveLibrary } from '../../agents/lib/cognitive-library.mjs';
import { buildContextPacket } from '../../agents/lib/context-packet.mjs';

test('keywords restore multiple intuitions, preserve revisions and exclude private entries after restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'jaco-cognitive-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'memory.sqlite');let db=new DatabaseSync(file);let lib=createCognitiveLibrary(db);
  lib.recordIntuition({id:'i-1',sourceRef:'event:1'});
  lib.recordIntuition({id:'i-2',sourceRef:'event:2'});
  lib.indexMemory({id:'m-1',sourceRef:'memory:m-1',type:'code_snippet',keys:['cognitive.memory'],keywords:['minne','delmål','constructor'],intuitionIds:['i-1','i-2']});
  lib.indexMemory({id:'m-2',sourceRef:'memory:m-2',category:'feeling',visibility:'private',keywords:['minne'],intuitionIds:['i-1']});
  lib.recordIntuition({id:'i-1',sourceRef:'event:3',status:'ended',expectedRevision:1});
  assert.throws(()=>lib.recordIntuition({id:'i-1',sourceRef:'event:4',expectedRevision:1}),/REVISION_CONFLICT/);
  assert.throws(()=>lib.indexMemory({id:'bad',sourceRef:'memory:bad',intuitionIds:['unknown']}),/ROOT_UNKNOWN/);
  db.close();db=new DatabaseSync(file);lib=createCognitiveLibrary(db);
  try{
    const hits=lib.recall({query:'memory',category:'code'});
    assert.equal(hits.length,1);assert.equal(hits[0].memory_id,'m-1');
    assert.deepEqual(hits[0].intuitions.map(x=>[x.intuition_id,x.status]),[['i-1','ended'],['i-2','active']]);
    assert.equal(lib.recall({query:'subgoal'})[0].memory_id,'m-1');
    assert.deepEqual(lib.recall({intuitionId:'i-1',category:'feeling'}),[]);
    assert.equal(lib.history('i-1').root.original_ref,'event:1');
    assert.equal(lib.history('i-1').revisions.length,2);
  }finally{db.close()}
});
test('orientation preserves original goal and current step without granting authority',()=>{
  const mission={id:'m',goal:'Index keywords',allowedTasks:['repo-read'],metadata:{parent:{graphId:'g',nodeKey:'s',intuitionId:'i',intuitionStatement:'Preserve continuity'}}};
  const packet=buildContextPacket({mission,strategicContext:{fresh:true,graphStatus:'ACTIVE',board:{goalId:'i',objective:'Build memory'},selectedMove:{stepId:'s'}}});
  assert.equal(packet.orientation.originalIntent,'Preserve continuity');
  assert.equal(packet.orientation.position.nodeId,'s');
  assert.equal(packet.orientation.intuitionId,'i');
  assert.deepEqual(packet.authority.allowedTasks,['repo-read']);
  assert.equal(buildContextPacket({mission:{id:'solo',goal:'A'}}).orientation.originalIntent,null);
});
