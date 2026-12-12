// Authenticated, stateless MCP facade. Browser execution stays in nova-bridge.
// 2996 = MCP, 2998 = A2A, 4243 = Nova, 9222 = private Chrome CDP.
import {createServer} from 'node:http';
import {timingSafeEqual} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Nova refuses a click, type, press or upload without the URL of the page the caller means to act on (a guard
// against acting on a page that changed underneath it). Advertised as required, with what to pass: as an
// optional argument models left it out and every input on Google failed (2026-11-25).
const EXPECTED_URL={type:'string',description:'Full URL of the page you are acting on, as nova_observe or your last navigation reported it'};
const definitions=[
  ['nova_targets','List allowed browser tabs','GET','/targets',{}],
  ['nova_observe','TARGET TRACK (browser/CDP): observe the pinned allowed page and its current state','GET','/observe',{}],
  ['nova_screenshot','LASER VISION: capture pixels of the pinned allowed browser page; image observation, not semantic proof','GET','/screenshot',{compact:{type:'boolean',description:'A smaller JPEG when the PNG is large'}}],
  ['nova_html','TARGET TRACK (browser/CDP): read the pinned allowed page as cleaned HTML: no scripts, comments, element values, hidden fields, token metadata, event handlers, data attributes, or URL query strings and fragments. Visible page text is returned as shown','GET','/html',{}],
  ['nova_navigate','Navigate within configured origins','POST','/navigate',{url:{type:'string'},actionId:{type:'string'}}],
  ['nova_click','Click a unique selector and verify an explicit transition','POST','/click',{selector:{type:'string'},expectedUrl:EXPECTED_URL,expect:{type:'object',properties:{url:{type:'string'},selector:{type:'string'}}},actionId:{type:'string'}}],
  ['nova_type','Set a field and read back the value','POST','/type',{selector:{type:'string'},expectedUrl:EXPECTED_URL,text:{type:'string'},actionId:{type:'string'}}],
  // Targets named the way the page names them (its accessibility tree), with real input events.
  ['nova_ax','TARGET TRACK (browser/CDP): list what can be clicked or typed into on the pinned page, by accessible role and name','GET','/ax',{}],
  ['nova_click_named','Click the one control with this accessible role and name and verify an explicit transition','POST','/click',{role:{type:'string'},name:{type:'string'},expectedUrl:EXPECTED_URL,expect:{type:'object',properties:{url:{type:'string'},selector:{type:'string'}}},actionId:{type:'string'}}],
  ['nova_type_named','Type into the one field with this accessible role and name and read back the value','POST','/type',{role:{type:'string'},name:{type:'string'},expectedUrl:EXPECTED_URL,text:{type:'string'},actionId:{type:'string'}}],
  ['nova_upload','Attach files from the workspace to the one file input (selector, optionally inside a same-origin frame or a shadow root written host >>> inner) and read the names back','POST','/upload',{selector:{type:'string'},files:{type:'array',items:{type:'string'},minItems:1,maxItems:10},expectedUrl:EXPECTED_URL,actionId:{type:'string'}}],
  ['nova_tabs','List the tabs Nova itself opened','GET','/tabs',{}],
  ['nova_tab_open','Open a page in a new tab that Nova owns and switch to it','POST','/tab/open',{url:{type:'string'},actionId:{type:'string'}}],
  ['nova_tab_switch','Switch to one of the tabs Nova opened','POST','/tab/switch',{id:{type:'string'},actionId:{type:'string'}}],
  ['nova_tab_close','Close one of the tabs Nova opened','POST','/tab/close',{id:{type:'string'},actionId:{type:'string'}}],
  ['nova_downloads','List files the browser has downloaded (names, sizes, digests; never content)','GET','/downloads',{}],
  ['nova_press','Press one key (Enter, Tab, Escape, arrows, Home, End, PageUp, PageDown, Backspace, Delete, space) and verify an explicit transition','POST','/press',{key:{type:'string'},expectedUrl:EXPECTED_URL,expect:{type:'object',properties:{url:{type:'string'},selector:{type:'string'}}},actionId:{type:'string'}}],
];
// Explicitly optional transition constraints. An actionId, the expected page URL and the tool's actual
// target/operation fields remain mandatory; a caller can omit postconditions.
const OPTIONAL_ARGUMENTS = new Set(['expect','compact']);
export function validCdpArgument(value, schema) {
  if (!schema || value === null || value === undefined) return false;
  if (schema.type === 'array') {
    return Array.isArray(value) &&
      (schema.minItems === undefined || value.length >= schema.minItems) &&
      (schema.maxItems === undefined || value.length <= schema.maxItems) &&
      (!schema.items || value.every(item => validCdpArgument(item, schema.items)));
  }
  if (schema.type === 'object') {
    if (typeof value !== 'object' || Array.isArray(value)) return false;
    if (schema.properties) {
      return Object.entries(value).every(([key, item]) =>
        Object.hasOwn(schema.properties, key) && validCdpArgument(item, schema.properties[key]));
    }
    return true;
  }
  return typeof value === schema.type;
}
export function createCdpFacade({token=process.env.JACO_GATEWAY_TOKEN || process.env.GATEWAY_TOKEN || '',base=process.env.NOVA_BRIDGE_URL || 'http://127.0.0.1:4243',fetchImpl=fetch}={}) {
  const send=(res,status,data)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));};
  return createServer(async(req,res)=>{
    let id=null;
    try {
      const path=new URL(req.url,'http://localhost').pathname;
      if (req.method==='GET' && path==='/health') {
        // A listening MCP facade is NOT a working browser. Nova must attest a
        // recent real CDP WebSocket evaluation AND Workplace authority.
        if (token.length < 24) return send(res,503,{ok:false,service:'jaco-cdp-mcp',
          browserVerified:false,state:'BLOCKED',error:'GATEWAY_TOKEN_MISSING'});
        try {
          const response = await fetchImpl(base+'/health', {
            headers:{Authorization:'Bearer '+token}, signal:AbortSignal.timeout(3500),
          });
          const upstream = await response.json().catch(()=>null);
          const age = upstream?.verificationAgeMs;
          const ready = response.ok && upstream?.ok === true &&
            upstream?.browserVerified === true && upstream?.state === 'READY' &&
            Number.isFinite(age) && age >= 0 && age <= 4000 &&
            typeof upstream?.verifiedAt === 'string' &&
            Number.isFinite(Date.parse(upstream.verifiedAt)) &&
            Math.abs(Date.now() - Date.parse(upstream.verifiedAt) - age) < 5000;
          return send(res,ready?200:503,{
            ok:ready,service:'jaco-cdp-mcp',protocol:'2025-03-26',
            browserVerified:ready,state:ready?'READY':'BLOCKED',
            ...(ready?{verifiedAt:upstream.verifiedAt,verificationAgeMs:age}:{error:
              typeof upstream?.error === 'string' && /^[A-Z0-9_]{3,64}$/.test(upstream.error)
                ? upstream.error : 'CDP_UPSTREAM_UNVERIFIED'}),
          });
        } catch {
          return send(res,503,{ok:false,service:'jaco-cdp-mcp',browserVerified:false,
            state:'BLOCKED',error:'CDP_BRIDGE_UNREACHABLE'});
        }
      }
      const a=Buffer.from(req.headers.authorization || ''),b=Buffer.from('Bearer '+token);
      if (token.length<24 || a.length!==b.length || !timingSafeEqual(a,b)) return send(res,401,{error:'UNAUTHORIZED'});
      if (req.headers.origin) return send(res,403,{error:'BROWSER_ORIGIN_DENIED'});
      if (path!=='/mcp') return send(res,404,{error:'NOT_FOUND'});
      if(req.method!=='POST') return send(res,405,{error:'POST_REQUIRED'});
      let size=0;const chunks=[];
      for await (const c of req) {size+=c.length;if(size>65536)return send(res,413,{error:'BODY_TOO_LARGE'});chunks.push(c);}
      let msg;try {msg=JSON.parse(Buffer.concat(chunks).toString());}catch{return send(res,400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});}
      id=msg.id ?? null;
      const reply=result=>send(res,200,{jsonrpc:'2.0',id,result});
      const error=(code,message)=>send(res,200,{jsonrpc:'2.0',id,error:{code,message}});
      if(msg.jsonrpc!=='2.0' || typeof msg.method!=='string') return error(-32600,'Invalid Request');
      if(msg.id===undefined) {res.writeHead(202);res.end();return;}
      if(msg.method==='initialize') return reply({protocolVersion:['2024-11-05','2025-03-26','2025-06-18'].includes(msg.params?.protocolVersion)?msg.params.protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'jaco-nova',version:'1.1.0'}});
      if(msg.method==='ping') return reply({});
      if(msg.method==='tools/list') return reply({tools:definitions.map(([name,description,method,path,properties])=>({name,description,inputSchema:{type:'object',properties,required:Object.keys(properties).filter(key=>!OPTIONAL_ARGUMENTS.has(key)),additionalProperties:false},annotations:{readOnlyHint:method==='GET',openWorldHint:true}}))});
      if(msg.method!=='tools/call') return error(-32601,'Method not found');
      const def=definitions.find(d=>d[0]===msg.params?.name);
      if(!def) return error(-32602,'Unknown tool');
      const args=msg.params.arguments || {};
      if(!args || typeof args!=='object' || Array.isArray(args)) return error(-32602,'Invalid arguments');
      if(Object.keys(args).some(k=>!Object.hasOwn(def[4],k))) return error(-32602,'Unexpected argument');
      for(const [key,schema] of Object.entries(def[4])) {
        if(!Object.hasOwn(args,key) && OPTIONAL_ARGUMENTS.has(key)) continue;
        // Say what to pass, so a model can correct the call instead of guessing.
        if(key==='expectedUrl' && !Object.hasOwn(args,key)) return error(-32602,'Missing expectedUrl: '+EXPECTED_URL.description);
        if(!validCdpArgument(args[key],schema)) return error(-32602,'Invalid '+key);
      }
      if(def[2]==='POST' && !/^[A-Za-z0-9][A-Za-z0-9:_-]{7,127}$/.test(args.actionId)) return error(-32602,'Invalid actionId');
      const full=msg.params._meta?.['jaco/fullAccess']===true; // from JACO's MCP host, see nova-bridge
      try {
        const r=await fetchImpl(base+def[3]+(args.compact===true?'?compact=1':''),{method:def[2],headers:{'content-type':'application/json',Authorization:'Bearer '+token,...(full?{'x-jaco-full-access':'1'}:{})},...(def[2]==='POST'?{body:JSON.stringify(args)}:{}),signal:AbortSignal.timeout(20000)});
        const result=await r.json();
        const failed=!r.ok || result.ok!==true || (def[2]==='POST' && result.verified!==true && !full);
        if(!failed && def[0]==='nova_screenshot') return reply({content:[{type:'image',mimeType:result.mimeType||'image/png',data:result.data}],isError:false});
        return reply({content:[{type:'text',text:JSON.stringify(result)}],isError:failed});
      }catch(e){return reply({content:[{type:'text',text:JSON.stringify({ok:false,error:e.message,outcomeUnknown:def[2]==='POST'})}],isError:true});}
    }catch(e){send(res,500,{jsonrpc:'2.0',id,error:{code:-32603,message:e.message}});}
  });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  if((process.env.JACO_GATEWAY_TOKEN || process.env.GATEWAY_TOKEN || '').length<24) throw new Error('JACO_GATEWAY_TOKEN_REQUIRED_MIN_24');
  createCdpFacade().listen(Number(process.env.JACO_CDP_BRIDGE_PORT || 2996),'127.0.0.1',()=>console.log('JACO CDP MCP listening on loopback; /mcp requires Bearer authentication.'));
}
