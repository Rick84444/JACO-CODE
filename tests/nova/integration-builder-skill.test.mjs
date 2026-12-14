import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {loadSkill,parseSkill,skillTasks,relevantAuthorizedSkills} from '../../agents/lib/skills.mjs';
const root=fileURLToPath(new URL('../../skills/',import.meta.url));
const skill=loadSkill([root],'integration-builder');
test('integration builder is discoverable in a fully authorized coding mission',()=>{
 const catalog=[skill];
 for(const goal of ['Build an external plugin integration','Bygg en pluggin och integrering'])assert.equal(relevantAuthorizedSkills(catalog,skill.tasks,goal)[0]?.id,'integration-builder');
 assert.equal(relevantAuthorizedSkills(catalog,skill.tasks.filter(t=>t!=='repo-test'),'Build a plugin').length,0);
});
test('integration builder cannot acquire coding authority through a standalone skill run',()=>{
 const raw=readFileSync(skill.source,'utf8');
 const {meta}=parseSkill(raw);
 assert.throws(()=>skillTasks(meta),/SKILL_CODE_TASKS_NEED_CONTRACT/);
 assert.deepEqual(skillTasks(meta,{allowCode:true}),skill.tasks);
 for(const forbidden of ['shell','mcp-write','browser-click','browser-type','secret-store','git-push'])assert.ok(!skill.tasks.includes(forbidden));
 assert.equal(skill.truncated,false);
});
