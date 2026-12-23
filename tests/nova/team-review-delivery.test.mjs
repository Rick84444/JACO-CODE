import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMissionGraph} from '../../gateway/src/seer-mission-graph.mjs';
import {reviewTask} from '../../gateway/src/team-review-delivery.mjs';
import {planView} from '../../runtime/src/server/connected/auraPlan.mjs';
import {createSharedMemory} from '../../runtime/src/server/connected/sharedMemory.mjs';

test('closed manual pass delivers the exact review once across simultaneous polls and restart',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'review-test-'));
  const file=join(dir,'team.db'), team=new DatabaseSync(file);
  const memory=createSharedMemory({file:join(dir,'memory.json')});
  const runtime=createServer(async(req,res)=>{
    let body='';
    for await(const part of req) body+=part;
    res.end(JSON.stringify({success:true,...memory.list(JSON.parse(body))}));
  });
  await new Promise(resolve=>runtime.listen(0,'127.0.0.1',resolve));
  const options={file,runtime:'http://127.0.0.1:'+runtime.address().port};
  let db;
  const open=()=>{
    db=new DatabaseSync(join(dir,'seer.db'));
    return createMissionGraph({db,uid:randomUUID,now:()=>Math.floor(Date.now()/1000)});
  };
  t.after(()=>{runtime.close();db.close();team.close();rmSync(dir,{recursive:true,force:true});});
  const store=open(),id='review-graph',task='U-1234abcd';
  const graph=store.create({id,title:'Read',objective:'['+task+'] Review first steps',
    policy:{source:'team',executor:'manual',autonomy:false,external_spend:false},
    nodes:[{key:'review',title:'Review',objective:'Read the public page',
      contract:{observation_only:true,evidence:'Numrerade steg, oklara ord och ett förenklingsförslag i teamposten.'}}]});
  assert.equal(reviewTask(graph),task);
  for(const patch of [{executor:'nova'},{autonomy:true},{external_spend:true},{outcome_unknown:true}])
    assert.equal(reviewTask({...graph,policy:{...graph.policy,...patch}}),null);
  for(const patch of [{status:'RUNNING'},{objective:'Publish results'},{attempt:1},{contract:{}},{nova_mission_id:'other'}])
    assert.equal(reviewTask({...graph,nodes:[{...graph.nodes[0],...patch}]}),null);
  assert.equal(reviewTask({...graph,objective:graph.objective+' [U-00000000]'}),null);
  assert.equal(reviewTask({...graph,nodes:[{...graph.nodes[0],contract:{observation_only:true,delivery:'team-report/v1'}}]}),task);
  const now=Date.now(),proof='1. Läs. 2. Välj. Oklara begrepp: MCP. Förslag: förenkla.';
  team.exec(`CREATE TABLE items(id TEXT,kind TEXT,status TEXT,holder TEXT,target TEXT,sender TEXT,body TEXT,proof TEXT,at INTEGER,updated INTEGER);
    CREATE TABLE passes(id TEXT,chat TEXT,started INTEGER,ended INTEGER);`);
  team.prepare("INSERT INTO items VALUES(?,'task','DONE',NULL,'|agent|','lead','{}',?,?,?)").run(task,proof,now-1000,now+500);
  team.prepare("INSERT INTO passes VALUES('P-1','agent',?,NULL)").run(now-10);
  const add=goalId=>memory.add({chat:'Agent',kind:'result',goalId,text:proof});
  const poll=()=>store.reconcileReview(id,options);
  add('other');
  assert.equal(await poll(),false);
  const result=add(id);
  assert.equal(await poll(),false);
  team.prepare("UPDATE passes SET ended=?").run(now+600);
  assert.equal(await poll(),false);
  team.prepare("INSERT INTO items VALUES('M-1','message',NULL,NULL,'|lead|','agent',?,NULL,?,?)").run(JSON.stringify({text:proof}),now+450,now+450);
  team.prepare("INSERT INTO items VALUES('M-2','message',NULL,NULL,'|lead|','agent',?,NULL,?,?)").run(JSON.stringify({text:proof}),now+500,now+500);
  team.prepare("UPDATE items SET body=? WHERE kind='task'").run(JSON.stringify({goalId:'other'}));
  assert.equal(await poll(),false);
  team.exec("UPDATE items SET body='{}',proof='' WHERE kind='task'");
  assert.equal(await poll(),false);
  team.prepare("UPDATE items SET proof=? WHERE kind='task'").run(proof);
  const malformed='The review report was delivered without the required numbered findings.';
  const legacyWithDelivery={...graph.nodes[0].contract,delivery:'team-report/v1'};
  db.prepare("UPDATE mission_graph_nodes SET contract=? WHERE graph_id=? AND node_key='review'")
    .run(JSON.stringify(legacyWithDelivery),id);
  team.prepare("UPDATE items SET proof=? WHERE kind='task'").run(malformed);
  memory.add({chat:'Agent',kind:'result',goalId:id,text:malformed});
  team.prepare("INSERT INTO items VALUES('M-3','message',NULL,NULL,'|lead|','agent',?,NULL,?,?)")
    .run(JSON.stringify({text:malformed}),now+450,now+450);
  assert.equal(await poll(),false);
  assert.equal(store.get(id).status,'ACTIVE');
  team.prepare("UPDATE items SET proof=? WHERE kind='task'").run(proof);
  const contract={observation_only:true,delivery:'team-report/v1',evidence:'A screenshot of the tested result.'};
  db.prepare("UPDATE mission_graph_nodes SET contract=? WHERE graph_id=? AND node_key='review'")
    .run(JSON.stringify(contract),id);
  assert.equal(await poll(),false);
  assert.equal(store.get(id).status,'ACTIVE');
  assert.equal(store.get(id).checkpoints.length,0);
  delete contract.evidence;
  db.prepare("UPDATE mission_graph_nodes SET contract=? WHERE graph_id=? AND node_key='review'")
    .run(JSON.stringify(contract),id);
  assert.equal(planView(store.get(id)).progress.done,0);
  const polls = Number(process.env.JACO_REVIEW_STRESS) === 100 ? 100 : 2;
  const results = await Promise.all(Array.from({length:polls},poll));
  assert.equal(results.filter(Boolean).length,1);
  t.diagnostic('Concurrent receipt checks: '+polls+', committed: 1');
  db.close();
  const reopened=open();
  assert.equal(await reopened.reconcileReview(id,options),false);
  const final=reopened.get(id);
  assert.equal(final.status,'VERIFIED');
  assert.equal(planView(final).progress.done,1);
  assert.equal(final.checkpoints.length,1);
  assert.ok(final.nodes[0].evidence_refs.includes('memory:'+result.id));
  assert.ok(final.nodes[0].evidence_refs.includes('team-message:M-1'));
  assert.equal(final.nodes[0].nova_mission_id,null);
  assert.equal(JSON.stringify(final).includes(proof),false);
});
