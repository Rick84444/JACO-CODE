import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {createRenderLink} from './render-link.mjs';

const DEVICE='device_123456789012345';
const ACCOUNT='account:upgrade-race';

class TestSocket extends EventEmitter {
  readyState=1;
  closeCode=null;
  closeReason=null;
  close(code,reason){
    if(this.readyState!==1)return;
    this.readyState=3;
    this.closeCode=code;
    this.closeReason=reason;
    this.emit('close');
  }
  send(){}
}

function fakePool(){
  const data=new Map();
  let failRead=false;
  const admissions=new Set();
  return {
    setFailRead(value){failRead=value;},
    async connect(){
      // Single-process fake: transaction control statements are no-ops; data statements share the pool's map.
      const pool=this;
      return {
        async query(sql,args){
          if(/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)||sql.startsWith('SELECT pg_advisory_xact_lock'))return {rows:[],rowCount:0};
          return pool.query(sql,args);
        },
        release(){}
      };
    },
    async query(sql,args=[]){
      if(sql.startsWith('SELECT ciphertext FROM jaco_link_kv')){
        if(failRead)throw Error('DATABASE_DOWN');
        const ciphertext=data.get(JSON.stringify([args[0],args[1]]));
        return {rows:ciphertext===undefined?[]:[{ciphertext}]};
      }
      if(sql.startsWith('SELECT key,ciphertext FROM jaco_link_kv')){
        const rows=[];
        for(const [encoded,ciphertext] of data){
          const [namespace,key]=JSON.parse(encoded);
          if(namespace===args[0]&&key.startsWith(args[1]))rows.push({key,ciphertext});
        }
        return {rows:rows.sort((a,b)=>a.key.localeCompare(b.key)).slice(0,1001)};
      }
      if(sql.startsWith('INSERT INTO jaco_link_kv')){
        data.set(JSON.stringify([args[0],args[1]]),args[2]);
        return {rowCount:1};
      }
      if(sql.startsWith('DELETE FROM jaco_link_kv WHERE namespace=$1 AND key=$2')){
        data.delete(JSON.stringify([args[0],args[1]]));
        return {rowCount:1};
      }
      if(sql.startsWith('INSERT INTO jaco_link_rpc_admission')){
        const key=JSON.stringify(args.slice(0,3));
        if(admissions.has(key))return {rowCount:0};
        admissions.add(key);return {rowCount:1};
      }
      if(sql.startsWith('UPDATE jaco_link_rpc_admission'))return {rowCount:1};
      throw Error('UNEXPECTED_SQL: '+sql);
    },
  };
}

