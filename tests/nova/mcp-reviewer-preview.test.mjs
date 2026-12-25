import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReviewerPreview, reviewerCandidate, reviewerPreviewCatalog, reviewerPreviewAllows, REVIEWER_PREVIEW_TOOLS } from '../../site/jacocode.com/mcp-reviewer-preview.mjs';

const NOW = 1798196400000;
const PC = 'abcdefghijklmnopqrst', OTHER = 'bbcdefghijklmnopqrst';
const token = { sub: 'synthetic-owner', exempt: true, expiresAt: NOW + 3600000, scopes: ['jaco.read','jaco.tools','jaco.write'] };
const data = { subject: token.sub, deviceId: PC, issuedAtMs: NOW - 1, expiresAtMs: NOW + 60000,
  tools: ['jaco_see','jaco_act','jaco_develop_status','jaco_develop_test'] };
const cfg = (v = {}) => parseReviewerPreview(JSON.stringify({...data, ...v}));
const hosts = [{ deviceId: PC, online: true }, { deviceId: OTHER, online: true }];
const workshop = { remoteEnabled: true, modelEnabled: false };
const list = (c=cfg(), t=token, h=hosts, w=workshop, now=NOW) => reviewerPreviewCatalog(c,t,h,w,now);
const allows = (name, computer=PC, c=cfg(), t=token, h=hosts, w=workshop, now=NOW) =>
  reviewerPreviewAllows(c,t,h,w,name,computer,now);

test('missing, malformed, unknown fields, wildcards, excessive or invalid expiry fail closed', () => {
  for (const raw of [undefined, '', '{', '{}', '[]', 'null', 1, JSON.stringify({...data, enabled:true}),
    JSON.stringify({...data,subject:'*'}), JSON.stringify({...data,deviceId:'*'}), JSON.stringify({...data,tools:[]}),
    JSON.stringify({...data,tools:['jaco_see','jaco_see']}), JSON.stringify({...data,tools:['*']}),
    JSON.stringify({...data,issuedAtMs:NOW,expiresAtMs:NOW+3600001}),
    JSON.stringify({...data,issuedAtMs:NOW,expiresAtMs:NOW}),
    JSON.stringify({...data,issuedAtMs:'0'}), JSON.stringify({...data,expiresAtMs:null})]) {
    assert.equal(parseReviewerPreview(raw),null);
  }
  assert.deepEqual(reviewerPreviewCatalog(null,token,hosts,workshop,NOW),[]);
  assert.equal(reviewerPreviewAllows(null,token,hosts,workshop,'jaco_see',PC,NOW),false);
  assert.ok(cfg({issuedAtMs:NOW,expiresAtMs:NOW+3600000}));
});

test('one verified owner, one explicitly paired online device, explicit allowlist', () => {
  assert.deepEqual(list(),data.tools);
  assert.equal(allows('jaco_see'),true);
  assert.equal(allows('jaco_act'),true);
  assert.equal(allows('jaco_identity'),false);
  assert.equal(allows('jaco_see',OTHER),false);
  assert.equal(reviewerPreviewAllows(cfg(),token,hosts,workshop,'jaco_see',undefined,NOW),false);
  for (const t of [{...token,sub:'other'}, {...token,exempt:false}, {...token,exempt:'true'}, {...token,expiresAt:NOW}, {...token,expiresAt:undefined}, null]) {
    assert.equal(reviewerCandidate(cfg(),t,NOW),false);
    assert.deepEqual(reviewerPreviewCatalog(cfg(),t,hosts,workshop,NOW),[]);
  }
  for(const h of [[],[{deviceId:OTHER,online:true}],[{deviceId:PC,online:false}],null])
    assert.deepEqual(reviewerPreviewCatalog(cfg(),token,h,workshop,NOW),[]);
});

