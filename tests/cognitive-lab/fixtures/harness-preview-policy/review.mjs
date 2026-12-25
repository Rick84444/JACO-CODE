export const entry = 'parseReviewerPreview';
const NOW=1798217400000, PC='abcdefghijklmnopqrst', OTHER='bcdefghijklmnopqrstu';
const base={subject:'fixture-owner',deviceId:PC,issuedAtMs:NOW-10,expiresAtMs:NOW+60000};
const token={sub:base.subject,grant:'fixture-grant',exempt:true,expiresAt:NOW+3600000,scopes:['jaco.read','jaco.tools','jaco.write','jaco.memory','jaco.goal']};
const hosts=[{deviceId:PC,online:true}];
const mode={remoteEnabled:true,modelEnabled:false,assignmentLeaseFenced:true};
const eligible={
jaco_identity:'jaco.read',jaco_context:'jaco.read',jaco_search_files:'jaco.tools',jaco_action_status:'jaco.tools',jaco_see:'jaco.tools',jaco_act:'jaco.write',jaco_develop_status:'jaco.read',jaco_develop_test:'jaco.write',
jaco_processes:'jaco.tools',jaco_activate:'jaco.write',jaco_command:'jaco.write',jaco_suggest_health_action:'jaco.memory',jaco_connections:'jaco.tools',jaco_edit_file:'jaco.write',jaco_update_status:'jaco.read',jaco_develop_start:'jaco.goal',jaco_develop_next:'jaco.write',jaco_develop_submit:'jaco.write'};
const held=['jaco_kill_process','jaco_update_install'];
const connectionScope={connection:'fixture-docs',readTools:['search'],changeTools:['append']};
const connectionNames=['jaco_use_connection','jaco_change_connection'];
const config=(m,tools,more={})=>m.parseReviewerPreview(JSON.stringify({...base,tools,...more}));
const permit=(m,c,n,t=token,h=hosts,w=mode,p=PC,at=NOW)=>m.reviewerPreviewAllows(c,t,h,w,n,p,at);
export const cases=[
...Object.entries(eligible).map(([name,scope])=>({name:'eligible exact scope: '+name,run:m=>{const c=config(m,[name]);return !!c && permit(m,c,name)&&!permit(m,c,name,{...token,scopes:token.scopes.filter(s=>s!==scope)}) && !permit(m,c,name,token,hosts,mode,OTHER);}})),
...connectionNames.map(name=>({name:'connection blocked without exact trusted scope: '+name,run:m=>config(m,[name])===null})),
{name:'scoped connections demand fresh local fence and correct OAuth',run:m=>{
 const c=config(m,connectionNames,{connectionReview:connectionScope});
 return !!c && m.reviewerPreviewCatalog(c,token,hosts,mode,NOW,false).length===0 &&
 m.reviewerPreviewCatalog(c,token,hosts,mode,NOW,true).length===2 &&
 m.reviewerPreviewCatalog(c,{...token,scopes:['jaco.tools']},hosts,mode,NOW,true).join(',')==='jaco_use_connection';
}},
{name:'scope rejects empty, overlapping, wildcard or extra tool grants',run:m=>[
 {...connectionScope,connection:'*'}, {...connectionScope,readTools:['*']},
 {...connectionScope,changeTools:['search']},{...connectionScope,changeTools:[]},
 {...connectionScope,readTools:['search','search']},{...connectionScope,extra:true}
].every(connectionReview=>config(m,connectionNames,{connectionReview})===null)},
{name:'connection and exact tool bind the request; alias and off-scope denied',run:m=>{
 const c=config(m,connectionNames,{connectionReview:connectionScope});
 return !!c&&m.reviewerConnectionAllows(c,connectionNames[0],{connection:'fixture-docs',tool:'search'}) &&
 m.reviewerConnectionAllows(c,connectionNames[1],{connection:'fixture-docs',tool:'append'}) &&
 !m.reviewerConnectionAllows(c,connectionNames[0],{connection:'other',tool:'search'}) &&
 !m.reviewerConnectionAllows(c,connectionNames[0],{connection:'fixture-docs',tool:'append'}) &&
 !m.reviewerConnectionAllows(c,connectionNames[0],{connection:'fixture-docs',tool:'fixture-docs.search'});
}},
{name:'goal intake only needs local review-only fence and grant',run:m=>{
 const c=config(m,['jaco_submit_goal']),w={...mode,goalIntakeFenced:true};
 return !!c&&permit(m,c,'jaco_submit_goal',token,hosts,w)&&!permit(m,c,'jaco_submit_goal',token,hosts,mode)&&
 !permit(m,c,'jaco_submit_goal',token,hosts,{...w,modelEnabled:true})&&!permit(m,c,'jaco_submit_goal',token,hosts,{...w,remoteEnabled:false})&&
 !permit(m,c,'jaco_submit_goal',{...token,grant:undefined},hosts,w)&&!permit(m,c,'jaco_submit_goal',{...token,scopes:['jaco.read']},hosts,w);
}},
{name:'review goal unavailable after expiry, wrong paired device or non-owner',run:m=>{
 const c=config(m,['jaco_submit_goal']),w={...mode,goalIntakeFenced:true};
 return !!c&&!permit(m,c,'jaco_submit_goal',token,hosts,w,OTHER)&&!permit(m,c,'jaco_submit_goal',token,hosts,w,PC,base.expiresAtMs)&&!permit(m,c,'jaco_submit_goal',{...token,exempt:false},hosts,w);
}},
...held.map(name=>({name:'held pending stronger test/approval: '+name,run:m=>config(m,[name])===null && !m.REVIEWER_PREVIEW_TOOLS.includes(name)})),
{name:'no config means no admission',run:m=>m.parseReviewerPreview('')===null && m.reviewerPreviewCatalog(null,token,hosts,mode,NOW).length===0},
{name:'owner and quota class are exact',run:m=>{const c=config(m,['jaco_identity']);return !!c && !permit(m,c,'jaco_identity',{...token,sub:'stranger'})&&!permit(m,c,'jaco_identity',{...token,exempt:false});}},
{name:'expiry on both token and configuration',run:m=>{const c=config(m,['jaco_identity']);return !!c&&!permit(m,c,'jaco_identity',token,hosts,mode,PC,base.expiresAtMs)&&!permit(m,c,'jaco_identity',{...token,expiresAt:NOW});}},
{name:'offline and wrong paired host rejected',run:m=>{const c=config(m,['jaco_identity']);return !!c&&!permit(m,c,'jaco_identity',token,[{deviceId:PC,online:false}])&&!permit(m,c,'jaco_identity',token,[{deviceId:OTHER,online:true}]);}},
{name:'no review when model mode unknown or paid',run:m=>{const c=config(m,['jaco_develop_test']);return !!c&&permit(m,c,'jaco_develop_test')&&!permit(m,c,'jaco_develop_test',token,hosts,{remoteEnabled:true})&&!permit(m,c,'jaco_develop_test',token,hosts,{remoteEnabled:true,modelEnabled:true});}},
...['jaco_develop_start','jaco_develop_next','jaco_develop_submit'].map(name=>({name:'assignment requires a verified connection and new review-only runtime: '+name,run:m=>{const c=config(m,[name]);return !!c&&permit(m,c,name)&&!permit(m,c,name,{...token,grant:undefined})&&!permit(m,c,name,token,hosts,{remoteEnabled:true,modelEnabled:false})&&!permit(m,c,name,token,hosts,{...mode,modelEnabled:true});}})),
{name:'mixed approved and held configuration fails closed',run:m=>config(m,['jaco_see','jaco_kill_process'])===null},
{name:'all requested safe names, distinct exact scopes',run:m=>{const names=Object.keys(eligible),c=config(m,names);return !!c&&m.reviewerPreviewCatalog(c,token,hosts,mode,NOW).length===names.length && Object.isFrozen(c.tools);}},
{name:'wildcard, duplicate and excessive duration fail',run:m=>config(m,['*'])===null&&config(m,['jaco_see','jaco_see'])===null&&config(m,['jaco_see'],{expiresAtMs:base.issuedAtMs+3600001})===null}
];