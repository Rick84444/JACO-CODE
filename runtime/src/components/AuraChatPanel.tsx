import { readAuraResponse as apiJson } from '../lib/auraApi.mjs';
import { AttachmentPicker } from './AttachmentPicker';
import { CopyMessageButton } from './CopyMessageButton';
import React, { useEffect, useMemo, useState, useRef } from 'react';
import { Search as SearchIcon, Bot, ArrowUp, ArrowDown, Square, Send, Target, Loader2, FileCode2, Settings2, ArrowUpRight, MessageSquare } from 'lucide-react';
import { ChatMarkdown } from './ChatMarkdown';
import { useUiLanguage } from '../i18n/UiLanguage';
import { JacoWordmark } from './JacoWordmark';
import { initialAuraRunMode } from '../lib/auraRunModes.mjs';
import { parseAuraMissionCommand, parseAuraWorkOrderIntent } from '../lib/auraChatCommands.mjs';
import { buildMissionFollowUp, isActiveMissionStatus, isMissionNoticeStatus, isTerminalMissionStatus } from '../lib/missionChatFollowUp.mjs';
import { CognitiveEventCard } from './CognitiveEventCard';
import type { CognitiveEvent } from '../hooks/useCognitiveLive';
import { safeCognitiveText } from '../lib/cognitiveEvents.mjs';
import { budgetIntent, type BudgetIntent } from '../lib/budgetIntent';
import { humanChatEvents } from '../lib/humanChat';
import { BudgetCard } from './CostChip';
import { StandingMandatePanel } from './StandingMandatePanel';
import { AuraOverview } from './AuraOverview';
import { boundChatHistory } from '../lib/chatHistory.mjs';
import { extractWorkspaceActions, workspaceReplyText, parseDesktopDirectives } from '../lib/workspaceActions.mjs';
import { rememberPerformancePlan } from '../lib/auraPerformance.mjs';
import { CHAT_FEED_PAGE, chatFeedWindow, isLongChatMessage } from '../lib/chatFeedWindow.mjs';

// Decorative only: the existing chat request lifecycle is the source of truth.
function QuantumConversationField({active}:{active:boolean}) {
  const ref=useRef<HTMLCanvasElement>(null);
  const activity=useRef(active);
  useEffect(()=>{activity.current=active;},[active]);
  useEffect(()=>{
    const canvas=ref.current;
    if(!canvas)return;
    const ctx=canvas.getContext('2d');
    if(!ctx)return;
    const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
    let frame=0,energy=0;
    const points=Array.from({length:52},(_,i)=>({x:((i*137.51)%100)/100,y:((i*67.13)%100)/100,phase:i*2.399}));
    const draw=(time:number)=>{
      const w=canvas.clientWidth,h=canvas.clientHeight,d=Math.min(window.devicePixelRatio||1,2);
      if(canvas.width!==Math.round(w*d)||canvas.height!==Math.round(h*d)){canvas.width=Math.round(w*d);canvas.height=Math.round(h*d);}
      ctx.setTransform(d,0,0,d,0,0);ctx.clearRect(0,0,w,h);
      energy+=(Number(activity.current)-energy)*.04;
      const t=motion.matches?0:time;
      const p=points.map(n=>[n.x*w+Math.sin(t*.00012+n.phase)*6,n.y*h+Math.cos(t*.00016+n.phase)*6]);
      for(let i=0;i<p.length;i++){
        for(let j=i+1;j<p.length;j++){
          const distance=Math.hypot(p[i][0]-p[j][0],p[i][1]-p[j][1]);
          if(distance<48){ctx.strokeStyle='rgba(56,151,230,'+((1-distance/48)*(.045+energy*.07))+')';ctx.lineWidth=.5;ctx.beginPath();ctx.moveTo(p[i][0],p[i][1]);ctx.lineTo(p[j][0],p[j][1]);ctx.stroke();}
        }
        ctx.fillStyle='rgba(112,196,255,'+(.17+energy*.17)+')';ctx.beginPath();ctx.arc(p[i][0],p[i][1],.8,0,Math.PI*2);ctx.fill();
      }
    };
    const loop=(time:number)=>{draw(time);frame=window.requestAnimationFrame(loop);};
    const sync=()=>{window.cancelAnimationFrame(frame);if(!document.hidden&&!motion.matches)frame=window.requestAnimationFrame(loop);else draw(0);};
    const resize=new ResizeObserver(()=>{if(motion.matches)draw(0);});resize.observe(canvas);
    motion.addEventListener('change',sync);document.addEventListener('visibilitychange',sync);sync();
    return()=>{window.cancelAnimationFrame(frame);resize.disconnect();motion.removeEventListener('change',sync);document.removeEventListener('visibilitychange',sync);};
  },[]);
  return <canvas ref={ref} className="jaco-quantum-conversation" aria-hidden="true"/>;
}

// The conversation is not a telemetry console. Keep the newest instance of an identical
// human-facing update; the complete durable sequence remains available under Evidence.
export function dedupeConversationEvents(events: CognitiveEvent[]): CognitiveEvent[] {
  const latest = new Map<string, CognitiveEvent>();
  for (const event of events) {
    const key = [event.missionId || '', event.category, event.title, event.text, event.evidence?.outcome || ''].join('::');
    if (latest.has(key)) latest.delete(key);
    latest.set(key, event);
  }
  return [...latest.values()];
}

// Aura's face in the chat: the blue queen. It glows faint blue while she is thinking or working on a mission.
// Aura is a small white point of light: no colour, no sphere. It brightens while she thinks.
const AuraAvatar=({thinking=false,size=40}:{thinking?:boolean;size?:number})=><span role="img" aria-label="Aura" className="aura-avatar aura-dot" data-thinking={thinking||undefined} style={{width:size,height:size}}/>;
// Clicking Aura's face opens the Gameboard: the way from the chat to her plan.
const openGameboard=()=>window.dispatchEvent(new CustomEvent('jaco:open-plan',{detail:''}));
const AuraFace=({thinking=false,size=4,label}:{thinking?:boolean;size?:number;label:string})=><button type="button" className="aura-avatar-button" onClick={openGameboard} title={label} aria-label={label}><AuraAvatar thinking={thinking} size={size}/></button>;

// A long pasted message must not push the answers out of reach; the whole text is one click away.
const LongMessage: React.FC<{ text: string }> = ({ text }) => {
  const { tr } = useUiLanguage();
  const [open, setOpen] = useState(false);
  if (!isLongChatMessage(text)) return <div>{text}</div>;
  return <div>
    <div className={open ? '' : 'cognitive-long-message'}>{text}</div>
    <button type="button" className="cognitive-long-message-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? tr('Visa mindre', 'Show less') : tr('Visa hela meddelandet', 'Show full message')}</button>
  </div>;
};

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  meta?: string;
  attachments?:Array<{id:string;name:string;fileCount:number}>;
  at?: string;
  // A failed message explains itself and offers the one thing to do about it (server: chatFailureHint).
  action?: { code: string; label: string; retryText?: string };
  // The operator asked Aura to change the spending limit: the change, filled in, for the operator to save.
  budget?: BudgetIntent;
}

export interface AuraSelectedTool {
  kind: 'agent' | 'mcp' | 'skill';
  id: string;
  label: string;
  provider?: string;
  skillId?: string;
  skillSource?: string;
  agentId?: string;
  agentName?: string;
  toolName: string;
  inputSchema?: Record<string, any>;
  readOnly?: boolean;
}

interface AuraChatActivity {
  id: string;
  at: string | null;
  source: string;
  type: string;
  verified: boolean | null;
  message: string | null;
  payload?: any;
}

export function useAuraChatSession() {
  const { tr } = useUiLanguage();
  const [messages, setMessages] = useState<ChatMessage[]>([{
    id: 'welcome',
    role: 'system',
    content: tr('Fråga om arbetsytan eller skapa ett uppdrag. Anslutningsstatus avgörs när ett anrop görs.', 'Ask about the workspace or create a mission. Connection status is verified when a call is made.'),
  }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState<'chat'|'goal'|'tool'|null>(null);
  const [toolArguments, setToolArguments] = useState('{}');
  const [storageReady, setStorageReady] = useState(false);
  const [storageError, setStorageError] = useState<string|null>(null);
  const [storageRevision, setStorageRevision] = useState(0);
  useEffect(() => {
    let active = true, retryTimer: number | undefined;
    const controller = new AbortController();
    const load = async () => {
      try {
        const data = await fetch('/api/aura/chat/session', {cache:'no-store',signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])}).then(apiJson);
        if (!active) return;
        setMessages(current => { const existing = new Set(current.map(m=>m.id)); return [...(data.messages || []).filter((m:ChatMessage)=>!existing.has(m.id)), ...current]; });
        setStorageReady(true); setStorageError(null);
      } catch(error:any) {
        if (!active) return;
        setStorageError(`${tr('Chatthistoriken kunde inte läsas', 'Chat history could not be read')}: ${safeCognitiveText(error.message)}`);
        retryTimer=window.setTimeout(load,5000);
      }
    };
    void load();
    return () => {active=false;controller.abort();window.clearTimeout(retryTimer);};
  }, [storageRevision]);
  const retryStorage = () => setStorageRevision(value=>value+1);
  const appendMessage = async (message:ChatMessage) => {
    try {
      const data=await fetch('/api/aura/chat/session/messages',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(message)}).then(apiJson);
      setMessages(current=>current.some(m=>m.id===data.message.id)?current:[...current,data.message]);setStorageError(null);
    } catch(error:any) {
      // Keep the actual answer visible, but explicitly report that durable storage failed.
      setMessages(current=>[...current,{...message,at:new Date().toISOString()}]);setStorageError(`${tr('Meddelandet visas men kunde inte sparas', 'The message is shown but could not be saved')}: ${error.message}`);
      if (message.role === 'user') throw error;
      return null;
    }
  };
  return { messages, setMessages, appendMessage, storageReady, storageError, retryStorage, input, setInput, busy, setBusy, toolArguments, setToolArguments };
}

