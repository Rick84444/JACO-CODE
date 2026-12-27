import {SPEAKABLE_MOTIONS,parseMotionIntent} from './auraBodyLanguage.mjs';
// Aura can steer what the operator's workspace shows while she talks. She writes a directive on its own line,
// the GUI performs it and removes it from the visible and spoken reply. Directives only change what is shown;
// they never run commands, write files or bypass any authority gate.

export const WORKSPACE_VIEWS = Object.freeze(['conversation', 'stage', 'code', 'preview', 'evidence', 'gameboard', 'connections', 'economy', 'agents']);
export const GOOGLE_REMOTE_URL = 'https://remotedesktop.google.com/access';

export const WORKSPACE_CONTROL_INSTRUCTION = [
  'You can show parts of the operator\'s JACO workspace while you talk with them.',
  'Write a directive on its own line; the GUI performs it and hides it from the reply:',
  `[[jaco:open VIEW]] where VIEW is one of ${WORKSPACE_VIEWS.join(', ')};`,
  '[[jaco:terminal]] opens the terminal; [[jaco:file RELATIVE/PATH]] opens a project file in the editor.',
  'Use them only when showing something helps the operator, at most three per reply.',
  'They only change what is shown; they never run commands or change files.',
].join(' ');

// The Operator Stage: Aura in the middle, panels beside her that she lights up while she talks about them.
// terminal: the terminal she is working in now (the live activity when none is open).
export const STAGE_PANELS = Object.freeze(['mission', 'browser', 'tools', 'terminal']);
export const STAGE_MOTIONS=SPEAKABLE_MOTIONS;
export const isStageMotion=value=>Boolean(parseMotionIntent(value));
export const STAGE_CONTROL_INSTRUCTION = [
  'You are on the operator\'s stage: you stand in the middle and panels sit beside you.',
  'When you are about to code or the operator asks to see the IDE, put [[jaco:open code]] on its own line. It opens the existing IDE next to your conversation and grants no tool access.',
  'When you talk about one of them, light it up by writing a directive on its own line; the stage enlarges it with a glow and hides the directive:',
  `[[jaco:focus PANEL]] where PANEL is mission (the work running now, its plan and steps), browser (the page your browser shows), tools (the tool calls you made) or terminal (the terminal you are working in). A focused panel opens large beside you so the operator can follow what you describe.`,
  'Use it when the panel helps the operator see what you mean, at most two per reply. It only changes what is shown.',
  'You can keep several pages open (browser server: nova_tab_open, nova_tab_switch) and several terminals (shell server: give shell_run or shell_read a terminal name per task); the operator sees them beside you.',
  'Body language: [[jaco:motion advance]] approaches the viewer; return goes back; explain gestures; show-one through show-five raise that many fingers. For a sequence use advance+show-four or return+explain in one motion cue. Only when useful or requested; one motion cue per reply. Animation only, never device movement or tools.',
].join(' ');

export function stageIdeIntent(input) {
  const request = String(input ?? '').trim().toLowerCase()
    .replace(/^(?:kan du|skulle du kunna|can you|could you|please)\s+/, '');
  if (/^(?:öppna|visa|open|show)\s+(?:the\s+)?ide(?:[:-]?n)?[.!?]*$/u.test(request)) return 'open';
  if (/^(?:koda|programmera|implementera|implement|code)\s+\S/u.test(request)) return 'code';
  if (/^(?:fixa|ändra|skriv|reparera|fix|edit|write|update)\s+(?:om\s+)?(?:the\s+|en\s+|ett\s+|min\s+)?(?:koden|kod|källkoden|kodfilen|buggen|testen|testerna|code|source code|bug|tests?)(?:[:.!?\s-]|$)/u.test(request)) return 'code';
  return null;
}

const DIRECTIVE = /\[\[jaco:(open|terminal|file|focus|motion)(?:\s+([^\]\r\n]{1,300}))?\]\]/gi;
const SAFE_PATH = /^(?!\/)(?![A-Za-z]:)(?!.*(?:^|[\\/])\.\.(?:[\\/]|$))[\w .\-\\/@+]{1,300}$/;

