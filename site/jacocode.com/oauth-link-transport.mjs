// Read-only OAuth adapter over the existing authenticated Link room phone RPC.
// No new host connection, generic RPC surface or mission owner.
import {validateRemoteCall,validateHostResponse,MAX_MESSAGE_BYTES} from './link-protocol.mjs';
const SUB=/^[A-Za-z0-9_-]{1,160}$/;
const DEVICE=/^[A-Za-z0-9_-]{18,28}$/;
export function accountRoom(namespace,tenant){
 if(!SUB.test(String(tenant||''))||typeof namespace?.idFromName!=='function'||typeof namespace?.get!=='function')throw Error('MCP_LINK_REQUIRED');
 return namespace.get(namespace.idFromName('account:'+tenant));
}
export async function boundedJson(response,limit=32768){
 if(!response.body||Number(response.headers.get('content-length')||0)>limit)throw Error('MCP_RESPONSE_LIMIT');
 const reader=response.body.getReader(),decoder=new TextDecoder();let size=0,text='';
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw Error('MCP_RESPONSE_LIMIT');text+=decoder.decode(value,{stream:true});}text+=decoder.decode();return JSON.parse(text);}
 finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createCloudflareOAuthLink({namespace,tenant,now=()=>Date.now(),timeoutMs=8000}){
 if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>10000)throw Error('MCP_TIMEOUT_INVALID');
 const room=()=>accountRoom(namespace,tenant);
 const scope=sub=>{if(sub!==tenant)throw Error('MCP_TENANT_DENIED');};
 return {
  async mcpHosts(sub){
   scope(sub);
   const r=await room().fetch('https://internal/hosts',{method:'GET',signal:AbortSignal.timeout(timeoutMs)});
   if(!r.ok)throw Error('MCP_HOST_STATUS_UNAVAILABLE');
   const j=await boundedJson(r);
   if(!Array.isArray(j?.hosts)||j.hosts.length>64||j.hosts.some(h=>!DEVICE.test(String(h?.deviceId||''))||typeof h.online!=='boolean'))throw Error('MCP_HOST_STATUS_INVALID');
   return j.hosts.map(h=>({deviceId:h.deviceId,online:h.online}));
  },
  async mcpRpc(sub,rpc,expiresAt){
   scope(sub);
   const v=validateRemoteCall(rpc);
   if(!v.ok||rpc.method!=='GET'||rpc.path!=='/api/runtime/identity'||!DEVICE.test(String(rpc.target||''))||Object.keys(rpc).some(k=>!['type','id','method','path','target'].includes(k)))throw Error('MCP_READ_ONLY');
   if(!Number.isSafeInteger(expiresAt)||expiresAt<=now())throw Error('MCP_TOKEN_EXPIRED');
   const deadline=Math.min(expiresAt,now()+timeoutMs);
   const r=await room().fetch(new Request('https://internal/ws',{headers:{upgrade:'websocket','x-jaco-link-role':'phone','x-jaco-link-session-exp':String(expiresAt)},signal:AbortSignal.timeout(Math.max(1,deadline-now()))}));
   const ws=r.webSocket;
   if(r.status!==101||!ws)throw Error('MCP_LINK_SOCKET_UNAVAILABLE');
   return new Promise((resolve,reject)=>{
    let settled=false,timer;
    const finish=(error,value)=>{
     if(settled)return;settled=true;clearTimeout(timer);
     try{ws.close(1000,'MCP read complete');}catch{}
     if(error)reject(Error(error));else resolve(value);
    };
    try{
     ws.accept();
     ws.addEventListener('message',event=>{
      if(typeof event.data!=='string'||event.data.length>MAX_MESSAGE_BYTES){finish('MCP_HOST_RESPONSE_INVALID');return;}
      let result;try{result=JSON.parse(event.data);}catch{finish('MCP_HOST_RESPONSE_INVALID');return;}
      if(result?.id!==rpc.id)return;
      if(now()>=expiresAt){finish('MCP_TOKEN_EXPIRED');return;}
      if(!validateHostResponse(result)){finish('MCP_HOST_RESPONSE_INVALID');return;}
      finish(null,{status:result.status,body:result.body});
     });
     ws.addEventListener('close',()=>finish('MCP_LINK_DISCONNECTED'));
     ws.addEventListener('error',()=>finish('MCP_LINK_DISCONNECTED'));
     if(deadline<=now()){finish('MCP_READ_TIMEOUT');return;}
     timer=setTimeout(()=>finish('MCP_READ_TIMEOUT'),Math.max(1,deadline-now()));
     ws.send(JSON.stringify({type:'rpc',id:rpc.id,method:'GET',path:'/api/runtime/identity',target:rpc.target}));
    }catch{finish('MCP_LINK_DISCONNECTED');}
   });
  }
 };
}
