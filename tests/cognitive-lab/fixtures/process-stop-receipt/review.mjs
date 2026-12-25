export const entry='processStopReceiptMatches';
const request={pid:101,expectedName:'fixture.exe',expectedBirth:'638000000000000000'};
const receipt={status:'DONE',verified:true,result:'terminated',pid:101,name:'Fixture',birthId:request.expectedBirth};
const valid=(m,q=request,r=receipt)=>m.processStopReceiptMatches(q,r)===true;
const reject=(m,q=request,r=receipt)=>m.processStopReceiptMatches(q,r)===false;
export const cases=[
 {name:'exact identity and result',run:m=>valid(m)},
 {name:'name normalized',run:m=>valid(m,{...request,expectedName:' FIXTURE '})},
 {name:'missing birth proof',run:m=>reject(m,request,{...receipt,birthId:undefined})},
 {name:'birth reuse',run:m=>reject(m,request,{...receipt,birthId:'638000000000000001'})},
 {name:'PID differs',run:m=>reject(m,request,{...receipt,pid:102})},
 {name:'name differs',run:m=>reject(m,request,{...receipt,name:'other'})},
 {name:'malformed name',run:m=>reject(m,request,{...receipt,name:123})},
 {name:'bare PID not admitted',run:m=>reject(m,{pid:101},receipt)},
 {name:'protected pid cannot be accepted',run:m=>reject(m,{...request,pid:4},{...receipt,pid:4})},
 {name:'verified false',run:m=>reject(m,request,{...receipt,verified:false})},
 {name:'no terminal result',run:m=>reject(m,request,{...receipt,result:'unknown'})},
 {name:'still running',run:m=>reject(m,request,{...receipt,status:'RUNNING'})},
 {name:'invalid birth',run:m=>reject(m,{...request,expectedBirth:'x'},{...receipt,birthId:'x'})},
 {name:'missing receipt',run:m=>reject(m,request,null)},
];