/** @param {string} reply @returns {{ text: string, actions: Array<{type:'open',view:string}|{type:'terminal'}|{type:'file',path:string}|{type:'focus',panel:string}|{type:'motion',motion:string}> }} */
export function extractWorkspaceActions(reply) {
  const actions = [];
  const text = String(reply || '').replace(DIRECTIVE, (_match, verb, arg) => {
    if (actions.length >= 3) return '';
    const kind = verb.toLowerCase();
    const value = String(arg || '').trim();
    if (kind === 'terminal') actions.push({ type: 'terminal' });
    else if (kind === 'open' && WORKSPACE_VIEWS.includes(value.toLowerCase())) actions.push({ type: 'open', view: value.toLowerCase() });
    else if (kind === 'file' && SAFE_PATH.test(value)) actions.push({ type: 'file', path: value.replace(/\\/g, '/') });
    else if (kind === 'focus' && STAGE_PANELS.includes(value.toLowerCase())) actions.push({ type: 'focus', panel: value.toLowerCase() });
    else if(kind==='motion'&&isStageMotion(value.toLowerCase())&&!actions.some(a=>a.type==='motion'))actions.push({type:'motion',motion:value.toLowerCase()});
    return '';
  })
    // A directive with a verb the GUI does not know ([[jaco:browser]]) is still a directive, never reply text.
    .replace(/\[\[jaco:[^\]\r\n]{0,300}\]\]/gi, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, actions };
}

/** The reply text everyone stores and shows: directives removed, never empty. @param {string} reply */
export function workspaceReplyText(reply) {
  const { text } = extractWorkspaceActions(reply);
  return text || 'Showing it in the workspace.';
}


// Named desktop views are local presentation state only. No project-root changes,
// mission control or credentials are stored here.
export const DESKTOP_WORKSPACES_KEY='jaco.desktop.workspaces.v1';
export function normalizeDesktopLayout(value={}) {
  const v=value && typeof value==='object'?value:{};
  return {
    board:['open','minimized','closed'].includes(v.board)?v.board:'open',
    work:v.work!==false,
    ide:v.ide===true,
    split:Number.isFinite(v.split)?Math.min(4096,Math.max(0,Math.round(v.split))):0,
    terminal:typeof v.terminal==='string' && (v.terminal==='tools'||v.terminal.startsWith('term:'))?v.terminal.slice(0,180):'tools',
    planId:v.planId===null?null:typeof v.planId==='string'&&v.planId? v.planId.slice(0,180):'@active'
  };
}
export function normalizeDesktopWorkspaces(raw, fallback={}) {
  const list=[], ids=new Set();
  for(const item of Array.isArray(raw?.items)?raw.items.slice(0,40):[]) {
    if(!item||typeof item.id!=='string'||!item.id||item.id.length>120||ids.has(item.id)||typeof item.name!=='string'||!item.name.trim())continue;
    ids.add(item.id);list.push({id:item.id,name:item.name.trim().slice(0,64),layout:normalizeDesktopLayout(item.layout)});
  }
  if(!list.length)list.push({id:'default',name:'Standard',layout:normalizeDesktopLayout(fallback)});
  return {version:1,activeId:list.some(x=>x.id===raw?.activeId)?raw.activeId:list[0].id,items:list};
}
export function createDesktopWorkspace(state,id,name) {
  const label=String(name??'').trim().slice(0,64);
  if(!label||state.items.length>=40||state.items.some(x=>x.id===id||x.name.toLowerCase()===label.toLowerCase()))return state;
  return {version:1,activeId:id,items:[...state.items,{id,name:label,layout:normalizeDesktopLayout({planId:null})}]};
}
export function saveDesktopWorkspaceLayout(state,id,layout) {
  return {...state,items:state.items.map(item=>item.id===id?{...item,layout:normalizeDesktopLayout(layout)}:item)};
}
export function chooseDesktopPlan(plans,id) {
  const list=Array.isArray(plans)?plans:[];
  if(id===null)return null;
  if(id==='@active')return list.find(p=>p?.status==='ACTIVE'&&p.pickup?.cause==='MOVE_RESERVED')
    ||list.find(p=>p?.status==='ACTIVE'&&Array.isArray(p.nodes)&&p.nodes.some(n=>n.status==='RUNNING')&&!p.pickup)
    ||list.find(p=>p?.status==='ACTIVE'&&['WAITING_MODEL','EXECUTOR_BLOCKED','WAITING_EXECUTOR_OPERATOR'].includes(p.pickup?.cause))
    ||list.find(p=>p?.status==='ACTIVE')
    ||list.find(p=>p?.status==='RECEIVED_NOT_VERIFIED')||list[0]||null;
  return list.find(p=>p?.identity===id)||null;
}