test('future and expired configurations never advertise or authorize hidden tools', () => {
  assert.deepEqual(list(cfg(),token,hosts,workshop,data.expiresAtMs),[]);
  assert.equal(allows('jaco_see',PC,cfg(),token,hosts,workshop,data.expiresAtMs),false);
  assert.deepEqual(list(cfg(),token,hosts,workshop,data.issuedAtMs-1),[]);
  assert.deepEqual(list(cfg(),token,hosts,workshop,data.expiresAtMs-1),data.tools);
});

test('OAuth scopes still restrict the catalog and ungranted screen actions', () => {
  const read={...token,scopes:['jaco.read']};
  assert.deepEqual(list(cfg(),read),['jaco_develop_status']);
  assert.equal(allows('jaco_act',PC,cfg(),read),false);
  assert.deepEqual(list(cfg(),{...token,scopes:['jaco.tools']}),['jaco_see']);
  assert.deepEqual(list(cfg(),{...token,scopes:null}),[]);
});

test('review-only mode is explicit; unknown or paid-capable runtime cannot advertise develop_test', () => {
  for(const w of [null,{}, {remoteEnabled:true}, {remoteEnabled:false,modelEnabled:false}, {remoteEnabled:true,modelEnabled:true}]) {
    assert.deepEqual(reviewerPreviewCatalog(cfg(),token,hosts,w,NOW),data.tools.filter(n=>n!=='jaco_develop_test'));
    assert.equal(reviewerPreviewAllows(cfg(),token,hosts,w,'jaco_develop_test',PC,NOW),false);
  }
  assert.equal(allows('jaco_develop_test'),true);
});

test('external changes, broad shell, process stops, goals and installs are not eligible', () => {
  for(const name of ['jaco_submit_goal','jaco_kill_process','jaco_update_install','jaco_exec','jaco_write_file']) {
    assert.equal(cfg({tools:['jaco_see',name]}),null,name);
    assert.equal(REVIEWER_PREVIEW_TOOLS.includes(name),false,name);
    assert.equal(allows(name),false,name);
  }
});

test('parsed policy is frozen and a subset cannot be widened', () => {
  const c=cfg({tools:['jaco_see']});
  assert.ok(Object.isFrozen(c)); assert.ok(Object.isFrozen(c.tools));
  assert.throws(()=>c.tools.push('jaco_act'),TypeError);
  assert.deepEqual(list(c),['jaco_see']);
  assert.equal(allows('jaco_act',PC,c),false);
});

test('private connection tools demand a strictly scoped connection and tool names, plus new local fence',async()=>{
  const {reviewerConnectionAllows}=await import('../../site/jacocode.com/mcp-reviewer-preview.mjs');
  const names=['jaco_use_connection','jaco_change_connection'],scope={connection:'fixture-docs',readTools:['search'],changeTools:['append']};
  assert.equal(cfg({tools:names}),null);
  for (const connectionReview of [{...scope,connection:'*'},{...scope,readTools:['*']},{...scope,changeTools:['search']},{...scope,changeTools:[]},{...scope,readTools:['search','search']},{...scope,extra:true}])assert.equal(cfg({tools:names,connectionReview}),null);
  const c=cfg({tools:names,connectionReview:scope});assert.ok(c);
  assert.deepEqual(reviewerPreviewCatalog(c,token,hosts,workshop,NOW,false),[]);
  assert.deepEqual(reviewerPreviewCatalog(c,token,hosts,workshop,NOW,true),names);
  assert.deepEqual(reviewerPreviewCatalog(c,{...token,scopes:['jaco.tools']},hosts,workshop,NOW,true),['jaco_use_connection']);
  assert.equal(reviewerConnectionAllows(c,names[0],{connection:scope.connection,tool:'search'}),true);
  assert.equal(reviewerConnectionAllows(c,names[1],{connection:scope.connection,tool:'append'}),true);
  for(const args of [{connection:'other',tool:'search'},{connection:scope.connection,tool:'append'},{connection:scope.connection,tool:'fixture-docs.search'}])assert.equal(reviewerConnectionAllows(c,names[0],args),false);
  assert.ok(Object.isFrozen(c.connectionReview.changeTools));
});
