// OAuth resource server, not an authorization server. No local or cloud agent.
import {createHash} from 'node:crypto';
import { validateMcpVision } from './mcp-vision.mjs';
const READ='jaco.read', GOAL='jaco.goal', VISION='jaco.screen';
const VISION_MISSION=/^[A-Za-z0-9_:-]{1,120}$/;
const VERSIONS=new Set(['2025-03-26','2025-06-18','2025-11-25']);
const ID=/^[A-Za-z0-9_-]{18,28}$/;
const REQUEST_ID=/^[A-Za-z0-9_-]{16,100}$/;
const SECRET=/\bBearer\s+[^\s,;]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[\w-]{24,}|(?:api.?key|password|token)\s*[:=]\s*\S+/i;
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const exact=(v,keys)=>object(v)&&Object.keys(v).every(k=>keys.includes(k))&&keys.every(k=>Object.hasOwn(v,k));
const response=(v,status=200,headers={})=>Response.json(v,{status,headers:{'cache-control':'no-store',...headers}});
const hash=v=>createHash('sha256').update(v).digest('hex');
const https=v=>{const u=new URL(v);if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash)throw Error('MCP_OAUTH_HTTPS_REQUIRED');return u.href;};
export function oauthConfig(env,origin){
  if(env.MCP_OAUTH_ENABLED!=='1')return null;
  if(env.LINK_ENABLED!=='1')throw Error('MCP_LINK_REQUIRED');
  const required=['MCP_OAUTH_ISSUER','MCP_OAUTH_INTROSPECTION_URL','MCP_OAUTH_INTROSPECTION_ID','MCP_OAUTH_INTROSPECTION_SECRET','MCP_OAUTH_CLIENT_ID','MCP_OAUTH_SUBJECT','MCP_OAUTH_GOOGLE_SUB'];
  if(required.some(k=>typeof env[k]!=='string'||!env[k].trim()||env[k].length>2048))throw Error('MCP_OAUTH_CONFIGURATION_REQUIRED');
  const issuer=env.MCP_OAUTH_ISSUER;
  https(issuer);const introspection=https(env.MCP_OAUTH_INTROSPECTION_URL);
  // A single owner is deliberately pinned for this first validation release.
  // Never infer a Google tenant from an unverified email or caller argument.
  return {issuer,introspection,introspectionId:env.MCP_OAUTH_INTROSPECTION_ID,introspectionSecret:env.MCP_OAUTH_INTROSPECTION_SECRET,
    clientId:env.MCP_OAUTH_CLIENT_ID,subject:env.MCP_OAUTH_SUBJECT,googleSub:env.MCP_OAUTH_GOOGLE_SUB,
    resource:origin+'/mcp',origin,goals:env.MCP_OAUTH_ALLOW_GOALS==='1',vision:env.MCP_OAUTH_ALLOW_SCREEN==='1'};
}
const metadataPath='/.well-known/oauth-protected-resource/mcp';
const tool=(name,description,properties,required=[],readOnlyHint=true)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint,destructiveHint:false,idempotentHint:readOnlyHint,openWorldHint:!readOnlyHint}});
const tools=[
  tool('jaco_connection_status','Read the count of online paired Aura hosts. This is connection state, not runtime health.',{}),
  tool('jaco_identity','Read bounded identity of a single paired local Aura host.',{}),
  tool('jaco_aura_submit_goal','Submit an explicit operator goal using the existing Aura workbench. Accepted is not completed. Reuse the same requestId after an uncertain result; do not retry automatically.',{goal:{type:'string',minLength:1,maxLength:2000},requestId:{type:'string',pattern:REQUEST_ID.source}},['goal','requestId'],false)
];
const visionTool=tool('jaco_laser_vision','Read the fresh, explicitly opted-in screen frame of a specific active Aura desktop mission. No new capture or action.',{missionId:{type:'string',pattern:VISION_MISSION.source}},['missionId']);
const visionSecurity=[{type:'oauth2',scopes:[READ,VISION]}];
visionTool.securitySchemes=visionSecurity;
visionTool._meta={securitySchemes:visionSecurity};
export function createOAuthMcp({config,link,fetchImpl=fetch,now=()=>Date.now()}){
  if(!config)return async request=>['/mcp',metadataPath].includes(new URL(request.url).pathname)?response({error:'MCP_NOT_CONFIGURED'},503):null;
  if(!link||typeof link.mcpRpc!=='function'||typeof link.mcpHosts!=='function')throw Error('MCP_LINK_REQUIRED');
  let active=0,windowStart=0,used=0;
  const challenge=(status=401,error='invalid_token',scope)=>response({error},status,{'www-authenticate':'Bearer resource_metadata="'+config.origin+metadataPath+'", error="'+error+'"'+(scope?', scope="'+scope+'"':'')});
  async function authenticate(request){
    const value=request.headers.get('authorization')||'';
    const match=/^Bearer ([A-Za-z0-9._~+\/=-]{1,8192})$/i.exec(value);
    if(!match)return null;
    const basic=Buffer.from(encodeURIComponent(config.introspectionId)+':'+encodeURIComponent(config.introspectionSecret)).toString('base64');
    const r=await fetchImpl(config.introspection,{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{authorization:'Basic '+basic,'content-type':'application/x-www-form-urlencoded',accept:'application/json'},body:new URLSearchParams({token:match[1],token_type_hint:'access_token'})});
    if(!r.ok)throw Error('MCP_AUTH_UNAVAILABLE');
    const t=await r.json(), seconds=Math.floor(now()/1000);
    if(!object(t)||t.active!==true||t.iss!==config.issuer||t.client_id!==config.clientId||t.sub!==config.subject||
      !Number.isSafeInteger(t.exp)||t.exp<=seconds||(t.nbf!==undefined&&(!Number.isSafeInteger(t.nbf)||t.nbf>seconds))||
      !(t.aud===config.resource||(Array.isArray(t.aud)&&t.aud.includes(config.resource)))||typeof t.scope!=='string')return null;
    return {tenant:config.googleSub,expiresAt:t.exp*1000,scopes:new Set(t.scope.split(/\s+/))};
  }
  const ok=(id,result)=>response({jsonrpc:'2.0',id,result});
  const err=(id,code,message)=>response({jsonrpc:'2.0',id,error:{code,message}});
  const content=(id,value,isError=false)=>ok(id,{content:[{type:'text',text:JSON.stringify(value)}],...(isError?{isError:true}:{})});
  const safeString=v=>typeof v==='string'&&v.length<=160&&/^[A-Za-z0-9_.: -]+$/.test(v)?v:null;
  return async function handle(request){
    const url=new URL(request.url);
    if(!['/mcp',metadataPath].includes(url.pathname))return null;
    if(url.origin!==config.origin||url.search||request.headers.has('origin')&&request.headers.get('origin')!==config.origin)return response({error:'ORIGIN_DENIED'},403);
    if(url.pathname===metadataPath){
      if(request.method!=='GET')return response({error:'METHOD_NOT_ALLOWED'},405,{allow:'GET'});
      return response({resource:config.resource,authorization_servers:[config.issuer],scopes_supported:[READ,...(config.goals?[GOAL]:[]),...(config.vision?[VISION]:[])],bearer_methods_supported:['header']});
    }
    if(active>=8)return response({error:'MCP_BUSY'},429);
    active++;
    try{
      let auth;try{auth=await authenticate(request);}catch{return response({error:'MCP_AUTH_UNAVAILABLE'},503);}
      if(!auth)return challenge();
      if(!auth.scopes.has(READ))return challenge(403,'insufficient_scope',READ);
      if(now()-windowStart>=60000){windowStart=now();used=0;}
      if(++used>120)return response({error:'MCP_RATE_LIMIT'},429);
      if(request.method!=='POST')return response({error:'METHOD_NOT_ALLOWED'},405,{allow:'POST'});
      if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))return response({error:'CONTENT_TYPE_REQUIRED'},415);
      const version=request.headers.get('mcp-protocol-version');
      if(version&&!VERSIONS.has(version))return response({error:'UNSUPPORTED_PROTOCOL_VERSION'},400);
      let m;try{m=await request.json();}catch{return err(null,-32700,'Parse error');}
      if(!object(m)||m.jsonrpc!=='2.0'||typeof m.method!=='string'||(Object.hasOwn(m,'id')&&!(typeof m.id==='string'&&m.id.length<=160||Number.isSafeInteger(m.id))))return err(null,-32600,'Invalid request');
      if(!Object.hasOwn(m,'id'))return new Response(null,{status:202});
      const {id,method}=m,p=m.params??{};
      if(!object(p))return err(id,-32602,'Invalid params');
      if(method==='initialize')return ok(id,{protocolVersion:VERSIONS.has(p.protocolVersion)?p.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'jaco-render-oauth',version:'0.1.0'}});
      if(method==='ping')return ok(id,{});
      const canGoal=config.goals&&auth.scopes.has(GOAL);
      const canVision=config.vision&&auth.scopes.has(VISION);
      if(method==='tools/list')return ok(id,{tools:[...(canGoal?tools:tools.slice(0,2)),...(canVision?[visionTool]:[])]});
      if(method!=='tools/call')return err(id,-32601,'Method not found');
      const args=p.arguments??{};
      if(p.name===tools[2].name&&!canGoal)return challenge(403,'insufficient_scope',GOAL);
      const vision=p.name===visionTool.name;
      if(vision&&!canVision)return challenge(403,'insufficient_scope',VISION);
      if(!vision&&!tools.some(t=>t.name===p.name))return err(id,-32602,'Unknown tool');
      if(!exact(args,vision?['missionId']:p.name===tools[2].name?['goal','requestId']:[]))return err(id,-32602,'Invalid arguments');
      if(p.name===tools[2].name&&(typeof args.goal!=='string'||!args.goal.trim()||args.goal.length>2000||SECRET.test(args.goal)||typeof args.requestId!=='string'||!REQUEST_ID.test(args.requestId)))return err(id,-32602,'Invalid goal or requestId');
      if(vision&&(typeof args.missionId!=='string'||!VISION_MISSION.test(args.missionId)))return err(id,-32602,'Invalid missionId');
      try{
        const hosts=await link.mcpHosts(auth.tenant);
        if(!Array.isArray(hosts))throw Error('MCP_HOST_STATUS_UNAVAILABLE');
        const online=hosts.filter(h=>h?.online===true&&typeof h.deviceId==='string'&&ID.test(h.deviceId));
        if(p.name===tools[0].name)return content(id,{state:online.length===1?'CONNECTED':online.length?'AMBIGUOUS':'OFFLINE',onlineHosts:online.length});
        if(online.length!==1)return content(id,{error:online.length?'SELECT_A_PC':'PC_OFFLINE'},true);
        if(now()>=auth.expiresAt)return challenge();
        const target=online[0].deviceId;
        const goal=p.name===tools[2].name;
        const rpc=vision?{type:'rpc',id:crypto.randomUUID(),method:'GET',path:'/jaco-mcp/laser-vision/'+args.missionId,target}:goal?{type:'rpc',id:hash(JSON.stringify([auth.tenant,args.requestId])),method:'POST',path:'/api/aura/workbench/start-goal',target,body:{goal:args.goal.trim(),horizon:'short'}}:
          {type:'rpc',id:crypto.randomUUID(),method:'GET',path:'/api/runtime/identity',target};
        const result=await link.mcpRpc(auth.tenant,rpc,auth.expiresAt);
        if(!Number.isInteger(result?.status)||result.status<200||result.status>=300||!object(result?.body))return content(id,{error:'HOST_CALL_NOT_VERIFIED',...(goal?{execution:'UNKNOWN_DO_NOT_RETRY'}:{})},true);
        const b=result.body;
        if(vision){
          if(now()>=auth.expiresAt)return challenge();
          const verified=validateMcpVision(b,args.missionId,now());
          if(!verified)return content(id,{error:'FRAME_UNVERIFIED'},true);
          return ok(id,verified);
        }
        if(!goal){
          if(b.success!==true)return content(id,{error:'IDENTITY_UNVERIFIED'},true);
          return content(id,{product:safeString(b.product),version:safeString(b.version),releaseId:safeString(b.releaseId),evidence:'HOST_SELF_REPORT'});
        }
        const goalId=b.schema==='jaco.operator-goal/v1'?safeString(b.goal?.id):null;
        const missionId=b.lite===true?safeString(b.mission?.id):null;
        if(b.success!==true||(!goalId&&!missionId))return content(id,{error:'GOAL_ADMISSION_UNVERIFIED',execution:'UNKNOWN_DO_NOT_RETRY'},true);
        return content(id,{status:'ACCEPTED',goalId,missionId,execution:'NOT_VERIFIED'});
      }catch{return content(id,{error:'LINK_CALL_UNAVAILABLE',execution:p.name===tools[2].name?'UNKNOWN_DO_NOT_RETRY':'NOT_VERIFIED'},true);}
    }finally{active--;}
  };
}