// Canonical application registry. A view command is not a tool execution, and
// a catalog entry is never proof of a successful tool call.
const readCall=(server,tool,args={})=>({name:'mcp_read',args:{server,tool,arguments:args}});
const nativeCall=(name,args={})=>({name,args});
export const DESKTOP_APPS=Object.freeze({
  apps:{title:'Applications',icon:'grid',w:640,h:510,group:null,source:'local',checks:[],calls:[]},
  aura:{title:'Aura',icon:'person',w:480,h:400,group:'Workspace',source:'runtime',checks:['/api/runtime/identity','/api/aura/model'],calls:[nativeCall('aura_runtime'),readCall('jaco','jaco_identity')]},
  chat:{title:'Chat',icon:'chat',w:430,h:420,group:'Workspace',source:'runtime',checks:['/api/aura/chat/session'],calls:[nativeCall('mcp_catalog')],note:'Conversation uses the existing /api/aura/chat endpoint; opening chat does not call the model.'},
  mission:{title:'Intelligence Connect',icon:'plan',w:1040,h:700,group:'Workspace',source:'runtime',checks:['/api/aura/workbench/gameboard','/api/aura/workbench/agent-board','/api/aura/terminals','/api/aura/workbench/mcp/calls'],calls:[nativeCall('seer_goals'),nativeCall('mission_list',{limit:20})]},
  lab:{title:'Cognitive Lab',icon:'plan',w:940,h:660,group:'Workspace',source:'runtime',checks:['/api/aura/workbench/develop','/api/aura/plan'],calls:[],note:'Uses the existing goal and workshop state; opening the page never starts a model job.'},
  files:{title:'Files',icon:'folder',w:560,h:430,group:'Workspace',source:'runtime',checks:['/api/aura/workbench/project','/api/aura/workbench/tree'],calls:[nativeCall('repo_list',{path:'.'}),nativeCall('repo_read',{path:'package.json'})]},
  tools:{title:'Terminal',icon:'terminal',w:540,h:360,group:'Workspace',source:'runtime',checks:['/api/aura/terminals','/api/aura/workbench/mcp/calls'],calls:[readCall('shell','shell_info'),readCall('shell','shell_read',{terminal:'desktop-verify',command:'git',args:['rev-parse','--is-inside-work-tree'],timeoutSeconds:10})],note:'The live terminal displays receipts. Actual commands run through the existing shell tool and its policy.'},
  browser:{title:'Browser',icon:'web',w:600,h:420,group:'Workspace',source:'runtime',checks:['/api/aura/browser/tabs'],calls:[readCall('browser','nova_tabs'),nativeCall('dom_track',{view:'observe'})],note:'Page actions remain on the existing browser policy path.'},
  ide:{title:'IDE',icon:'code',w:850,h:540,group:'Workspace',source:'runtime',checks:['/api/aura/workbench/project','/ide'],calls:[nativeCall('repo_list',{path:'.'}),nativeCall('repo_read',{path:'package.json'})]},
  agents:{title:'Task manager',icon:'agents',w:620,h:450,group:'System',source:'runtime',checks:['/api/aura/workbench/agent-board'],calls:[nativeCall('agent_team'),nativeCall('mission_list',{limit:20}),readCall('jaco','jaco_workplace_agents')]},
  chatgpt:{title:'ChatGPT',icon:'chatgpt',w:480,h:560,group:'Providers',source:'runtime',checks:['/api/aura/workbench/chatgpt-plan','/api/aura/workbench/link/status'],calls:[readCall('jaco','jaco_providers')],note:'Official account login uses the existing local plan endpoint. Plugin relay status is independent of model authentication.'},
  codex:{title:'Codex',icon:'codex',w:480,h:540,group:'Providers',source:'runtime',checks:['/api/aura/workbench/brains'],calls:[readCall('jaco','jaco_providers')],note:'ChatGPT (Codex) CLI on this computer. The Codex CLI holds its own sign-in; observed sign-in is not a model-access test.'},
  claude:{title:'Claude',icon:'claude',w:480,h:540,group:'Providers',source:'runtime',checks:['/api/aura/chat/models','/api/aura/workbench/brains'],calls:[readCall('jaco','jaco_providers')],note:'Anthropic API connection; third-party subscription access remains restricted.'},
  gemini:{title:'Gemini',icon:'gemini',w:480,h:540,group:'Providers',source:'runtime',checks:['/api/aura/chat/models','/api/aura/workbench/brains'],calls:[readCall('jaco','jaco_providers')],note:'Gemini API provider and Google sign-in are separate. CLI entitlement must be verified before use.'},
  plugins:{title:'Integrations',icon:'plug',w:600,h:430,group:'System',source:'runtime',checks:['/api/aura/workbench/mcp'],calls:[nativeCall('mcp_catalog'),readCall('jaco','jaco_mcp_catalog')]},
  remote:{title:'Remote desktop',icon:'screen',w:440,h:260,group:'System',source:'operator',checks:[],calls:[],operatorProbe:{providerId:'remote',toolName:'remote_status',arguments:{}},note:'Opening the remote view does not authorize or verify a remote session. The operator must connect using the existing remote service.'},
  workspaces:{title:'Saved layouts',icon:'grid',w:420,h:460,group:'System',source:'local',checks:[],calls:[],note:'Browser-local presentation preferences only. No project, mission or chat isolation is implied.'},
  settings:{title:'Settings',icon:'settings',w:460,h:440,group:'System',source:'runtime',checks:['/api/aura/model'],calls:[readCall('jaco','jaco_providers'),nativeCall('policy_get')],note:'Changing provider, credentials or permissions requires the existing operator action.'}
});
// The exact same React workspaces are hosted by Desktop and IDE; the URL carries
// presentation context only, never permission or an execution request.
export const FOCUSED_WORKSPACE_SURFACES=Object.freeze(['intelligence-connect','cognitive-lab']);
export function focusedWorkspaceUrl(surface,planId='@active'){
  if(!FOCUSED_WORKSPACE_SURFACES.includes(surface))return null;
  const query=new URLSearchParams({surface});
  if(planId===null)query.set('unlinked','1');
  else if(typeof planId==='string'&&planId!=='@active'&&planId.length&&planId.length<=180)query.set('goalId',planId);
  return '/ide?'+query.toString();
}
export function readFocusedWorkspace(search){
  const q=new URLSearchParams(search),surface=q.get('surface');
  if(!FOCUSED_WORKSPACE_SURFACES.includes(surface))return null;
  const raw=q.get('goalId');
  return {surface,goalId:raw&&raw.length<=180?raw:null,unlinked:q.get('unlinked')==='1'};
}
export const DESKTOP_WINDOW_OPERATIONS=Object.freeze(['open','close','minimize','maximize','restore','focus']);
export function validateDesktopWindow(args){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['app','action'].includes(k)))return null;
  if(typeof args.app!=='string'||!Object.hasOwn(DESKTOP_APPS,args.app)||!DESKTOP_WINDOW_OPERATIONS.includes(args.action))return null;
  return {app:args.app,action:args.action};
}
export function parseDesktopCommand(input){
  const m=/^\/desktop\s+(open|close|minimize|maximize|restore|focus)\s+([a-z]+)\s*$/i.exec(String(input||'').trim());
  return m?validateDesktopWindow({action:m[1].toLowerCase(),app:m[2].toLowerCase()}):null;
}
export function parseDesktopDirectives(raw){
  const actions=[];let fence=false;
  for(const line of String(raw||'').split(/\r?\n/)){
    if(/^\s*(?:\x60{3,}|~{3,})/.test(line)){fence=!fence;continue;}
    if(fence)continue;
    const m=/^ {0,3}\[\[jaco:desktop (open|close|minimize|maximize|restore|focus) ([a-z]+)\]\]\s*$/i.exec(line);
    if(!m)continue;
    const action=validateDesktopWindow({action:m[1].toLowerCase(),app:m[2].toLowerCase()});
    if(action&&actions.length<3)actions.push(action);
  }
  return actions;
}
export function desktopAppCatalog(servers=[]){
  return Object.entries(DESKTOP_APPS).map(([id,a])=>({
    id,title:a.title,source:a.source,group:a.group,
    command:'/desktop open '+id,
    windowCall:{name:'desktop_window',args:{app:id,action:'open'}},
    checks:[...a.checks],note:a.note||null,
    calls:a.calls.map(c=>{
      const match=c.name==='mcp_read'?(servers||[]).find(s=>s.id===c.args.server):null;
      const tool=match?.tools?.find(t=>t.name===c.args.tool);
      return {...c,catalogState:c.name!=='mcp_read'?'NATIVE_TOOL':!match?'UNOBSERVED':match.status!=='READY'?String(match.status):tool?.agentAllowed===true&&tool.readOnly===true?'ADVERTISED_READ_ONLY':'NOT_AGENT_READABLE',executed:false};
    }),
    ...(a.operatorProbe?{operatorProbe:a.operatorProbe}:{}),
    verification:'NOT_EXECUTED_BY_CATALOG'
  }));
}
export const DESKTOP_CONTROL_INSTRUCTION=[
  'JACO Desktop applications: '+Object.keys(DESKTOP_APPS).join(', ')+'.',
  'Call desktop_catalog to see their canonical read-only tools. Call desktop_window with {app,action} to request a window change in this operator turn.',
  'A REQUESTED window is not a verified result. Actual tool execution uses the existing tool catalog and policy; never treat opening an app as running its tools.',
  'If desktop_window is unavailable, emit a standalone [[jaco:desktop open files]] directive (substitute a listed app and action); it changes presentation only.',
  'Never write these directives in an example or code block. Window commands do not execute shell, operate a remote computer, change a mission or grant access.'
].join(' ');


