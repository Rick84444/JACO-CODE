// DEPRECATED (2026-12-10): legacy Render adaptation of JACO Link. Production Link is the Cloudflare
// Worker on jacocode.com (docs/architecture/LINK_CONTROL_PLANE.md); hosts no longer trust Render origins.
import {JacoLinkPairing,JacoLinkRoom} from '../../site/jacocode.com/link.mjs';
import {createLinkStorage,createRpcAdmission} from './render-store.mjs';
// Adapt the existing room/pairing implementation. One active Render process
// holds the database lease; the caller must terminate on lease loss.
export function createRenderLink(pool,key){
  const storage=createLinkStorage(pool,key),rooms=new Map(),queues=new Map();
  function serial(id,fn){
    const previous=queues.get(id)||Promise.resolve();
    const run=previous.catch(()=>{}).then(fn);
    queues.set(id,run);
    run.finally(()=>{if(queues.get(id)===run)queues.delete(id);}).catch(()=>{});
    return run;
  }
  function room(id){
    if(rooms.has(id))return rooms.get(id);
    if(rooms.size>=10000)throw Error('LINK_ROOM_LIMIT');
    const sockets=new Set(),rpc=createRpcAdmission(pool,id);
    let ctx;
    const value={sockets,touched:Date.now(),get handler(){return handler;},accept(ws,attachment){
      let current=attachment;
      ws.deserializeAttachment=()=>current;
      ws.serializeAttachment=next=>{current=next;};
      // The HTTP upgrade was authorized earlier. A device may have been
      // revoked before this socket was actually accepted. Serialize one final
      // durable revocation check with all account operations before admitting
      // a host or processing its messages. Database errors fail closed.
      if(attachment.role==='host'){
        serial(id,async()=>{
          if(await storage(id).get('revoked:'+attachment.deviceId)){
            ws.close(4003,'Device revoked');
            return;
          }
          if(ws.readyState!==1)return;
          if(!Number.isFinite(attachment.expiresAt)||attachment.expiresAt<=Date.now()){
            ws.close(4003,'Credential expired');return;
          }
          for(const prior of sockets){
            const a=prior.deserializeAttachment?.();
            if(a?.role==='host'&&a.deviceId===attachment.deviceId)prior.close(4001,'Host replaced');
          }
          sockets.add(ws);
        }).catch(()=>ws.close(1011,'Host admission failed'));
      }else sockets.add(ws);
      ws.on('message',(data,binary)=>{if(binary){ws.close(1003,'Text required');return;}
        serial(id,()=>{
          // ws.close() starts an asynchronous handshake; the close event may
          // not have removed the socket yet. Never dispatch queued messages
          // after revocation, replacement or the start of closing.
          if(ws.readyState!==1)return;
          if(!sockets.has(ws)){ws.close(4003,'Host not admitted');return;}
          return handler.webSocketMessage(ws,data.toString('utf8'));
        }).catch(()=>ws.close(1011,'Link error'));
      });
      ws.on('close',()=>{sockets.delete(ws);serial(id,()=>handler.webSocketClose(ws)).catch(()=>{});});
      ws.on('error',()=>{sockets.delete(ws);serial(id,()=>handler.webSocketError(ws)).catch(()=>{});});
    }};
    ctx={storage:storage(id),getWebSockets:()=>[...sockets].filter(s=>s.readyState===1),
      upgrade:attachment=>({jacoUpgrade:true,room:value,attachment}),
      reserveRpc:(device,request)=>rpc.reserve(device,request),
      recordRpcResponse:(device,request,status)=>rpc.response(device,request,status)};
    const handler=new JacoLinkRoom(ctx);rooms.set(id,value);return value;
  }
  function binding(isRoom){return {idFromName:name=>name,get:id=>({fetch(input,init){
    const req=input instanceof Request?input:new Request(input,init);
    return serial(id,async()=>{
      if(isRoom){const r=room(id);r.touched=Date.now();return r.handler.fetch(req);}
      // All access to one pairing/quota namespace is serialized; each write is durable.
      return new JacoLinkPairing({storage:storage(id)}).fetch(req);
    });
  }})};}
  // Internal-only adapter: OAuth gateway supplies a verified tenant and expiry.
  // Reuse the room's existing pending ownership, revocation and durable
  // POST admission. Never turn a network timeout into an automatic retry.
  async function mcpHosts(tenant){
    const id='account:'+tenant;
    return serial(id,async()=>{
      const r=room(id);r.touched=Date.now();
      const result=await r.handler.fetch(new Request('https://internal/hosts'));
      if(!result.ok)throw Error('MCP_HOST_STATUS_UNAVAILABLE');
      const active=new Set([...r.sockets].filter(s=>s.readyState===1&&s.deserializeAttachment()?.role==='host'&&s.deserializeAttachment()?.expiresAt>Date.now()).map(s=>s.deserializeAttachment().deviceId));
      const data=await result.json();
      return data.hosts.map(h=>({deviceId:h.deviceId,online:h.online===true&&active.has(h.deviceId)}));
    });
  }
  function mcpRpc(tenant,rpc,expiresAt){
    const id='account:'+tenant;
    if(!Number.isSafeInteger(expiresAt)||expiresAt<=Date.now())return Promise.reject(Error('MCP_AUTH_EXPIRED'));
    // Defense in depth: no caller-selected path or generic phone authority.
    if(!rpc?.target||!((rpc.method==='GET'&&rpc.path==='/api/runtime/identity')||
      (rpc.method==='POST'&&rpc.path==='/api/aura/workbench/start-goal')))return Promise.reject(Error('MCP_RPC_NOT_PERMITTED'));
    return new Promise((resolve,reject)=>{
      let r,done=false,attachment={role:'phone',sessionId:crypto.randomUUID(),expiresAt,pending:[]};
      const finish=(error,result)=>{
        if(done)return;done=true;clearTimeout(timer);r?.sockets.delete(socket);
        if(error)reject(error);else resolve(result);
      };
      const socket={
        get readyState(){return done||Date.now()>=expiresAt?3:1;},
        deserializeAttachment:()=>attachment,
        serializeAttachment:next=>{attachment=next;},
        send(raw){try{const result=JSON.parse(raw);if(result.type==='rpc_result'&&result.id===rpc.id)finish(null,result);else if(result.type==='error')finish(Error('MCP_LINK_ERROR'));}catch{finish(Error('MCP_LINK_ERROR'));}},
        close(){finish(Error('MCP_LINK_DISCONNECTED'));}
      };
      const timer=setTimeout(()=>finish(Error('MCP_LINK_OUTCOME_UNKNOWN')),Math.min(8000,expiresAt-Date.now()));
      serial(id,async()=>{
        if(socket.readyState!==1){finish(Error('MCP_AUTH_EXPIRED'));return;}
        r=room(id);r.touched=Date.now();
        if(r.handler.sockets('phone').length>=8){finish(Error('MCP_LINK_BUSY'));return;}
        // Reserve an account-wide MCP ID as well as the existing device-level
        // admission. "mcp" is not a valid device ID; a re-pair cannot replay
        // an uncertain goal on another PC.
        if(rpc.method==='POST'){
          const admitted=await createRpcAdmission(pool,id).reserve('mcp',rpc.id);
          if(!admitted){finish(null,{status:409,body:{error:'DUPLICATE_REQUEST_ID'}});return;}
          if(socket.readyState!==1){finish(Error('MCP_LINK_OUTCOME_UNKNOWN'));return;}
        }
        r.sockets.add(socket);
        await r.handler.webSocketMessage(socket,JSON.stringify(rpc));
      }).catch(()=>finish(Error('MCP_LINK_UNAVAILABLE')));
    });
  }
  const cleanup=setInterval(()=>{
    for(const [id,r] of rooms)if(!r.sockets.size&&!queues.has(id)&&Date.now()-r.touched>600000)rooms.delete(id);
    pool.query('DELETE FROM jaco_link_kv WHERE expires_at<now()').catch(()=>{});
  },60000);cleanup.unref();
  return {LINK_PAIRINGS:binding(false),LINK_ROOMS:binding(true),mcpHosts,mcpRpc,close(){clearInterval(cleanup);for(const r of rooms.values())for(const ws of r.sockets)ws.close(1001,'Service restarting');}};
}