async function upgrade(room,deviceId=DEVICE){
  const tokenExpiry=Math.floor(Date.now()/1000)+3600;
  const response=await room.fetch(new Request('https://internal/ws',{
    headers:{
      upgrade:'websocket',
      'x-jaco-link-role':'host',
      'x-jaco-link-device':deviceId,
      'x-jaco-link-token-exp':String(tokenExpiry),
    },
  }));
  assert.equal(response.jacoUpgrade,true);
  return response;
}
async function settle(predicate){
  for(let i=0;i<100;i++){
    if(predicate())return;
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.fail('asynchronous WebSocket admission did not settle');
}

test('revoke between authorization and WebSocket accept rejects the late host',async()=>{
  const pool=fakePool();
  const link=createRenderLink(pool,Buffer.alloc(32,11));
  try{
    const room=link.LINK_ROOMS.get(ACCOUNT);
    const allowedBeforeRevocation=await upgrade(room);
    const revoked=await room.fetch(new Request('https://internal/revoke',{
      method:'POST',
      body:JSON.stringify({deviceId:DEVICE}),
    }));
    assert.equal(revoked.status,200);
    const socket=new TestSocket();
    allowedBeforeRevocation.room.accept(socket,allowedBeforeRevocation.attachment);
    await settle(()=>socket.closeCode!==null);
    assert.equal(socket.closeCode,4003);
    assert.equal(allowedBeforeRevocation.room.sockets.has(socket),false);
  }finally{link.close();}
});

test('host is admitted only after the durable check succeeds',async()=>{
  const pool=fakePool();
  const link=createRenderLink(pool,Buffer.alloc(32,12));
  try{
    const accepted=await upgrade(link.LINK_ROOMS.get(ACCOUNT));
    const socket=new TestSocket();
    accepted.room.accept(socket,accepted.attachment);
    assert.equal(accepted.room.sockets.has(socket),false);
    await settle(()=>accepted.room.sockets.has(socket));
    assert.equal(socket.closeCode,null);
  }finally{link.close();}
});

test('database failure during final host admission fails closed',async()=>{
  const pool=fakePool();
  const link=createRenderLink(pool,Buffer.alloc(32,13));
  try{
    const accepted=await upgrade(link.LINK_ROOMS.get(ACCOUNT));
    pool.setFailRead(true);
    const socket=new TestSocket();
    accepted.room.accept(socket,accepted.attachment);
    await settle(()=>socket.closeCode!==null);
    assert.equal(socket.closeCode,1011);
    assert.equal(accepted.room.sockets.has(socket),false);
  }finally{link.close();}
});

test('revoked socket with delayed close event cannot dispatch a queued message',async()=>{
  const pool=fakePool();
  const link=createRenderLink(pool,Buffer.alloc(32,14));
  class ClosingSocket extends TestSocket {
    close(code,reason){
      if(this.readyState!==1)return;
      this.readyState=2;this.closeCode=code;this.closeReason=reason;
      // Real WebSockets do not emit close until the handshake completes.
    }
  }
  try{
    const room=link.LINK_ROOMS.get(ACCOUNT);
    const accepted=await upgrade(room),socket=new ClosingSocket();
    accepted.room.accept(socket,accepted.attachment);
    await settle(()=>accepted.room.sockets.has(socket));
    let dispatched=0;
    accepted.room.handler.webSocketMessage=async()=>{dispatched++;};
    const revoked=room.fetch(new Request('https://internal/revoke',{
      method:'POST',body:JSON.stringify({deviceId:DEVICE}),
    }));
    socket.emit('message',Buffer.from('{}'),false);
    assert.equal((await revoked).status,200);
    await room.fetch('https://internal/hosts'); // drain account queue
    assert.equal(socket.readyState,2);
    assert.equal(socket.closeCode,4003);
    assert.equal(accepted.room.sockets.has(socket),true);
    assert.equal(dispatched,0);
    socket.readyState=3;socket.emit('close');
  }finally{link.close();}
});
test('host credential expiring between authorization and admission is rejected',async()=>{
  const pool=fakePool(),link=createRenderLink(pool,Buffer.alloc(32,15));
  try{
    const accepted=await upgrade(link.LINK_ROOMS.get(ACCOUNT)),socket=new TestSocket();
    accepted.room.accept(socket,{...accepted.attachment,expiresAt:Date.now()-1});
    await settle(()=>socket.closeCode!==null);
    assert.equal(socket.closeCode,4003);
    assert.equal(accepted.room.sockets.has(socket),false);
  }finally{link.close();}
});

test('MCP reuses authenticated host room, isolates accounts and disallows arbitrary paths',async()=>{
  const link=createRenderLink(fakePool(),Buffer.alloc(32,16));
  const sent=[];
  class ReplySocket extends TestSocket {
    send(raw){
      const rpc=JSON.parse(raw);sent.push(rpc);
      this.emit('message',Buffer.from(JSON.stringify({type:'rpc_result',id:rpc.id,status:200,body:{success:true,product:'JACO'}})),false);
    }
  }
  try{
    const room=link.LINK_ROOMS.get(ACCOUNT),accepted=await upgrade(room),socket=new ReplySocket();
    accepted.room.accept(socket,accepted.attachment);
    await settle(()=>accepted.room.sockets.has(socket));
    assert.deepEqual(await link.mcpHosts('upgrade-race'),[{deviceId:DEVICE,online:true}]);
    assert.deepEqual(await link.mcpHosts('different-owner'),[]);
    const rpc={type:'rpc',id:'read-request-123456',method:'GET',path:'/api/runtime/identity',target:DEVICE};
    assert.equal((await link.mcpRpc('different-owner',rpc,Date.now()+60000)).status,503);
    assert.equal(sent.length,0);
    await assert.rejects(link.mcpRpc('upgrade-race',{...rpc,path:'/api/shell'},Date.now()+60000),/MCP_RPC_NOT_PERMITTED/);
    await assert.rejects(link.mcpRpc('upgrade-race',rpc,Date.now()-1),/MCP_AUTH_EXPIRED/);
    assert.equal((await link.mcpRpc('upgrade-race',rpc,Date.now()+60000)).body.product,'JACO');
    assert.equal(sent.length,1);
    assert.equal(accepted.room.sockets.size,1);
  }finally{link.close();}
});
test('MCP goal admission is durable across device replacement and never redispatched',async()=>{
  const link=createRenderLink(fakePool(),Buffer.alloc(32,17));
  let dispatches=0;
  class ReplySocket extends TestSocket {
    send(raw){
      const rpc=JSON.parse(raw);dispatches++;
      this.emit('message',Buffer.from(JSON.stringify({type:'rpc_result',id:rpc.id,status:200,body:{success:true}})),false);
    }
  }
  try{
    const room=link.LINK_ROOMS.get(ACCOUNT),accepted=await upgrade(room),socket=new ReplySocket();
    accepted.room.accept(socket,accepted.attachment);
    await settle(()=>accepted.room.sockets.has(socket));
    const rpc={type:'rpc',id:'same-goal-request-123456',method:'POST',path:'/api/aura/workbench/start-goal',target:DEVICE,body:{goal:'Review health',horizon:'short'}};
    assert.equal((await link.mcpRpc('upgrade-race',rpc,Date.now()+60000)).status,200);
    assert.equal((await link.mcpRpc('upgrade-race',rpc,Date.now()+60000)).status,409);
    socket.close(1000,'Test replacement');
    const device2='device_123456789012346';
    const second=await upgrade(room,device2),socket2=new ReplySocket();
    second.room.accept(socket2,second.attachment);
    await settle(()=>second.room.sockets.has(socket2));
    assert.equal((await link.mcpRpc('upgrade-race',{...rpc,target:device2},Date.now()+60000)).status,409);
    assert.equal(dispatches,1);
  }finally{link.close();}
});