// Task manager metrics describe observed action receipts, never estimated goal completion.
export function summarizeTaskProgress(data={}){
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:null;
  const missions=Array.isArray(data.missions)?data.missions:[];
  const closed=new Set(['DONE','COMPLETED','SUCCEEDED','CANCELLED','CANCELED','FAILED','BLOCKED','REJECTED','STOPPED']);
  const active=missions.filter(m=>m&&typeof m.id==='string'&&!closed.has(String(m.status).toUpperCase()));
  const counts=Object.entries(data.statusCounts||{}).filter(([k,v])=>count(v)!==null&&v>0).map(([status,value])=>({status,value}));
  return {counts,active:active.map(m=>{
    const verified=count(m.execution?.verifiedActions),failed=count(m.execution?.failedActions);
    const receipts=(Array.isArray(m.receipts)?m.receipts:[]).filter(r=>r&&Number.isFinite(Date.parse(r.at))).slice().sort((x,y)=>Date.parse(x.at)-Date.parse(y.at));
    let good=0,bad=0,unknown=0;
    const points=receipts.map(r=>{
      if(r.outcomeUnknown===true)unknown++;
      else if(r.ok===true&&r.verified===true)good++;
      else if(r.ok===false)bad++;
      else unknown++;
      return {at:r.at,verified:good,failed:bad,unknown};
    });
    return {id:m.id,goal:String(m.goal||m.id),status:String(m.status||'UNKNOWN'),phase:String(m.phase||''),verified,failed,points,
      remaining:Array.isArray(m.execution?.remaining)?m.execution.remaining.length:null,
      blocked:m.preflight?.status==='BLOCKED',blockers:Array.isArray(m.preflight?.blockers)?m.preflight.blockers.map(String):[],
      updatedAt:m.lastActivityAt||m.updatedAt||null};
  }),observedAt:data.observedAt||null,truncated:data.truncated===true};
}