interface Props {
  session: ReturnType<typeof useAuraChatSession>;
  runControls?: React.ReactNode;
  approvalPrompt?: React.ReactNode;
  onOpenProviders?: () => void;
  activeFilePath?: string | null;
  activeFileContent?: string | null;
  selectedTool?: AuraSelectedTool | null;
  onClearSelectedTool?: () => void;
  onStartGoal: (goal: string, selectedTool?: AuraSelectedTool | null, attachmentIds?: string[], executionMode?: 'autonomous', harnessModel?: {providerId:string;model:string}) => Promise<any> | void;
  onCancelMission?: (id: string) => Promise<void>;
  onSteerMission?: (id: string, instruction: string, requestId: string) => Promise<{steering:{revision:number};missionId:string}>;
  liveEvents?: CognitiveEvent[];
  liveConnection?: string;
  historyTruncated?: boolean;
  runtimeRunning?: boolean;
  runtimeError?: string|null;
  onOpenEvidence?: (event:CognitiveEvent)=>void;
  onOpenFile?: (path:string)=>void;
  activity?: AuraChatActivity[];
  missions?: Array<{id:string;goal:string;status:string;cancelRequested?:boolean;phase?:string;receipts?:any[];updatedAt?:string;createdAt?:string;reviewAvailable?:boolean;lastError?:string;blocker?:string}>;
}



// Like readAuraResponse, but keeps the server's plain-language hint on the error so the chat can show it.
async function chatJson(response: Response) {
  let data: any;
  try { data = await response.json(); } catch { throw new Error(`API_INVALID_JSON: HTTP_${response.status}`); }
  if (!response.ok || data?.success === false) throw Object.assign(new Error(typeof data?.detail === 'string' ? data.detail : typeof data?.error === 'string' ? data.error : `HTTP_${response.status}`), { hint: data?.hint });
  return data;
}

async function requestDesktopWindow(action: { app:string; action:string }) {
  const parent = window.parent;
  if (!parent || parent === window) return { verified:false, error:'DESKTOP_PARENT_UNAVAILABLE' };
  const requestId = `desktop-${crypto.randomUUID()}`;
  return await new Promise<{verified:boolean;state?:string;error?:string}>(resolve => {
    let settled = false;
    const finish = (result:{verified?:boolean;state?:string;error?:string}|null) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
      resolve({ verified:result?.verified===true, state:result?.state, error:result?.error || (result?.verified ? undefined : 'DESKTOP_WINDOW_NOT_CONFIRMED') });
    };
    const onMessage = (event:MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== parent || event.data?.type !== 'jaco:desktop-window-result' || event.data?.requestId !== requestId) return;
      finish(event.data.result || null);
    };
    window.addEventListener('message', onMessage);
    const timer = window.setTimeout(() => finish({verified:false,error:'DESKTOP_WINDOW_ACK_TIMEOUT'}), 5000);
    parent.postMessage({ type:'jaco:desktop-window-action', requestId, action }, window.location.origin);
  });
}

