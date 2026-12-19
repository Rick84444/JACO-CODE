// Exploratory negative control for the current dispatch path. This creates only
// a temporary local mission and does not run an external action or model.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMissionGraph } from '../../../../gateway/src/seer-mission-graph.mjs';
import { createMissionDispatcher } from '../../../../gateway/src/seer-mission-dispatch.mjs';
import { DurableMissionBus } from '../../../../runtime/src/server/connected/durableMissionBus.mjs';
import { NovaMissionControl } from '../../../../runtime/src/server/connected/novaMissionControl.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'jaco-dispatch-race-'));
let db,bus;
try {
  db=new DatabaseSync(path.join(dir,'graph.sqlite'));
  const graph=createMissionGraph({db,uid:randomUUID,now:Date.now});
  bus=new DurableMissionBus(path.join(dir,'runtime'));
  const control=new NovaMissionControl(bus,{allowedTasks:['health-check']});
  const g=graph.create({title:'Race probe',objective:'Inspect safely',policy:{allowedTasks:['health-check']},nodes:[{key:'a',objective:'Observe health'}]});
  const dispatcher=createMissionDispatcher({missionGraph:graph,
    createNova:async spec=>{const mission=control.create(spec);graph.quarantine(g.id,'a','UNCERTAIN_DURING_CREATE');return mission;},
    cancelNova:async()=>{throw Error('UNEXPECTED_CANCEL');}});
  const result=await dispatcher.dispatch(g.id,'a');
  const mission=control.get(result.nova.id);
  assert.equal(Boolean(graph.get(g.id).policy.outcome_unknown),true);
  assert.equal(mission.status,'ACTIVE');
  console.log(JSON.stringify({graphOutcome:'UNKNOWN',missionStatus:mission.status,linkedInactive:result.linkedInactive,externalActions:0}));
} finally {db?.close();bus?.close();fs.rmSync(dir,{recursive:true,force:true});}