// Only live, authenticated runtime results may mark an account or provider ready.
export function providerDesktopStatus(id,{plan=null,models=null,brains=null,link=null}={}){
  if(id==='chatgpt')return {
    account:plan?.success===true&&plan.connected===true?'CONNECTED':plan?.success===true?String(plan.state||'DISCONNECTED').toUpperCase():'UNKNOWN',
    active:plan?.connected===true&&plan?.use?.enabled===true,
    models:Array.isArray(plan?.models)?plan.models.filter(m=>typeof m?.id==='string').map(m=>({id:m.id,label:String(m.label||m.id)})):[],
    verifiedAt:plan?.connected===true?plan.verifiedAt||null:null,
    relay:link?.success===true?String(link.state||'UNKNOWN'):'UNKNOWN'
  };
  if(id==='codex'){
    const brain=brains?.success===true&&Array.isArray(brains.brains)?brains.brains.find(b=>b.id==='codex'):null;
    if(!brain)return {providerId:'codex-cli',account:'UNKNOWN',models:[],defaultModel:null,cliInstalled:false,cliLoggedIn:false,cliRegistered:false,detail:null};
    return {providerId:'codex-cli',
      account:brain.installed!==true?'CLI_NOT_INSTALLED':brain.loggedIn===true?'CLI_SIGNED_IN':'CLI_NOT_SIGNED_IN',
      models:[],defaultModel:null,cliInstalled:brain.installed===true,cliLoggedIn:brain.loggedIn===true,
      cliRegistered:brain.registered===true,detail:typeof brain.detail==='string'?brain.detail:null};
  }
  if(!['claude','gemini'].includes(id))return null;
  const providerId=id==='claude'?'anthropic':'gemini';
  const p=models?.success===true&&Array.isArray(models.providers)?models.providers.find(p=>p.id===providerId):null;
  const brain=brains?.success===true&&Array.isArray(brains.brains)?brains.brains.find(b=>b.id===id):null;
  return {providerId,account:p?.credentialReady===true&&p?.availability==='ACTIVE'?'API_AVAILABLE':models?.success===true?'API_NOT_READY':'UNKNOWN',
    models:Array.isArray(p?.configuredModels)?p.configuredModels.filter(m=>typeof m==='string').map(m=>({id:m,label:m})):[],
    defaultModel:p?.defaultModel||null,cliInstalled:brain?.installed===true,cliLoggedIn:brain?.loggedIn===true,cliRegistered:brain?.registered===true,
    observedAt:p?.observedAt||null};
}

