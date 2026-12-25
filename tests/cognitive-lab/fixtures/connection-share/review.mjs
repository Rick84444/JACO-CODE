export const entry='normalizeConnectionShare';
const rev='11111111-1111-4111-8111-111111111111',next='22222222-2222-4222-8222-222222222222';
const f='safe-fingerprint';
const grant={access:'full',fingerprint:f,revision:rev};
const n=(m,share=grant,agent='write',fp=f)=>m.normalizeConnectionShare(share,fp,agent,next);
export const cases=[
 {name:'explicit full preserved',run:m=>n(m).access==='full'&&n(m).revision===rev},
 {name:'explicit read preserved',run:m=>n(m,{...grant,access:'read'}).access==='read'},
 {name:'downgrade changes revision',run:m=>n(m,grant,'read').access==='read'&&n(m,grant,'read').revision===next},
 {name:'malformed access fails closed',run:m=>[null,true,'',undefined,'write'].every(access=>n(m,{...grant,access}).access==='off')},
 {name:'off stays off',run:m=>n(m,{...grant,access:'off'}).access==='off'},
 {name:'unknown agent access fails closed',run:m=>['off','bad',null,undefined].every(agent=>m.normalizeConnectionShare(grant,f,agent,next).access==='off')},
 {name:'foreign fingerprint rejected',run:m=>n(m,grant,'write','other').access==='off'},
 {name:'missing share rejected',run:m=>n(m,null).access==='off'},
 {name:'legacy valid read gets revision',run:m=>n(m,{access:'read',fingerprint:f}).revision===next},
 {name:'malformed revision rotated',run:m=>n(m,{...grant,revision:'bad'}).revision===next},
 {name:'exact active match',run:m=>m.connectionShareMatches(grant,{...grant})===true},
 {name:'new grant same target not old grant',run:m=>m.connectionShareMatches(grant,{...grant,revision:next})===false},
 {name:'changed access not old grant',run:m=>m.connectionShareMatches(grant,{...grant,access:'read'})===false},
 {name:'off and missing grant not usable',run:m=>!m.connectionShareMatches({...grant,access:'off'},{...grant,access:'off'})&&!m.connectionShareMatches(grant,null)},
];
