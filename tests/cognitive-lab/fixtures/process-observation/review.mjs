export const entry='processObservation';
const before={pid:101,name:'fixture.exe',birthId:'638000000000000000'};
const empty={complete:true,processes:[]};
const full=(row)=>({complete:true,processes:[row]});
export const cases=[
 {name:'complete absence after accepted signal',run:m=>m.processObservation(before,empty,true)==='terminated'},
 {name:'complete absence but signal failed',run:m=>m.processObservation(before,empty,false)==='unknown'},
 {name:'truncated list missing target',run:m=>m.processObservation(before,{...empty,complete:false},true)==='unknown'},
 {name:'transport missing',run:m=>m.processObservation(before,null,true)==='unknown'},
 {name:'malformed list',run:m=>m.processObservation(before,{complete:true,processes:null},true)==='unknown'},
 {name:'same birth and normalized name',run:m=>m.processObservation(before,full({...before,name:'FiXtUrE'}),true)==='still-running'},
 {name:'same PID different birth',run:m=>m.processObservation(before,full({...before,birthId:'638000000000000001'}),true)==='terminated'},
 {name:'replacement with failed signal',run:m=>m.processObservation(before,full({...before,birthId:'638000000000000001'}),false)==='unknown'},
 {name:'identity missing after previously available',run:m=>m.processObservation(before,full({pid:101,name:'fixture'}),true)==='unknown'},
 {name:'duplicate PID is untrustworthy',run:m=>m.processObservation(before,{complete:true,processes:[before,before]},true)==='unknown'},
 {name:'empty target name is untrustworthy',run:m=>m.processObservation(before,full({...before,name:''}),true)==='unknown'},
 {name:'invalid old PID is untrustworthy',run:m=>m.processObservation({...before,pid:0},empty,true)==='unknown'},
];