// One contact surface for this computer: the same Link state Desktop, IDE and
// jacocode.com show. AUTH_REQUIRED and friends are never a dead end: they map
// to the one action that fixes them, connect this computer, with the exact
// state visible. Only CONNECTED counts as online.
export function linkContactState(link=null,language='en'){
  const state=link?.success===true?String(link.state||'UNKNOWN'):'UNKNOWN';
  const pairing=link?.success===true&&link.pairing&&typeof link.pairing.code==='string'
    ?{code:link.pairing.code,approvalUrl:String(link.pairing.approvalUrl||''),expiresAt:link.pairing.expiresAt||null}:null;
  if(state==='CONNECTED')return {state,online:true,action:null,pairing:null,
    message:language==='en'?'This computer is online and linked to your JACO account.': 'Datorn är kopplad och online på ditt JACO-konto.'};
  if(pairing)return {state,online:false,action:'approve',pairing,
    message:language==='en'?'Approve the pairing code on jacocode.com with the same Google account within 10 minutes.': 'Godkänn parkopplingskoden på jacocode.com med samma Google-konto. Koden gäller i 10 minuter.'};
  if(state==='AUTH_REQUIRED')return {state,online:false,action:'connect',pairing:null,
    message:language==='en'?'Sign-in required (AUTH_REQUIRED). Select Connect computer, sign in with Google and approve the code.': 'Reläet kräver inloggning (AUTH_REQUIRED). Tryck Koppla datorn, logga in med Google och godkänn koden.'};
  if(state==='CONNECTING'||state==='PAIRING_RETRY'||state==='AWAITING_ACCOUNT_APPROVAL')
    return {state,online:false,action:null,pairing,message:language==='en'?'Waiting for pairing approval.': 'Kopplar datorn… väntar på godkännande.'};
  return {state,online:false,action:'connect',pairing:null,
    message:language==='en'?'Connect this computer to your JACO account.': 'Datorn är inte kopplad ('+state+'). Tryck Koppla datorn för att para den med ditt JACO-konto.'};
}