export const AuraChatPanel: React.FC<Props> = ({ session, runControls, approvalPrompt, activeFilePath, activeFileContent, selectedTool, onClearSelectedTool, onStartGoal, onCancelMission, onSteerMission, onOpenProviders, activity = [], missions = [], liveEvents = [], liveConnection, historyTruncated = false, runtimeError, onOpenEvidence, onOpenFile }) => {
  const { messages, setMessages, appendMessage, storageReady, storageError, retryStorage, input, setInput, busy, setBusy, toolArguments, setToolArguments } = session;
  const { tr, language } = useUiLanguage();
  const appendMessageRef = useRef(appendMessage);
  const [missionTrackerRevision, setMissionTrackerRevision] = useState(0);
  const trackedMissionIdsRef = useRef<Set<string>>(new Set());
  const notifiedMissionStatusesRef = useRef<Set<string>>(new Set());
  const trackedMissionStorageKey = 'jaco:aura:tracked-missions:v1';
  useEffect(() => { appendMessageRef.current = appendMessage; }, [appendMessage]);
  const rememberMission = (id:string) => {
    if (!id || trackedMissionIdsRef.current.has(id)) return;
    trackedMissionIdsRef.current.add(id);
    setMissionTrackerRevision(value => value + 1);
    try {
      const saved = JSON.parse(localStorage.getItem(trackedMissionStorageKey) || '[]');
      const next = [...new Set([...(Array.isArray(saved) ? saved.filter((value:any)=>typeof value==='string') : []), id])].slice(-60);
      localStorage.setItem(trackedMissionStorageKey, JSON.stringify(next));
    } catch {}
  };
  const forgetMission = (id:string) => {
    trackedMissionIdsRef.current.delete(id);
    try {
      const saved = JSON.parse(localStorage.getItem(trackedMissionStorageKey) || '[]');
      const next = (Array.isArray(saved) ? saved : []).filter((value:any)=>value!==id);
      localStorage.setItem(trackedMissionStorageKey, JSON.stringify(next));
    } catch {}
  };
  useEffect(() => {
    if (!storageReady) return;
    try {
      const saved = JSON.parse(localStorage.getItem(trackedMissionStorageKey) || '[]');
      if (Array.isArray(saved)) for (const id of saved.slice(-60)) if (typeof id === 'string' && id) trackedMissionIdsRef.current.add(id);
    } catch {}
  }, [storageReady]);
  useEffect(() => {
    if (!storageReady) return;

    for (const mission of missions) {
      const id = String(mission?.id || '');
      const status = String(mission?.status || '').toUpperCase();
      if (!id || !status) continue;
      if (isActiveMissionStatus(status) && !trackedMissionIdsRef.current.has(id)) rememberMission(id);
      const terminal = isTerminalMissionStatus(status);
      if (!isMissionNoticeStatus(status) || !trackedMissionIdsRef.current.has(id)) continue;
      const safeId = id.replace(/[^A-Za-z0-9_-]/g, '_').slice(0,80);
      const noticeId = `mission:${safeId}:${status.toLowerCase()}`;
      if (notifiedMissionStatusesRef.current.has(noticeId)) continue;
      if (messages.some(message => message.id === noticeId)) {
        notifiedMissionStatusesRef.current.add(noticeId);
        if (terminal) forgetMission(id);
        continue;
      }
      notifiedMissionStatusesRef.current.add(noticeId);
      void (async () => {
        let review:any = null;
        if (terminal) {
          try {
            const data = await fetch(`/api/aura/workbench/missions/${encodeURIComponent(id)}/review`, { cache:'no-store' }).then(chatJson);
            review = data.review || null;
          } catch {}
        }
        const followUp = buildMissionFollowUp(mission, review, language);
        if (!followUp) return;
        const saved = await appendMessageRef.current({ id:noticeId, role:'assistant', content:safeCognitiveText(followUp.content), meta:tr('Automatisk uppdragsåterkoppling · ', 'Automatic mission follow-up · ')+id });
        if (terminal && saved !== null) forgetMission(id);
        if (saved === null) notifiedMissionStatusesRef.current.delete(noticeId);
      })();
    }
  }, [missions, messages, storageReady, language, missionTrackerRevision]);
  const [attachments, setAttachments] = useState<Array<{id:string;files:Array<{path:string;format:string}>}>>(()=>{
    try {const saved=JSON.parse(localStorage.getItem('jaco:aura:attachments:v1')||'[]');return Array.isArray(saved)?saved.filter(item=>typeof item?.id==='string'&&/^[a-f0-9-]{36}$/.test(item.id)&&Array.isArray(item.files)&&item.files.length<=200&&item.files.every((file:any)=>typeof file?.path==='string'&&['text','binary'].includes(file.format))).slice(0,16):[];}catch{return [];}
  });
  useEffect(()=>{try{localStorage.setItem('jaco:aura:attachments:v1',JSON.stringify(attachments));}catch{}},[attachments]);
  const [uploading,setUploading] = useState(false);
  const [missionStopBusy,setMissionStopBusy] = useState<string|null>(null);
  const [missionStopNotice,setMissionStopNotice] = useState<string|null>(null);
  const [missionSteerBusy,setMissionSteerBusy] = useState(false);
  const [missionSteerNotice,setMissionSteerNotice] = useState<string|null>(null);
  const [chatModel, setChatModel] = useState('seer');
  const [configuredModel, setConfiguredModel] = useState('seer');
  const [modelOverride, setModelOverride] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState('seer');
  const [customModel, setCustomModel] = useState(false);
  const [providers, setProviders] = useState<Array<{ id: string; local: boolean; defaultModel: string; models: string[]; pricedModels: string[]; credentialReady: boolean; availability?:string }>>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const selectionKey = 'jaco:aura:chat-provider:v2';
  const saveSelection = (provider: string, model: string) => {
    try { localStorage.setItem(selectionKey, JSON.stringify({ provider, model })); } catch {}
    setModelOverride(true);
  };
  const modelStorageKey = 'jaco:aura:chat-model:v1';
  const [modelSync, setModelSync] = useState<'idle'|'checking'|'active'|'blocked'>('idle');
  const [modelSyncError, setModelSyncError] = useState<string | null>(null);
  // Selecting a model in Aura must affect the ACTUAL mission planner, not just
  // localStorage used by chat. A debounce avoids probing on every typed character.
  // Failed probes leave the previous canonical choice intact and display the blocker.
  useEffect(() => {
    if (!storageReady || !modelOverride || selectedProvider === 'seer' || !chatModel.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setModelSync('checking'); setModelSyncError(null);
      try {
        const response = await fetch('/api/aura/model', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: selectedProvider, model: chatModel }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35_000)]),
        });
        const result = await response.json();
        if (!response.ok || result.success === false || result.choice?.provider !== selectedProvider || result.choice?.model !== chatModel) {
          throw new Error(String(result?.probe?.error || result?.error || 'AURA_MODEL_NOT_CONFIRMED'));
        }
        if (!controller.signal.aborted) setModelSync('active');
      } catch (error: any) {
        if (!controller.signal.aborted) {
          setModelSync('blocked');
          setModelSyncError(String(error?.message || 'AURA_MODEL_ROUTING_UNAVAILABLE').slice(0, 250));
        }
      }
    }, 650);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [selectedProvider, chatModel, modelOverride, storageReady]);

  useEffect(() => {
    let active = true;
    fetch('/api/aura/chat/models').then(apiJson).then(data => {
      if (active && Array.isArray(data.cloud)) {
        const available = data.cloud.filter((model: unknown) => typeof model === 'string') as string[];
        const configured = typeof data.default === 'string' ? data.default : 'seer';
        setConfiguredModel(configured);
        let saved: string | null = null;
        try { saved = localStorage.getItem(modelStorageKey); } catch {}
        const valid = saved === 'seer' || available.some(model => saved === `ollama:${model}`);
        setChatModel(valid ? saved! : configured);
        setModelOverride(Boolean(valid && saved !== configured));
        const registered = Array.isArray(data.providers) ? data.providers : [];
        setProviders(registered);
        let choice: any = null;
        try { choice = JSON.parse(localStorage.getItem(selectionKey) || 'null'); } catch {}
        const defaultChoice = { provider: 'seer', model: '' };
        const legacy = valid ? saved! : configured;
        const chosen = choice && typeof choice.provider === 'string' && typeof choice.model === 'string'
          ? choice : legacy.startsWith('ollama:') ? { provider: 'ollama', model: legacy.slice(7) } : defaultChoice;
        setSelectedProvider(chosen.provider);
        setChatModel(chosen.model || '');
        setModelOverride(Boolean(choice || valid));
        setCatalogError(chosen.provider !== 'seer' && !registered.some((p: any) => p.id === chosen.provider) ? tr('Sparad provider är inte registrerad. Registrera den igen innan du skickar.', 'The saved provider is not registered. Register it again before sending.') : null);
      }
    }).catch(error => { if (active) setCatalogError(`${tr('Providerlista otillgänglig', 'Provider list unavailable')}: ${error.message}`); });
    return () => { active = false; };
  }, [catalogRevision]);

  // The Providers panel's "Use" button changed the shared choice: read it again.
  useEffect(() => {
    const again = () => setCatalogRevision(v => v + 1);
    window.addEventListener('jaco:aura:provider-chosen', again);
    const timer=window.setInterval(()=>{if(!document.hidden)again();},30000);
    return () => {window.removeEventListener('jaco:aura:provider-chosen', again);window.clearInterval(timer);};
  }, []);

  useEffect(() => {
    try {
      const pending = sessionStorage.getItem('jaco:aura:prefill');
      if (pending?.trim()) {
        setInput(pending.trim());
        sessionStorage.removeItem('jaco:aura:prefill');
      }
    } catch {}
    const prefill = (event: Event) => {
      const detail = (event as CustomEvent)?.detail;
      const text = typeof detail === 'string' ? detail : detail?.text;
      if (typeof text === 'string' && text.trim()) setInput(text.trim());
    };
    window.addEventListener('jaco:aura:prefill', prefill);
    return () => window.removeEventListener('jaco:aura:prefill', prefill);
  }, []);

  const scrollRef=useRef<HTMLDivElement>(null);
  const followRef=useRef(true);
  // One operator workflow; selecting it never grants new privileges or starts work.
  const runMode = initialAuraRunMode();
  const [showBuildAgent,setShowBuildAgent]=useState(false);
  const [agentDraft,setAgentDraft]=useState({name:'',title:'',task:'',goal:''});
  const [agentKey,setAgentKey]=useState('');
  const [agentCreating,setAgentCreating]=useState(false);
  const [agentMessage,setAgentMessage]=useState<string|null>(null);
  const [cognitiveSuggestions,setCognitiveSuggestions]=useState<{knowledge:number;skills:number}|null>(null);
  useEffect(()=>{
    const query=input.trim();
    if(query.length<8){setCognitiveSuggestions(null);return;}
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{
      const args=new URLSearchParams({q:query.slice(0,360)});
      fetch('/api/aura/chat/cognitive-activation?'+args,{signal:controller.signal,cache:'no-store'})
        .then(r=>r.ok?r.json():null)
        .then(data=>{
          if(controller.signal.aborted)return;
          const active=data?.activation;
          setCognitiveSuggestions(active&&Array.isArray(active.knowledge)&&Array.isArray(active.skills)
            ? {knowledge:active.knowledge.length,skills:active.skills.length}:null);
        }).catch(()=>{if(!controller.signal.aborted)setCognitiveSuggestions(null);});
    },400);
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[input]);
  const buildAgent = async () => {
    if (agentCreating || !agentDraft.name.trim() || !agentKey.trim()) return;
    setAgentCreating(true); setAgentMessage(null);
    try {
      const response=await fetch('/api/aura/organization/agents',{
        method:'POST',cache:'no-store',credentials:'same-origin',
        headers:{'Content-Type':'application/json','x-jaco-operator-token':agentKey},
        body:JSON.stringify({
          name:agentDraft.name.trim(),title:agentDraft.title.trim(),
          task:agentDraft.task.trim(),goal:agentDraft.goal.trim(),
          reportsTo:'aura',model:{kind:'planner',providerId:'',model:''},
        }),
      });
      const data=await response.json().catch(()=>({}));
      if(!response.ok||data.success===false||!data.agent?.id)throw new Error(data.error||'AGENT_CREATE_NOT_CONFIRMED');
      setAgentMessage(tr('Agent registrerad utan verktygsbehörigheter: ','Agent registered without tool permissions: ')+data.agent.id);
      setAgentDraft({name:'',title:'',task:'',goal:''});setAgentKey('');
    }catch(error:any){
      setAgentMessage(tr('Kunde inte skapa agent: ','Could not create agent: ')+String(error?.message||error).slice(0,200));
    }finally{setAgentCreating(false);}
  };
  const requestRef = useRef<AbortController|null>(null);
  const [waitingSeconds, setWaitingSeconds] = useState(0);
  useEffect(() => {
    if (busy !== 'chat') { setWaitingSeconds(0); return; }
    const startedAt = Date.now();
    const timer = window.setInterval(() => setWaitingSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [busy]);
  useEffect(() => () => requestRef.current?.abort(), []);
  const [following,setFollowing]=useState(true);
  // Only plain human language in the conversation: codes become sentences, runtime bookkeeping goes to Background activity.
  const humanEvents=useMemo(()=>humanChatEvents(liveEvents,language),[liveEvents,language]);
  // The chat is for operator and Aura messages. Runtime steps belong in a
  // collapsed diagnostics section (and the existing Evidence/Live surfaces),
  // not between the assistant's actual replies.
  const blockerEvents=useMemo(
    ()=>dedupeConversationEvents(humanEvents.conversation.filter(event=>event.category==='blocked')).slice(-5),
    [humanEvents],
  );
  const backgroundEvents=useMemo(
    ()=>dedupeConversationEvents([...humanEvents.background,...humanEvents.conversation.filter(event=>event.category!=='blocked')]).slice(-80),
    [humanEvents],
  );
  const feed=useMemo(()=>messages.filter(m=>m.id!=='welcome')
    .map(message=>({kind:'message' as const,id:message.id,at:message.at||'',message}))
    .sort((a,b)=>(Date.parse(a.at)||0)-(Date.parse(b.at)||0)||a.id.localeCompare(b.id)),[messages]);
  const currentMission=missions.find(m=>m.status==='ACTIVE') || missions.find(m=>m.status==='AWAITING_VERIFICATION') || missions.find(m=>m.status==='BLOCKED') || null;
  // Operator 2026-11-24: a normal chat. Oldest at the top, the newest reply at the bottom, and the view
  // follows a new reply into sight unless the operator has scrolled up to read something older.
  const scrollToLatest=()=>{const el=scrollRef.current;if(el)el.scrollTop=el.scrollHeight;};
  const followLatest=()=>{followRef.current=true;setFollowing(true);scrollToLatest();};
  useEffect(()=>{if(followRef.current)scrollToLatest();},[feed,busy]);
  const [showSettings,setShowSettings]=useState(false);
  const inputRef=useRef<HTMLTextAreaElement>(null);
  const [feedLimit,setFeedLimit]=useState(CHAT_FEED_PAGE);
  const {visible:visibleFeed,olderCount}=useMemo(()=>chatFeedWindow(feed,feedLimit),[feed,feedLimit]);
  // The input grows with its text, but never takes more than a quarter of the window from the answers.
  useEffect(()=>{const el=inputRef.current;if(!el)return;el.style.height='auto';el.style.height=`${Math.min(Math.round(window.innerHeight*0.25),el.scrollHeight)}px`;},[input]);
  useEffect(()=>{const focus=()=>inputRef.current?.focus();window.addEventListener('jaco:aura:focus',focus);return()=>window.removeEventListener('jaco:aura:focus',focus);},[]);
  const modelLabel=selectedProvider==='seer'?'JACO standard':`${selectedProvider}${chatModel?` / ${chatModel}`:''}`;

  const history = useMemo(() => boundChatHistory(messages
    .filter(m => m.role !== 'system')
    .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', content: m.content+(m.attachments?.length?'\n[Attached reference IDs, data only] '+JSON.stringify(m.attachments):'') }))), [messages]);

  const [chatControlBusy,setChatControlBusy]=useState(false);
  // This command lane is independent of a pending chat inference. A stop/steer
  // request never cancels the chat HTTP request or the mission's in-flight tool.
  const executeChatMissionCommand = async (text:string,controlCommand:ReturnType<typeof parseAuraMissionCommand>,retry?:string) => {
    if (!controlCommand || chatControlBusy || uploading || !storageReady) return;
    if (retry === undefined) setInput('');
    setChatControlBusy(true);
    try {
      if (retry === undefined) await appendMessage({id:crypto.randomUUID(),role:'user',content:text});
        if (controlCommand.kind==='stop-uncertain') {
          const result=await fetch('/api/aura/chat/mission-control',{
            method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
            body:JSON.stringify({message:text})
          }).then(chatJson);
          if(result?.success!==true) throw new Error('MISSION_CONTROL_ACKNOWLEDGEMENT_INVALID');
          await appendMessage({id:crypto.randomUUID(),role:'system',content:String(result.reply),meta:'Mission control'});
          return;
        }
        if (controlCommand.kind==='start') {
          const existing=missions.find(m=>['ACTIVE','AWAITING_VERIFICATION','BLOCKED'].includes(m.status) && !m.cancelRequested && m.goal.trim().toLowerCase()===controlCommand.goal.trim().toLowerCase());
          if(existing) {
            await appendMessage({id:crypto.randomUUID(),role:'system',content:tr('Uppdraget finns redan.','Mission already exists.'),meta:'Mission '+existing.id});
            return;
          }
          const harnessModel=selectedProvider==='seer' ? undefined : {providerId:selectedProvider,model:chatModel};
          const accepted=await onStartGoal(controlCommand.goal,selectedTool,attachments.map(item=>item.id),'autonomous',harnessModel);
          if(!accepted?.goal?.id) throw new Error('MISSION_REGISTRATION_NOT_CONFIRMED');
          setAttachments([]);
          await appendMessage({id:crypto.randomUUID(),role:'system',content:tr('Uppdraget registrerat.','Mission registered.'),meta:'Goal '+accepted.goal.id});
          return;
        }
        const target='target' in controlCommand ? controlCommand.target?.toLowerCase() : undefined;
        const candidates=missions.filter(m=>['ACTIVE','AWAITING_VERIFICATION','BLOCKED'].includes(m.status) && !m.cancelRequested && (!target || m.id.toLowerCase()===target || m.goal.trim().toLowerCase()===target));
        const active=candidates.length===1 ? candidates[0] : null;
        if (!active) {
          await appendMessage({id:crypto.randomUUID(),role:'system',
            content:candidates.length>1
              ? tr('Flera uppdrag är aktiva. Välj uppdraget i arbetsytan innan du stoppar eller ändrar det.','Multiple missions are active. Select the mission before stopping or steering it.')
              : tr('Inget aktivt uppdrag hittades att ändra eller stoppa.','No active mission was found to change or stop.')});
          return;
        }
        if (attachments.length) {
          await appendMessage({id:crypto.randomUUID(),role:'system',
            content:tr('Kontrollkommandon kan inte skickas med bilagor.','Mission control commands cannot contain attachments.')});
          return;
        }
        try {
          if (controlCommand.kind==='stop') {
            if (!onCancelMission) throw new Error('MISSION_STOP_NOT_AVAILABLE');
            await onCancelMission(active.id);
            await appendMessage({id:crypto.randomUUID(),role:'system',
              content:tr('Stopp begärt. Pågående steg kan fortfarande avslutas; kontrollera uppdragets slutstatus.','Stop requested. An in-flight step may still finish; check the mission final status.'),
              meta:'Mission '+active.id+' · cancellation requested'});
          } else if (controlCommand.kind==='pause' || controlCommand.kind==='resume') {
            const action=controlCommand.kind;
            const result=await fetch('/api/aura/workbench/missions/'+encodeURIComponent(active.id)+'/'+action,{
              method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
              body:JSON.stringify({note:'Operator requested '+action+' from Aura Chat'})
            }).then(chatJson);
            if(result?.success!==true || result.missionId!==active.id) throw new Error('MISSION_CONTROL_ACKNOWLEDGEMENT_INVALID');
            await appendMessage({id:crypto.randomUUID(),role:'system',
              content:action==='pause' ? tr('Paus registrerad. Ett pågående steg kan slutföras.','Pause registered. An in-flight step may finish.') : tr('Pausen hävd. Eventuella blockeringar kvarstår.','Pause lifted. Any blockers remain.'),
              meta:'Mission '+active.id+' / '+action});
          } else {
            if (!onSteerMission || active.status!=='ACTIVE' || !('instruction' in controlCommand) || typeof controlCommand.instruction !== 'string') throw new Error('MISSION_STEER_NOT_AVAILABLE');
            const updated=await onSteerMission(active.id,controlCommand.instruction,crypto.randomUUID());
            await appendMessage({id:crypto.randomUUID(),role:'system',
              content:tr('Instruktionen är sparad för nästa planeringsgräns; pågående verktyg avbryts inte.','Direction saved for the next planning boundary; in-flight tools are not interrupted.'),
              meta:'Mission '+active.id+' · steer revision '+updated.steering.revision});
          }
        } catch (error:any) {
          await appendMessage({id:crypto.randomUUID(),role:'system',
            content:tr('Uppdragskontrollen misslyckades: ','Mission control failed: ')+safeCognitiveText(error?.message || String(error))});
        }
        return;
    } catch (error:any) {
      setMessages(current=>[...current,{id:crypto.randomUUID(),role:'system',
        content:tr('Kunde inte skicka kommandot: ','Could not send the command: ')+safeCognitiveText(error?.message || String(error))}]);
    } finally {
      setChatControlBusy(false);
    }
  };

  const ask = async (retry?: string) => {
    const text = (retry ?? input).trim();
    if (!text || uploading || !storageReady) return;
    const controlCommand=parseAuraMissionCommand(text);
    if (controlCommand) { await executeChatMissionCommand(text,controlCommand,retry); return; }
    if (busy) return;
    // "Höj budgeten till 15 dollar": Aura cannot change the limit herself, and pointing the operator to some
    // administrative portal is wrong (2026-11-07). The answer is the change filled in, saved by the operator's own
    // click. No model is called, so this works even while the limit blocks every model.
    const budget = budgetIntent(text);
    if (budget) {
      if (retry === undefined) setInput('');
      await appendMessage({ id: crypto.randomUUID(), role: 'user', content: text });
      const amount = budget.amount != null ? `${budget.relative ? '+' : ''}${budget.amount} USD` : '';
      const reply = crypto.randomUUID();
      await appendMessage({ id: reply, role: 'assistant', content: tr(
        `Det gör jag${amount ? ` (${amount})` : ''}. Det gäller pengar, så jag frågar en gång först. Säger du ja gäller det direkt och jag kan fortsätta.`,
        `I will do that${amount ? ` (${amount})` : ''}. It is about money, so I ask once first. If you say yes, it applies right away and I can continue.`) });
      setMessages(current => [...current, { id: reply + ':budget', role: 'system', content: '', budget }]);
      return;
    }
    if (selectedProvider !== 'seer' && (!providers.some(p => p.id === selectedProvider) || !chatModel.trim())) {
      setCatalogError(tr('Välj en registrerad provider och ange modell före anrop.', 'Choose a registered provider and enter a model before calling.'));
      return;
    }
    if (retry === undefined) setInput('');
    const user: ChatMessage = { id: crypto.randomUUID(), role: 'user', content: text, attachments:attachments.map(item=>({id:item.id,name:item.files[0]?.path.split('/')[0]||tr('Bilaga', 'Attachment'),fileCount:item.files.length})) };
    const controller = new AbortController();
    requestRef.current = controller;
    setBusy('chat');
    const started = performance.now();
    try {
      // Each prompt and its eventual reply share a stable id in the existing
      // encrypted runtime chat session, including after network disconnects.
      await appendMessage(user);
      const ragContext: Array<{ source: string; content: any }> = [];
      if (liveEvents.length || currentMission) ragContext.push({
        source:'jaco://current-work',
        content:{
          connection:liveConnection,
          mission:currentMission ? {id:currentMission.id,goal:safeCognitiveText(currentMission.goal),status:currentMission.status} : null,
          events:liveEvents.slice(-12).map(event=>({id:event.id,at:event.at,missionId:event.missionId,text:event.text,outcome:event.evidence.outcome})),
          instruction:'These are observed runtime events, not inferred thoughts. Explain what is supported, preserve unknown outcomes, and do not change or restart the mission to answer a question. Reply in the language the operator writes in.',
        },
      });
      if (activeFilePath) ragContext.push({
        source: activeFilePath,
        content: String(activeFileContent || '').slice(0, 12000),
      });
      if (selectedTool) ragContext.push({
        source: `jaco://tool/${selectedTool.id}`,
        content: {
          kind: selectedTool.kind,
          label: selectedTool.label,
          provider: selectedTool.provider || null,
          agentId: selectedTool.agentId || null,
          agentName: selectedTool.agentName || null,
          toolName: selectedTool.toolName,
          inputSchema: selectedTool.inputSchema || null,
          authorityNote: 'This selection is context only. Existing JACO authority gates still control execution.',
        },
      });
      const data = await fetch('/api/aura/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          attachmentIds: attachments.map(item=>item.id),
          message: text,
          connectedSession: { id: user.id, source: 'Aura GUI' },
          interactionMode: 'action',
          selectedProvider,
          model: selectedProvider === 'seer' ? undefined : chatModel,
          activeFilePath: activeFilePath || null,
          targetSubAgent: selectedTool?.kind === 'agent' ? (selectedTool.agentName || selectedTool.agentId) : undefined,
          messagesHistory: [...history, { role: 'user', content: text }],
          ragContext,
        }),
        // Longer than SEER's own provider chain; a hung request still ends in a message.
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(360_000)]),
      }).then(chatJson);
      const rawAnswer=String(data.reply || data.text || '').trim();
      if(!rawAnswer) throw new Error(tr('Modellen returnerade ett tomt svar.', 'The model returned an empty response.'));
      // Aura may ask the workspace to show a view, the terminal or a file; the GUI performs it and hides the directive.
      const workspace=extractWorkspaceActions(rawAnswer);
      const desktopActions = !data.degraded && !data.replayed ? parseDesktopDirectives(rawAnswer) : [];
      for(const action of workspace.actions) if(action.type!=='motion'&&action.type!=='focus'&&!data.degraded&&!data.replayed)window.dispatchEvent(new CustomEvent('jaco:workspace-action',{detail:action}));
      rememberPerformancePlan(`${user.id}:reply`,rawAnswer,!data.degraded&&!data.replayed);
      const answer=workspaceReplyText(rawAnswer);
      await appendMessage({
        id: `${user.id}:reply`,
        role: 'assistant',
        content: answer,
        // Show which tools produced the evidence behind the answer.
        meta: [
          data.degraded ? tr('JACO:s statussvar, ingen modell kunde svara', 'JACO status reply, no model could answer') : null,
          data.fallback ? `${data.fallback.from} ${tr('kunde inte svara', 'could not answer')} (${String(data.fallback.reason).slice(0, 60)}), ${tr('svarade via JACO:s standardanslutning', 'answered via the JACO default connection')}` : null,
          data.modelUsed || [data.provider, data.model].filter(Boolean).join('/'),
          data.cognitiveActivation?.knowledgeCount ? `knowledge: ${data.cognitiveActivation.knowledgeCount} verified` : null,
          data.cognitiveActivation?.activeSkillCandidates ? `skill candidates: ${data.cognitiveActivation.activeSkillCandidates} (not granted)` : null,
          `${((performance.now() - started) / 1000).toFixed(1)} s`,
          data.providerReceipt?.costStatus === 'SETTLED'
            ? `Cloud $${Number(data.providerReceipt.costUsd || 0).toFixed(4)}`
            : data.providerReceipt?.costStatus === 'OUTCOME_UNKNOWN' ? 'Cloud cost pending reconciliation' : null,
          Array.isArray(data.toolReceipts) && data.toolReceipts.length
            ? `tools: ${data.toolReceipts.map((r: any) => `${r.name} ${r.ok ? 'ok' : 'failed'}`).join(', ')}`
            : null,
        ].filter(Boolean).join(' · '),
      });
      for (const action of desktopActions) {
        const receipt = await requestDesktopWindow(action);
        const actionState = receipt.state || action.action;
        const resultText = receipt.verified
          ? tr(`JACO Desktop bekräftade: ${action.app} · ${actionState}.`, `JACO Desktop confirmed: ${action.app} · ${actionState}.`)
          : tr(`JACO Desktop kunde inte bekräfta ${action.app} · ${action.action}: `, `JACO Desktop could not confirm ${action.app} · ${action.action}: `) + safeCognitiveText(receipt.error || 'DESKTOP_WINDOW_NOT_CONFIRMED');
        await appendMessage({ id:`${user.id}:desktop:${action.app}:${action.action}`, role:'system', content:resultText, meta:`Desktop UI receipt · ${action.app}.${action.action}` });
      }
      // No model answered and Aura gave its status answer: offer the one thing that would fix it.
      if (data.degraded && data.hint?.action) {
        setMessages(current => [...current, {
          id: crypto.randomUUID(), role: 'system', content: data.hint.message,
          action: { code: data.hint.action, label: data.hint.actionLabel || tr('Öppna', 'Open'), retryText: text },
        }]);
      }
    } catch (error: any) {
      if(retry === undefined) setInput(current=>current || text);
      const hint = error?.hint;
      setMessages(current => [...current, {
        id: crypto.randomUUID(),
        role: 'system',
        // The runtime itself did not answer (stopped, restarting, or the request timed out); a refusal it did send carries a hint.
        content: controller.signal.aborted
          ? tr('Du har avbrutit väntan på svaret. Ett pågående uppdrag fortsätter. Modellservern kan fortfarande behandla anropet.', 'You stopped waiting for the response. A running mission continues. The model server may still be processing the call.')
          : hint?.message || (error?.name === 'TimeoutError'
          ? tr('JACO fick inget svar från runtime på fyra minuter. Kontrollera anslutningen och försök igen.', 'JACO got no response from the runtime within four minutes. Check the connection and try again.')
          : `${tr('Chatten svarade inte', 'Chat did not respond')}: ${error?.message || String(error)}`),
        ...(hint?.action ? { action: { code: hint.action, label: hint.actionLabel || tr('Öppna', 'Open'), retryText: text } } : {}),
      }]);
    } finally {
      if (requestRef.current === controller) requestRef.current = null;
      setBusy(null);
    }
  };

  // The button under a failed message: turn cloud on and send the same message again, or open Providers.
  const runAction = async (action: NonNullable<ChatMessage['action']>) => {
    if (action.code === 'enable-cloud') {
      try {
        await fetch('/api/aura/budget', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cloudEnabled: true }) }).then(apiJson);
        window.dispatchEvent(new Event('jaco:economic:refresh'));
        if (action.retryText) void ask(action.retryText);
      } catch (error: any) {
        setMessages(current => [...current, { id: crypto.randomUUID(), role: 'system', content: `${tr('Kunde inte slå på moln', 'Could not enable cloud')}: ${error?.message || String(error)}` }]);
      }
      return;
    }
    onOpenProviders?.();
  };

  const runSelectedTool = async () => {
    if (!selectedTool || !['mcp','skill'].includes(selectedTool.kind) || busy) return;
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(toolArguments || '{}');
      if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Tool arguments must be a JSON object');
    } catch (error: any) {
      setMessages(current => [...current, {
        id: crypto.randomUUID(),
        role: 'system',
        content: `Invalid tool arguments: ${error?.message || String(error)}`,
      }]);
      return;
    }
    setBusy('tool');
    try {
      const isSkill = selectedTool.kind === 'skill';
      const endpoint = isSkill
        ? `/api/aura/workbench/skills/${encodeURIComponent(selectedTool.skillId || selectedTool.toolName)}/execute`
        : '/api/aura/workbench/mcp/call';
      const payload = isSkill
        ? { source: selectedTool.skillSource || null, arguments: args }
        : {
            providerId: selectedTool.provider,
            toolName: selectedTool.toolName,
            arguments: args,
          };
      const data = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      }).then(apiJson);
      const compact = JSON.stringify(data.result ?? data, null, 2);
      await appendMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: compact.length > 10000 ? `${compact.slice(0,10000)}\n…truncated…` : compact,
        meta: isSkill
          ? `Skill receipt · ${selectedTool.skillId || selectedTool.toolName}`
          : `MCP receipt · ${selectedTool.provider}.${selectedTool.toolName}`,
      });
    } catch (error: any) {
      setMessages(current => [...current, {
        id: crypto.randomUUID(),
        role: 'system',
        content: `${selectedTool.kind === 'skill' ? 'Skill' : 'MCP tool'} failed: ${error?.message || String(error)}`,
      }]);
    } finally {
      setBusy(null);
    }
  };

  const contextualizeShortFollowUp = (text:string) => {
    const context = messages.filter(message=>message.role==='user'||message.role==='assistant').slice(-4)
      .map(message=>`${message.role==='user'?'Operator':'Aura'}: ${safeCognitiveText(message.content).slice(0,520)}`).join('\n');
    return context
      ? `Operator's latest instruction: ${text}\n\nRecent conversation context (use only to resolve this continuation):\n${context}\n\nContinue the immediately preceding agreed task. Preserve its scope, constraints and existing authority; do not invent a new objective.`.slice(0,3200)
      : text;
  };

  // Send direction to the existing durable mission; short follow-ups retain the conversation context.
  const steerCurrentMission = async (id: string, instructionOverride?:string) => {
    const displayText = input.trim();
    const instruction = instructionOverride || displayText;
    if (!onSteerMission || !displayText || !instruction || missionSteerBusy || !storageReady || uploading || attachments.length) return;
    setMissionSteerBusy(true);
    setMissionSteerNotice(null);
    try {
      const result = await onSteerMission(id, instruction, crypto.randomUUID());
      setInput(previous => previous.trim() === displayText ? '' : previous);
      setMissionSteerNotice(tr('Ändringen sparades för nästa planeringssteg. Pågående verktyg avbryts inte.', 'Direction saved for the next planning step. Running tools are not interrupted.'));
      try {
        await appendMessage({ id: crypto.randomUUID(), role: 'user', content: displayText, meta: `Steer · mission ${id} · revision ${result.steering.revision}` });
      } catch {
        setMissionSteerNotice(tr('Ändringen sparades men chatthistoriken kunde inte uppdateras.', 'Direction was saved but chat history could not be updated.'));
      }
    } catch (error: any) {
      setMissionSteerNotice(tr('Ändringen sparades inte: ', 'Direction was not saved: ') + safeCognitiveText(error?.message || String(error)));
    } finally {
      setMissionSteerBusy(false);
    }
  };

  // Mission stop is distinct from aborting an HTTP chat response.
  // The canonical runtime owns cancellation, graph propagation and receipts.
  const stopCurrentMission = async (id: string) => {
    if (!onCancelMission || missionStopBusy) return;
    setMissionStopBusy(id);
    setMissionStopNotice(null);
    try {
      await onCancelMission(id);
      setMissionStopNotice(tr('Stopp begärt. Kontrollera slutstatus i uppdraget.', 'Stop requested. Check the mission for its final status.'));
    } catch (error: any) {
      setMissionStopNotice(tr('Stopp kunde inte begäras: ', 'Could not request stop: ') + safeCognitiveText(error?.message || String(error)));
    } finally {
      setMissionStopBusy(null);
    }
  };

  const goal = async (goalText=input.trim(), displayText=goalText) => {
    const text = String(displayText || '').trim();
    const requestedGoal = String(goalText || '').trim();
    if(!text || !requestedGoal || busy || uploading || !storageReady)return;
    const intent = parseAuraWorkOrderIntent(text);
    const missionGoal = intent?.contextRequired ? contextualizeShortFollowUp(text) : requestedGoal;
    setBusy('goal');
    try {
      await appendMessage({id:crypto.randomUUID(),role:'user',content:text,attachments:attachments.map(item=>({id:item.id,name:item.files[0]?.path.split('/')[0]||tr('Bilaga', 'Attachment'),fileCount:item.files.length}))});
      // A direct provider selection is part of this same operator-issued goal.
      // Core validates and persists it for the planner and the local executor before
      // dispatch; JACO standard keeps the canonical currently selected model.
      const harnessModel = selectedProvider === 'seer' ? undefined : {providerId:selectedProvider,model:chatModel};
      const accepted=await onStartGoal(missionGoal,selectedTool,attachments.map(item=>item.id),'autonomous',harnessModel);
      if(!accepted?.goal?.id)throw new Error(tr('Runtime bekräftade inte uppdragets ID.', 'Runtime did not confirm the mission ID.'));
      rememberMission(String(accepted.goal.id));
      const routed = accepted.harnessModel?.choice;
      await appendMessage({id:crypto.randomUUID(),role:'system',
        content: routed ? tr(`Uppdraget är registrerat med vald modell ${routed.provider}/${routed.model}. Aura återkommer här med status och verifierat resultat.`, `Mission registered with the chosen model ${routed.provider}/${routed.model}. Aura will report status and verified results here.`)
          : tr('Uppdraget är registrerat. Aura återkommer här med status och verifierat resultat.', 'Mission registered. Aura will report status and verified results here.'),
        meta:tr('Uppdrag', 'Mission')+': '+accepted.goal.id});
      setInput('');setAttachments([]); // Mode is retained; chat is still available while the mission runs.
    } catch(error:any) {
      await appendMessage({id:crypto.randomUUID(),role:'system',content:tr('Uppdragets registrering kunde inte bekräftas: ', 'Mission registration could not be confirmed: ')+safeCognitiveText(error?.message || String(error))});
    } finally {setBusy(null);}
  };
  const submit=()=>{
    // External form submitters (including the portrait) obey the same guards as the primary send button.
    if (!input.trim() || !storageReady || uploading || chatControlBusy || (busy && !parseAuraMissionCommand(input))) return;
    // Build Agent is a local UI action in every mode, never a model directive or a mission.
    if(/^\/?build agent$/i.test(input.trim())) {
      setShowBuildAgent(true);setInput('');
      return;
    }
    const command = parseAuraMissionCommand(input);
    if (command?.kind === 'start') return goal(command.goal, input.trim());
    const intent = parseAuraWorkOrderIntent(input);
    if (intent?.kind === 'mission') {
      if (intent.contextRequired && currentMission?.status === 'ACTIVE' && onSteerMission) {
        return steerCurrentMission(currentMission.id, contextualizeShortFollowUp(input.trim()));
      }
      return goal(input.trim());
    }
    return ask(); // Questions stay conversational; clear work orders become durable missions.
  };
  const prompt=(text:string)=>{
    setInput(text);
    // Prefilling a suggestion does not submit it or change authority.
    inputRef.current?.focus();
  };

  return (
    <div className="cognitive-chat h-full min-h-0 flex flex-col">
      <QuantumConversationField active={Boolean(busy)}/>
      <div className="cognitive-chat-heading">
        <span><AuraFace thinking={Boolean(busy)||currentMission?.status==='ACTIVE'} size={5} label={tr('Öppna Gameboard','Open the Gameboard')}/>Aura <span className="cognitive-chat-subtitle">{tr('Samtal & uppdrag','Conversation & missions')}</span></span>
        <button type="button" onClick={()=>setShowSettings(v=>!v)} aria-expanded={showSettings} aria-label={tr('Chattinställningar','Chat settings')} title={tr('Modell och budget','Model and budget')}><Settings2 size={15}/><span>{modelLabel}</span></button>
      </div>

      <details className="cognitive-chat-diagnostics" data-testid="jaco-chat-diagnostics">
        <summary>{blockerEvents.length ? tr('Hinder att granska','Issues to review') : tr('Drift, uppdrag och aktivitet','Runtime, missions and activity')}{blockerEvents.length ? ` · ${blockerEvents.length}` : ''}{backgroundEvents.length ? ` · ${backgroundEvents.length} ${tr('händelser','events')}` : ''}</summary>
        <div className="cognitive-chat-diagnostics-content">
          {blockerEvents.length>0&&<details className="cognitive-chat-blockers"><summary>{tr('Hinder som behöver uppmärksamhet','Issues needing attention')} ({blockerEvents.length})</summary><div className="cognitive-background-events-list">{blockerEvents.map(event=><CognitiveEventCard key={event.id} event={event} onInspect={onOpenEvidence} onOpenFile={onOpenFile}/>)}</div></details>}
          <AuraOverview />
          {runControls && <div className="cognitive-run-controls">{runControls}</div>}
          <StandingMandatePanel />
          {backgroundEvents.length>0&&<details className="cognitive-background-events"><summary>{tr('Visa tekniska händelser','Show technical events')} ({backgroundEvents.length})</summary><div className="cognitive-background-events-list">{backgroundEvents.map(event=><CognitiveEventCard key={event.id} event={event} onInspect={onOpenEvidence} onOpenFile={onOpenFile}/>)}</div></details>}
          {historyTruncated&&<p className="cognitive-history-note">{tr('Det senaste arbetet visas. Äldre händelser finns kvar i uppdragshistoriken.','The latest work is shown. Older events remain in mission history.')}</p>}
        </div>
      </details>

      {showSettings && (
        <div className="px-4 py-3 border-b border-[#404143] bg-[#262729] space-y-2 text-xs max-h-[50%] overflow-auto">
          <label className="flex items-center gap-2 text-neutral-300">{tr('Modell','Model')}
            <select aria-label="Aura provider" value={selectedProvider} onChange={event => {
              const next = event.target.value;
              const model = providers.find(p => p.id === next)?.defaultModel || '';
              setSelectedProvider(next); setChatModel(model); saveSelection(next, model);
            }} disabled={busy !== null || !storageReady}
              className="flex-1 min-w-0 bg-[#27282a] border border-[#5a5b5d] rounded px-2 py-1 text-xs text-neutral-200">
              <option value="seer">{tr('JACO standard','JACO default')}</option>
              {selectedProvider !== 'seer' && !providers.some(p => p.id === selectedProvider) && <option value={selectedProvider}>{selectedProvider} · {tr('ej registrerad','not registered')}</option>}
              {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.id}{provider.availability==='ACTIVE'?' · responding':provider.availability==='NO_KEY'?' · no key':' · unavailable'}</option>)}
            </select>
          </label>
          {selectedProvider !== 'seer' && (() => {
            // A list to pick from (a datalist does not open on most phones); typing a name stays possible.
            const listed = providers.find(p => p.id === selectedProvider)?.models || [];
            const typed = customModel || listed.length === 0;
            const pick = (model: string) => { setChatModel(model); saveSelection(selectedProvider, model); };
            return typed
              ? <div className="flex gap-2">
                  <input aria-label={tr('Aura modell','Aura model')} value={chatModel} maxLength={128} disabled={busy !== null || !storageReady} onChange={e => pick(e.target.value)} placeholder={tr('Modellnamn','Model name')} className="flex-1 min-w-0 text-sm px-2 py-1.5 bg-[#27282a] border border-[#5a5b5d] rounded" />
                  {listed.length > 0 && <button type="button" className="text-[11px] text-neutral-200" onClick={() => { setCustomModel(false); if (!listed.includes(chatModel)) pick(listed[0]); }}>{tr('Välj ur lista','Choose from list')}</button>}
                </div>
              : <select aria-label={tr('Aura modell','Aura model')} value={listed.includes(chatModel) ? chatModel : ''} disabled={busy !== null || !storageReady}
                  onChange={e => e.target.value === '__other' ? setCustomModel(true) : pick(e.target.value)}
                  className="w-full text-sm px-2 py-1.5 bg-[#27282a] border border-[#5a5b5d] rounded text-neutral-200">
                  {!listed.includes(chatModel) && <option value="">{chatModel || tr('Välj modell','Choose model')}</option>}
                  {listed.map(model => <option key={model} value={model}>{model}</option>)}
                  <option value="__other">{tr('Annan modell…','Other model…')}</option>
                </select>;
          })()}
          <div className="flex flex-wrap gap-3 text-[11px] text-neutral-200">
            <button disabled={busy !== null || !storageReady} onClick={() => setCatalogRevision(v => v + 1)}>{tr('Uppdatera providerlista','Refresh provider list')}</button>
            {onOpenProviders && <button onClick={onOpenProviders}>{tr('Hantera providers','Manage providers')}</button>}
            {modelOverride && <button type="button" disabled={busy !== null || !storageReady} onClick={() => {
              setSelectedProvider(configuredModel.startsWith('ollama:') ? 'ollama' : 'seer');
              setChatModel(configuredModel.startsWith('ollama:') ? configuredModel.slice(7) : '');
              setModelOverride(false);
              try { localStorage.removeItem(modelStorageKey); localStorage.removeItem(selectionKey); } catch {}
            }} title="Use the model configured in JACO">{tr('Standardmodell','Default model')}</button>}
          </div>
          {selectedProvider !== 'seer' && modelSync === 'checking' && <p role="status" className="text-[11px] text-neutral-200">Checking Aura model for chat, planning and missions…</p>}
          {selectedProvider !== 'seer' && modelSync === 'active' && <p role="status" className="text-[11px] text-emerald-300">Aura model verified for the next mission turn.</p>}
          {selectedProvider !== 'seer' && modelSync === 'blocked' && <p role="alert" className="text-[11px] text-amber-300">Aura mission model not switched: {modelSyncError}. Chat selection does not grant paid inference or silently fall back to Ollama.</p>}
          {selectedProvider !== 'seer' && providers.find(p => p.id === selectedProvider) && !providers.find(p => p.id === selectedProvider)!.credentialReady && <p className="text-[11px] text-amber-300">{tr('Provider saknar konfigurerad credential.','Provider credentials are not configured.')}</p>}
        </div>
      )}
      {catalogError && <p role="alert" className="px-4 py-2 text-xs text-amber-300 border-b border-[#404143]">{catalogError}</p>}
      {storageError && <div role="alert" className="px-4 py-2 text-xs text-amber-300">{storageError}{!storageReady&&<button type="button" className="ml-3 underline" onClick={retryStorage}>{tr('Försök läsa igen','Retry reading')}</button>}</div>}

      <div ref={scrollRef} onScroll={()=>{const el=scrollRef.current;if(el){const near=el.scrollHeight-el.scrollTop-el.clientHeight<80;followRef.current=near;setFollowing(near);}}} role="log" aria-live="polite" aria-relevant="additions" aria-label={tr('JACO-konversation','JACO conversation')} className="cognitive-chat-scroll">
        <div className="cognitive-feed">
          {olderCount>0&&<button type="button" className="cognitive-feed-older" onClick={()=>setFeedLimit(limit=>limit+CHAT_FEED_PAGE)}>{tr(`Visa äldre (${olderCount})`,`Show older (${olderCount})`)}</button>}
          {!storageReady && !storageError && <p className="cognitive-muted">{tr('Läser din sparade konversation…','Loading your saved conversation…')}</p>}
          {storageReady&&feed.length===0&&<div className="cognitive-welcome">
            <JacoWordmark size="lg"/>
            <div className="cognitive-section-kicker">{tr('Din idé. Ett sammanhängande arbete.','Your idea. One continuous workflow.')}</div>
            <h1>{tr('Vad vill du skapa?','What would you like to build?')}</h1>
            <p>{tr('Beskriv det du vill få att fungera.','Describe what you want to make work.')}<br/>{tr('Följ arbetet, pröva resultatet och forma nästa steg tillsammans.','Follow the work, test the outcome, and shape the next step together.')}</p>
            <div className="cognitive-start-prompts">
              <button type="button" onClick={()=>prompt(tr('Undersök det öppna projektet. Förklara vad som fungerar och vilka fel du faktiskt kan verifiera.','Inspect the open project. Explain what works and which defects you can actually verify.'))}><SearchIcon/><span>{tr('Undersök mitt projekt','Inspect my project')}<small>{tr('Förstå koden och nästa steg','Understand the code and next steps')}</small></span><ArrowUpRight size={14}/></button>
              <button type="button" onClick={()=>prompt(tr('Hjälp mig förbättra en funktion i projektet. Börja med att kartlägga den relevanta koden.','Help improve one feature in this project. Start by mapping the relevant code.'))}><FileCode2 size={17}/><span>{tr('Utveckla vidare','Develop further')}<small>{tr('Bygg på det som redan finns','Build on what already exists')}</small></span><ArrowUpRight size={14}/></button>
            </div>
          </div>}
          {visibleFeed.map(item=>{
            const message=item.message;
            return message.role==='user'?<div key={item.id} className="cognitive-user-message"><LongMessage text={message.content}/>{message.attachments?.map(item=><small key={item.id} className="block mt-2">{tr('Bifogat','Attached')}: {item.name} · {item.fileCount} {tr('filer','files')}</small>)}</div>
              :message.role==='assistant'?<article key={item.id} className="cognitive-assistant-message"><div className="cognitive-message-author"><AuraFace label={tr('Öppna Gameboard','Open the Gameboard')}/>Aura</div><ChatMarkdown text={message.content}/><CopyMessageButton text={message.content}/>{message.meta&&<details className="cognitive-message-meta"><summary>{tr('Svar & källor','Answer & sources')}</summary><p>{message.meta}</p></details>}</article>
              :message.budget?<div key={item.id} className="cognitive-system-message"><BudgetCard suggest={message.budget}/></div>
              :<div key={item.id} className="cognitive-system-message">{message.content}{message.action&&<button type="button" disabled={busy!==null} onClick={()=>void runAction(message.action!)}>{message.action.label}</button>}</div>;
          })}
          {approvalPrompt}
          {busy&&<div className="cognitive-response-wait"><span role="status"><AuraAvatar thinking size={3}/>{busy==='goal'?tr('Registrerar uppdraget…','Registering mission…'):busy==='tool'?tr('Väntar på verktygets resultat…','Waiting for tool result…'):tr('Väntar på modellens svar…','Waiting for model response…')}{busy==='chat'&&waitingSeconds>=25&&<small>{' '}{tr('Det tar en stund. Svarar inte modellen provar Aura nästa automatiskt.','This is taking a while. If the model does not answer, Aura tries the next one automatically.')}</small>}</span>{busy==='chat' && <><time aria-label={tr('Väntetid','Waiting time')}>{waitingSeconds} s</time><button type="button" onClick={() => requestRef.current?.abort()}>{tr('Avbryt svar','Cancel response')}</button></>}</div>}
        </div>
      </div>
      <form id="aura-chat-composer" onSubmit={event=>{event.preventDefault();void submit();}} className="cognitive-composer">
        <div className="cognitive-composer-inner">
          {!following&&<button type="button" className="cognitive-follow-latest" onClick={followLatest}><ArrowDown size={13}/>{tr('Följ senaste arbetet','Follow latest work')}</button>}
          <div className="cognitive-mission-row">
          {currentMission&&<div className="cognitive-live-questions"><button type="button" onClick={()=>prompt(tr('Vad har du upptäckt hittills i det aktuella uppdraget?','What have you discovered so far in the current mission?'))} disabled={Boolean(busy)}>{tr('Vad har du upptäckt?','What have you found?')}</button><button type="button" onClick={()=>prompt(tr('Visa vad som faktiskt fungerar och vilka belägg som stöder det.','Show what actually works and the evidence supporting it.'))} disabled={Boolean(busy)}>{tr('Vad fungerar?','What works?')}</button></div>}
          {currentMission && onCancelMission && !currentMission.cancelRequested && <button type="button" disabled={Boolean(missionStopBusy)} onClick={()=>void stopCurrentMission(currentMission.id)} className="rounded border border-rose-900 px-3 py-1.5 text-xs text-rose-200 disabled:opacity-50" aria-label={tr('Stoppa pågående uppdrag','Stop current mission')}>{missionStopBusy ? tr('Begär stopp…','Requesting stop…') : tr('Stoppa uppdrag','Stop mission')}</button>}
          </div>
          {missionStopNotice&&<p role="status" className="mx-3 mb-2 text-xs text-neutral-200">{missionStopNotice}</p>}
          {missionSteerNotice&&<p role="status" className="mx-3 mb-2 text-xs text-neutral-200">{missionSteerNotice}</p>}

          {selectedTool && (
            <div className="mb-2 px-3 py-1.5 rounded-lg bg-[#27282a] border border-[#505153] text-xs flex items-center gap-2">
              <span className="text-neutral-400">{selectedTool.kind === 'agent' ? 'Agent' : selectedTool.kind === 'skill' ? 'Skill' : tr('MCP-verktyg','MCP tool')}</span>
              <span className="text-neutral-200 truncate">{selectedTool.label}</span>
              <button type="button" onClick={onClearSelectedTool} aria-label={tr('Ta bort valt verktyg','Remove selected tool')} className="ml-auto text-neutral-400 hover:text-neutral-200">×</button>
            </div>
          )}
          {showBuildAgent && (
            <section data-testid="jaco-build-agent-panel" aria-label={tr('Bygg agent','Build Agent')}
              className="mb-2 rounded-lg border border-neutral-600 bg-[#292a2c] p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-neutral-200">{tr('Bygg agent','Build Agent')}</span>
                <button type="button" onClick={()=>setShowBuildAgent(false)} aria-label={tr('Stäng agentbyggaren','Close agent builder')} className="text-neutral-300">×</button>
              </div>
              <p className="text-neutral-300">{tr(
                'Skapar en agent under Aura utan verktygsbehörigheter eller budget. Ingen agentprocess startas.',
                'Registers an agent under Aura with zero tool permissions and budget. No worker starts.'
              )}</p>
              <div className="grid grid-cols-2 gap-2">
                <input aria-label={tr('Agentnamn','Agent name')} placeholder={tr('Agentnamn','Agent name')} maxLength={60} value={agentDraft.name}
                  onChange={e=>setAgentDraft(x=>({...x,name:e.target.value}))} className="rounded bg-[#222325] border border-neutral-600 p-2"/>
                <input aria-label={tr('Agentens roll','Agent role')} placeholder={tr('Roll','Role')} maxLength={60} value={agentDraft.title}
                  onChange={e=>setAgentDraft(x=>({...x,title:e.target.value}))} className="rounded bg-[#222325] border border-neutral-600 p-2"/>
              </div>
              <input aria-label={tr('Agentens uppgift','Agent task')} placeholder={tr('Uppgift / ansvarsområde','Task / area of responsibility')} maxLength={2000} value={agentDraft.task}
                onChange={e=>setAgentDraft(x=>({...x,task:e.target.value}))} className="w-full rounded bg-[#222325] border border-neutral-600 p-2"/>
              <input aria-label={tr('Agentens mål','Agent goal')} placeholder={tr('Kriterier för lyckat resultat','Success criteria')} maxLength={2000} value={agentDraft.goal}
                onChange={e=>setAgentDraft(x=>({...x,goal:e.target.value}))} className="w-full rounded bg-[#222325] border border-neutral-600 p-2"/>
              <input aria-label={tr('Organisationens operatörsnyckel','Organization operator credential')} type="password" autoComplete="off"
                placeholder={tr('JACO_ORG_OPERATOR_TOKEN (bara denna session)','JACO_ORG_OPERATOR_TOKEN (session only)')} value={agentKey}
                onChange={e=>setAgentKey(e.target.value)} className="w-full rounded bg-[#222325] border border-neutral-600 p-2"/>
              {agentMessage && <p role="status" className="text-neutral-200">{agentMessage}</p>}
              <button data-testid="jaco-build-agent-submit" type="button" onClick={()=>void buildAgent()}
                disabled={agentCreating||!agentDraft.name.trim()||!agentKey.trim()}
                className="border border-neutral-700 rounded px-3 py-1.5 text-neutral-200 disabled:opacity-40">
                {agentCreating?tr('Skapar…','Creating…'):tr('Registrera agent','Register agent')}
              </button>
            </section>
          )}
          <div className="cognitive-input-box">
            <textarea
              ref={inputRef}
              value={input}
              onChange={event => setInput(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submit();
                }
              }}
              rows={2}
              aria-label={tr('Meddelande till JACO','Message to JACO')}
              placeholder={tr('Skriv till Aura. Frågor besvaras i chatten; arbetsorder startas automatiskt…','Message Aura. Questions stay in chat; work orders start automatically…')}
              className="block w-full resize-none bg-transparent px-4 pt-3 pb-1 text-[14px] leading-6 text-neutral-100 outline-none placeholder:text-neutral-500"
            />
            {selectedTool && ['mcp','skill'].includes(selectedTool.kind) && (
              <div className="px-3 pb-2 flex items-center gap-2">
                <input
                  value={toolArguments}
                  onChange={event => setToolArguments(event.target.value)}
                  placeholder={selectedTool.kind === 'skill' ? tr('Skill-argument som JSON, t.ex. {"input":"value"}','Skill arguments as JSON, e.g. {"input":"value"}') : tr('MCP-argument som JSON, t.ex. {"surface":"DESKTOP"}','MCP arguments as JSON, e.g. {"surface":"DESKTOP"}')}
                  className="flex-1 bg-[#27282a] border border-[#535456] rounded px-2 py-1.5 text-xs font-mono text-neutral-200 outline-none focus:border-neutral-700"
                />
                <button type="button" onClick={() => void runSelectedTool()} disabled={Boolean(busy)}
                  className="px-3 py-1.5 text-xs border border-violet-800 text-violet-300 rounded hover:bg-violet-950/30 disabled:opacity-40">
                  {busy === 'tool' ? tr('Kör…','Running…') : selectedTool.kind === 'skill' ? tr('Kör skill','Run skill') : tr('Kör MCP','Run MCP')}
                </button>
              </div>
            )}
            <div className="cognitive-input-actions">
              <div className="cognitive-compose-modes" role="group" aria-label={tr('Agentens körläge','Agent execution mode')}>
                <span data-testid="jaco-run-mode-status" data-run-mode={runMode}
                  className="jaco-autonomous-active" aria-label={tr('Autonomt läge aktivt','Autonomous mode active')}>
                  <Target size={12}/>{tr('Helt självständig','Full Autonomous')}
                </span>
              </div>
              {currentMission?.status==='ACTIVE' && !currentMission.cancelRequested && onSteerMission && (
                <button data-testid="jaco-steer-mission" type="button" onClick={()=>void steerCurrentMission(currentMission.id)}
                  disabled={!input.trim() || Boolean(missionSteerBusy) || !storageReady || uploading || attachments.length > 0}
                  title={tr('Ändra nästa arbetssteg inom uppdragets befintliga behörigheter och kontrakt','Change the next work step within existing mission permissions and contract')}
                  className="text-[11px] text-neutral-200 hover:text-neutral-100 disabled:opacity-40">
                  {missionSteerBusy ? tr('Sparar ändring…','Saving direction…') : tr('Ändra uppdrag','Steer mission')}
                </button>
              )}
              <button data-testid="jaco-build-agent-toggle" type="button"
                className="text-[11px] text-neutral-300 hover:text-neutral-200"
                aria-expanded={showBuildAgent} onClick={()=>setShowBuildAgent(v=>!v)}>
                <Bot size={12} className="inline mr-1"/>{tr('Bygg agent','Build Agent')}
              </button>
              <span className="cognitive-enter-hint">{tr('Shift + Enter för ny rad','Shift + Enter for new line')}</span>
              <button data-testid="jaco-start-mission" type="button" onClick={()=>void goal()}
                disabled={!input.trim()||Boolean(busy)||uploading||!storageReady}
                title={tr('Starta ett nytt uppdrag med befintliga behörigheter','Start a new mission within existing permissions')}
                className="rounded border border-neutral-600 px-2 py-1.5 text-xs text-neutral-200 disabled:opacity-40">
                {tr('Starta uppdrag','Start mission')}
              </button>
              <button data-testid="jaco-chat-send" type="submit" aria-label={tr('Skicka meddelande','Send message')} title={tr('Skicka · arbetsorder startas automatiskt','Send · work orders start automatically')} disabled={!input.trim()||(Boolean(busy)&&!parseAuraMissionCommand(input))||chatControlBusy||uploading||!storageReady} className="cognitive-send-button">{busy?<Loader2 size={16} className="animate-spin"/>:<ArrowUp size={18}/>}</button>
            </div>
          </div>
          <AttachmentPicker items={attachments} onChange={setAttachments} onBusy={setUploading} disabled={Boolean(busy)}/>
          {cognitiveSuggestions && (cognitiveSuggestions.knowledge>0||cognitiveSuggestions.skills>0) &&
            <p data-testid="jaco-cognitive-suggestions" className="text-[10px] text-neutral-400 px-1">
              {tr('Verifierad kunskap','Verified knowledge')}: {cognitiveSuggestions.knowledge} ·
              {tr(' Föreslagna skills',' Skill candidates')}: {cognitiveSuggestions.skills}
              <span title={tr('Ett skillförslag ger inte verktygsbehörighet. Varje steg kontrolleras av runtimen.','Skill discovery grants no tool permissions. Each step must pass runtime checks.')}> · <span className="text-neutral-600">◇</span></span>
            </p>}
          <p className="cognitive-composer-help">{tr('Arbetsorder startas automatiskt och följs upp här. Frågor stannar i chatten. Kortkommandot Starta uppdrag finns kvar för uttryckliga uppdrag. Befintliga mandat gäller.','Work orders start automatically and are followed up here. Questions stay in chat. Start mission remains available for explicit missions. Existing permissions apply.')}</p>
        </div>
      </form>
    </div>
  );
};

export default AuraChatPanel;
