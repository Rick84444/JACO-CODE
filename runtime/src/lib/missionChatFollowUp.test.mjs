import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMissionFollowUp,
  isActiveMissionStatus,
  isMissionNoticeStatus,
  isTerminalMissionStatus
} from './missionChatFollowUp.mjs';

test('mission status helpers separate active, attention and terminal states', () => {
  assert.equal(isActiveMissionStatus('ACTIVE'), true);
  assert.equal(isActiveMissionStatus('DONE'), false);
  assert.equal(isMissionNoticeStatus('BLOCKED'), true);
  assert.equal(isMissionNoticeStatus('AWAITING_VERIFICATION'), true);
  assert.equal(isMissionNoticeStatus('ACTIVE'), false);
  assert.equal(isTerminalMissionStatus('DONE'), true);
  assert.equal(isTerminalMissionStatus('BLOCKED'), false);
});

test('completed missions return verified receipts and test evidence', () => {
  const result = buildMissionFollowUp({
    id:'mission-1',
    goal:'Repair browser navigation',
    status:'DONE',
    receipts:[
      {ok:true,verified:true},
      {ok:false,outcomeUnknown:false,error:'One retry failed'}
    ]
  }, {
    tests:[{ok:true},{passed:true}]
  }, 'sv');
  assert.equal(result.status, 'DONE');
  assert.match(result.content, /Uppdraget är klart: Repair browser navigation/);
  assert.match(result.content, /Verifierade verktygskvitton: 1\/2/);
  assert.match(result.content, /Tester: 2\/2 godkända/);
  assert.match(result.content, /Misslyckade åtgärder: 1/);
});

test('blocked and awaiting-verification missions produce explicit follow-ups', () => {
  const blocked = buildMissionFollowUp({goal:'Open browser',status:'BLOCKED',blocker:'Browser grant expired'});
  assert.match(blocked.content, /behöver uppmärksamhet/);
  assert.match(blocked.content, /Browser grant expired/);
  const pending = buildMissionFollowUp({goal:'Deploy runtime',status:'AWAITING_VERIFICATION'});
  assert.match(pending.content, /väntar på verifiering/);
});

test('English follow-ups use English labels', () => {
  const result = buildMissionFollowUp({goal:'Build gateway',status:'DONE',receipts:[{ok:true,verified:true}]},null,'en');
  assert.match(result.content, /Mission completed/);
  assert.match(result.content, /Verified tool receipts: 1\/1/);
});

test('non-notice statuses do not generate a chat follow-up', () => {
  assert.equal(buildMissionFollowUp({goal:'Build gateway',status:'ACTIVE'}), null);
});