// The observed provider list can carry the same server twice (Remote Bridge
// was listed two times). One row per provider id, else per name.
export function dedupeProviders(providers=[]){
  const seen=new Set(),out=[];
  for(const p of Array.isArray(providers)?providers:[]){
    const key=String(p?.id||p?.name||'').trim().toLowerCase();
    if(!key||seen.has(key))continue;
    seen.add(key);out.push(p);
  }
  return out;
}

// Read-only unified workbench. Identity joins only; never attribute a shell call by its time.
export function liveGameboardProjection(board, plan, taskData, terminals, calls){
  const list=x=>Array.isArray(x)?x:[];
  const count=x=>Number.isSafeInteger(x)&&x>=0?x:null;
  const graphId=typeof plan?.identity==='string'?plan.identity:null;
  const keys=new Set(list(plan?.nodes).map(n=>n.identity));
  const links=new Map(), conflicts=new Set();
  const link=(id,key)=>{
    if(typeof id!=='string'||!id)return;
    const prev=links.get(id);
    if(prev&&key&&prev!==key){conflicts.add(id);return;}
    links.set(id,key||prev||null);
  };
  const taskAvailable=taskData?.success===true&&taskData.sources?.missions?.available===true;
  const network=taskData?.network;
  if(graphId){
    for(const m of list(board?.missions))if(m.graphId===graphId)link(m.identity,null);
    if(taskAvailable&&network?.planningAvailable===true){
      for(const n of list(network.nodes))if(n.graphId===graphId&&keys.has(n.nodeKey))
        for(const id of list(n.missionIds))link(id,n.nodeKey);
    }
  }
  for(const id of conflicts)links.delete(id);
  const known=new Map(list(board?.missions).map(m=>[m.identity,m]));
  const tasks=new Map((taskAvailable?list(taskData.missions):[]).map(m=>[m.id,m]));
  const linked=[...links].map(([id,nodeKey])=>{
    const b=known.get(id),m=tasks.get(id);
    const receipts=list(m?.receipts);
    return {id,nodeKey,status:m?.status||b?.status||'UNKNOWN',phase:m?.phase||b?.phase||null,
      goal:m?.goal||b?.goal||null,verified:count(m?.execution?.verifiedActions)??count(b?.verifiedActions),
      failed:count(m?.execution?.failedActions),remaining:Array.isArray(m?.execution?.remaining)?m.execution.remaining.length:null,
      total:count(b?.actionCount),receipts,blocker:m?.blocker||b?.lastError||null,
      replan:m?.replanRequest||null,strategy:b?.tacticalStrategy||null,observed:!!(m||b)};
  });
  const ids=new Set(linked.map(m=>m.id));
  const exactEvents=list(board?.activity).filter(e=>ids.has(e.missionId));
  const terminalRows=list(terminals).flatMap(t=>list(t.entries).slice(-12).map(e=>({...e,terminal:t.name})));
  const terminalLinked=terminalRows.filter(e=>ids.has(e.missionId));
  const terminalGlobal=terminalRows.filter(e=>!ids.has(e.missionId));
  const callLinked=list(calls).filter(e=>ids.has(e.missionId));
  const callGlobal=list(calls).filter(e=>!ids.has(e.missionId));
  const networkPlan=graphId&&network?.planningAvailable===true?list(network.plans).find(p=>p.id==='plan:'+graphId):null;
  return {graphId,linked,conflicts:[...conflicts],exactEvents,
    terminalLinked,terminalGlobal,callLinked,callGlobal,
    replans:list(networkPlan?.replans),counts:taskAvailable?taskData.statusCounts||null:null,
    taskAvailable,truncated:taskData?.truncated===true||network?.truncated===true,
    planNodes:list(plan?.nodes),recommended:linked.map(m=>m.strategy?.recommendedMove).filter(Boolean)};
}

