import React, { useEffect, useRef, useState } from 'react';
import { HeartPulse, MessageSquare, Code2, Eye, ShieldCheck, Folder, GitBranch, Wrench, PlugZap, BookOpen, MonitorSmartphone, Search, CircleDollarSign, CircleAlert, ChevronRight, X, LogOut, Network, Smartphone, MoreHorizontal, Bot, Pin, PinOff, TerminalSquare } from 'lucide-react';
import { TitaniumField } from './TitaniumField';
import { JacoWordmark } from './JacoWordmark';
import { GameboardMark } from './GameboardMark';
import { CostChip } from './CostChip';
import { JacoStartupChecklist } from './JacoStartupChecklist';
import { JacoWindowsUpdates } from './JacoWindowsUpdates';
import { useUiLanguage } from '../i18n/UiLanguage';
import type { AuraPortraitChat } from './AuraPortrait';
import { AuraButton } from './AuraButton';

const VSCODE_OPEN_URL = 'vscode://jacocode.jaco-cognitive-ide/open';
const AuraPortrait = React.lazy(() => import('./AuraPortrait'));

export type CognitiveCanvas='conversation'|'stage'|'agents'|'code'|'preview'|'evidence'|'gameboard'|'voice'|'connections'|'economy';
type Sidebar='explorer'|'source-control'|'tools'|'skills'|'devices'|'providers'|'health';
interface Props {
  remoteMode?:boolean;
  canvas:CognitiveCanvas;onCanvas:(view:CognitiveCanvas)=>void;conversation:React.ReactNode;detail:React.ReactNode;
  stage:React.ReactNode;stagePinned:boolean;onTogglePin:()=>void;
  sidePanel:React.ReactNode;sidebar:Sidebar;sidePanelOpen:boolean;onSidebar:(view:Sidebar)=>void;onCloseSidebar:()=>void;
  status:{label:string;tone:string};projectName:string;branch?:string|null;changes:number;
  approvalCount:number;onApprovals:()=>void;onCommands:()=>void;onSignOut:()=>void;
  lastObservedAt:string|null;error:string|null;
  attention?:React.ReactNode;
  liveTerminalOpen:boolean;onToggleLiveTerminal:()=>void;liveTerminal:React.ReactNode;
  portraitChat?: AuraPortraitChat;
  // Observed SEER/Nova/runtime status from the existing workbench snapshot projection.
  // Text is derived by the caller from observed fields only; degraded means an exact
  // observed blocker, never a guessed failure. Absent means unobserved, shown as such.
  systemStatus?: { seer: string; nova: string; degraded: boolean };
}
const views=[['conversation',MessageSquare,'Samtal'],['agents',Bot,'Driftstatus'],['code',Code2,'Kod'],['connections',PlugZap,'Anslutningar'],['economy',CircleDollarSign,'Ekonomi'],['preview',Eye,'Förhandsvisa'],['evidence',ShieldCheck,'Belägg'],['gameboard',GameboardMark,'Intelligens Connect'],['voice',Smartphone,'WhatsApp']] as const;
const tools=[['explorer',Folder,'Projektfiler'],['source-control',GitBranch,'Git & ändringar'],['tools',Wrench,'Verktyg'],['skills',BookOpen,'Färdigheter'],['providers',PlugZap,'Modellanslutningar'],['devices',MonitorSmartphone,'Enheter'],['health',HeartPulse,'Computer Health']] as const;

const EN_LABELS: Record<string, string> = {
  "Samtal": "Conversation",
  "Driftstatus": "Runtime details",
  "Kod": "Code",
  "Anslutningar": "Connections",
  "Förhandsvisa": "Preview",
  "Belägg": "Evidence",
  "Intelligens Connect": "Intelligence Connect",
  "Arbetsyta": "Workspace",
  "Projektfiler": "Project files",
  "Git & ändringar": "Git & changes",
  "Verktyg": "Tools",
  "Färdigheter": "Skills",
  "Modellanslutningar": "Model connections",
  "Enheter": "Devices",
  "Ekonomi": "Economy",
  "Arbete": "Work",
  "Filer": "Files",
  "Mer": "More",
  "Beslut": "Decisions",
  "Sök funktion": "Search commands",
  "Logga ut": "Sign out",
  "Anslutningen behöver återställas": "Connection needs recovery",
  "Ansluter till arbetsytan": "Connecting to workspace",
  "Ett beslut behöver dig": "Decision required",
  "Registrerar uppdrag": "Registering mission",
  "Anropar verktyg": "Calling tools",
  "Väntar på modellens svar": "Waiting for model",
  "Planerar nästa steg": "Planning next step",
  "Arbetar": "Working",
  "Kontrollerar resultat": "Verifying results",
  "Väntar på nästa steg": "Waiting for next step",
  "Uppdrag pågår": "Mission in progress",
  "Ett uppdrag har ett hinder": "Mission blocked",
  "Resultat väntar på kontroll": "Result awaiting verification",
  "Runtime är pausad": "Runtime paused",
  "Redo för ditt uppdrag": "Ready for your mission",
  "Kontrollerar vad som är redo": "Checking readiness",
  "JACO behöver startas": "Start JACO",
  "Anslut en modell för att börja": "Connect a model to begin",
  "Välj en modell som svarar": "Choose a responsive model",
  "Välj en fungerande modell": "Choose a working model",
  "Verktygen behöver startas": "Tools need to be started",
  "Agentkörningen behöver kontrolleras": "Agent runtime needs inspection",
  "Status kunde inte hämtas": "Status unavailable"
};
const SV_FROM_EN: Record<string, string> = Object.fromEntries(Object.entries(EN_LABELS).map(([sv, en]) => [en, sv]));

export function CognitiveWorkspace(props:Props) {
  const { language, setLanguage, tr } = useUiLanguage();
  // Labels arrive as Swedish keys or, from the status library, as the English text of the same entry.
  const L = (text: string) => tr(SV_FROM_EN[text] || text, EN_LABELS[text] || text);
  // Local browser only: a remote viewer's VS Code cannot reach this runtime, and the VS Code tab is already open.
  const canOpenInVsCode = typeof window !== 'undefined' && ['localhost','127.0.0.1','[::1]'].includes(window.location.hostname) && window.self === window.top;
  const menu = useRef<HTMLDialogElement>(null);
  const [portraitOpen, setPortraitOpen] = useState(false);
  // An Aura call from the phone opens the portrait so the call can be answered and streamed.
  useEffect(() => {
    const timer = window.setInterval(() => {
      fetch('/api/aura/call/pending', { cache: 'no-store' }).then(r => r.json()).then(d => { if (d?.call) setPortraitOpen(true); }).catch(() => {});
    }, 2500);
    return () => window.clearInterval(timer);
  }, []);
  // Desktop shortcuts are intentionally inactive while composing chat, editing
  // code or using another control. No agent authority is changed by navigation.
  useEffect(() => {
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !event.ctrlKey && !event.metaKey || event.altKey || !event.shiftKey || event.repeat) return;
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"], .monaco-editor, dialog[open]'))) return;
      const views: Record<string, CognitiveCanvas> = { Digit1: 'stage', Digit2: 'code', Digit3: 'preview', Digit4: 'evidence' };
      const view = views[event.code];
      if (!view) return;
      event.preventDefault();
      props.onCanvas(view);
    };
    window.addEventListener('keydown', onShortcut);
    return () => window.removeEventListener('keydown', onShortcut);
  }, [props.onCanvas]);
  // Remote is another view of this very same Aura; it never creates a second
  // executor. Re-check the existing IDE session so a revoked login cannot keep
  // an old remote view usable.
  useEffect(() => {
    if (!props.remoteMode) return;
    let active = true;
    const checkSession = async () => {
      try {
        const response = await fetch('/ide-auth/status', { credentials: 'same-origin', cache: 'no-store' });
        if (active && response.status === 401) window.location.replace('/ide-login?next=remote');
      } catch { /* The normal runtime connection warning handles transient outages. */ }
    };
    void checkSession();
    const timer = window.setInterval(() => void checkSession(), 30000);
    return () => { active = false; window.clearInterval(timer); };
  }, [props.remoteMode]);
  const navigate = (view:CognitiveCanvas) => { props.onCloseSidebar(); props.onCanvas(view); menu.current?.close(); };
  const openPanel = (view:Sidebar) => { props.onSidebar(view); menu.current?.close(); };
  const hasDetail=props.canvas!=='conversation' && props.canvas!=='stage';
  const showStage=props.canvas!=='conversation';
  return <div className="cognitive-workspace" data-cognitive-workspace="true" data-remote-mode={props.remoteMode ? "true" : "false"}>
    <header className="cognitive-topbar">
      <div className="cognitive-brand"><JacoWordmark/><span className="cognitive-brand-divider"/>
        <AuraButton size="small" label={tr('Öppna Aura','Open Aura')} onPress={() => setPortraitOpen(true)}/>
      </div>
      <button type="button" className="cognitive-project" aria-label={`${tr('Öppna projekt', 'Open project')}: ${props.projectName}`} onClick={()=>openPanel('explorer')}><Folder size={14}/><span>{props.projectName}</span><ChevronRight size={12}/><span className="cognitive-branch">{props.branch || tr('Projekt', 'Project')}</span></button>
      <div className="cognitive-top-actions">
        <CostChip onOpen={()=>props.onCanvas('economy')}/>
        <JacoWindowsUpdates/>
        {!props.remoteMode && <JacoStartupChecklist openDevices={()=>openPanel('devices')}/>}
        <button type="button" data-testid="aura-live-terminal-toggle" aria-expanded={props.liveTerminalOpen}
          aria-controls="aura-live-terminal" aria-label={tr('Öppna Aura Live Terminal', 'Open Aura Live Terminal')}
          title={tr('Aura Live Terminal', 'Aura Live Terminal')} onClick={props.onToggleLiveTerminal}><TerminalSquare size={16}/></button>
        <select className="cognitive-language-select" aria-label={tr('Språk', 'Language')} title={tr('Språk', 'Language')} value={language} onChange={event => setLanguage(event.target.value === 'sv' ? 'sv' : 'en')} style={{color:'inherit',background:'#2f3032',border:'1px solid #3b4652',borderRadius:6,padding:'4px 5px',fontSize:11}}><option value="en">EN</option><option value="sv">SV</option></select>
        {props.approvalCount>0 && <button type="button" className="cognitive-approval-button" aria-label={`${props.approvalCount} ${tr('beslut behöver dig', 'decisions need your attention')}`} onClick={props.onApprovals}><CircleAlert size={14}/><span>{props.approvalCount} {tr('beslut','decisions')}</span></button>}
        <button type="button" aria-label={tr('Sök verktyg och kommandon', 'Search tools and commands')} title={tr('Sök', 'Search')+' · Ctrl+Shift+P'} onClick={props.onCommands}><Search size={16}/></button>
      </div>
    </header>
    {portraitOpen && <React.Suspense fallback={<div role="status" className="cognitive-operation-notice">{tr('Öppnar Aura…','Opening Aura…')}</div>}>
      <AuraPortrait tone={props.status.tone} label={L(props.status.label)} chat={props.portraitChat} onClose={() => setPortraitOpen(false)}/>
    </React.Suspense>}
    {props.remoteMode && <nav className="cognitive-remote-navigation" aria-label="Remote control">
      {([['conversation','Chat'],['stage','Mission'],['code','Code'],['preview','Preview'],['connections','Tools & models'],['gameboard','Plan'],['evidence','Results']] as const).map(([view,label]) =>
        <button key={view} type="button" aria-pressed={props.canvas===view} onClick={()=>props.onCanvas(view)}>{label}</button>)}
      <button type="button" onClick={props.onToggleLiveTerminal} aria-expanded={props.liveTerminalOpen}>{tr('Live-terminal','Live terminal')}</button>
      <button type="button" onClick={props.onApprovals}>Approvals{props.approvalCount ? ' ('+props.approvalCount+')' : ''}</button>
      <a href="/" className="cognitive-remote-full">Open full JACO</a>
      <button type="button" onClick={props.onSignOut}>Sign out of Remote</button>
    </nav>}
    <div className="cognitive-body">
      <TitaniumField active={props.status.tone==='active'}/>
      <nav className="cognitive-rail" aria-label={tr('Projektverktyg', 'Project tools')}>
        <button type="button" onClick={()=>{props.onCanvas('conversation');props.onCloseSidebar();}} aria-label={tr('Visa samtalet', 'Show conversation')} title={L('Samtal')} className={!showStage&&!props.sidePanelOpen?'active':''}><MessageSquare size={19}/></button>
        <span className="cognitive-rail-separator"/>
        {tools.map(([id,Icon,label])=><button key={id} type="button" onClick={()=>props.onSidebar(id)} aria-label={L(label)} title={L(label)} aria-pressed={props.sidePanelOpen&&props.sidebar===id} className={props.sidePanelOpen&&props.sidebar===id?'active':''}><Icon size={18}/>{id==='source-control'&&props.changes>0&&<span className="cognitive-rail-count">{props.changes}</span>}</button>)}
        <div className="cognitive-rail-spacer"/>
        {canOpenInVsCode && <button type="button" onClick={()=>{window.location.href=VSCODE_OPEN_URL;}} aria-label={tr('Öppna JACO i VS Code','Open JACO in VS Code')} title={tr('Öppna JACO i VS Code','Open JACO in VS Code')}><Code2 size={17}/></button>}
        <button type="button" onClick={props.onApprovals} aria-label={tr('Visa beslut som kräver godkännande', 'Show decisions requiring approval')} title={tr('Godkännanden', 'Approvals')}><ShieldCheck size={18}/></button>
        <button type="button" onClick={props.onSignOut} aria-label={L('Logga ut')} title={L('Logga ut')}><LogOut size={17}/></button>
      </nav>
      <div className="cognitive-working-area">
        <div className="cognitive-contextbar">
          {props.status.tone !== 'idle' && <div className="cognitive-status" data-tone={props.status.tone} role="status"><span/>{L(props.status.label)}</div>}
          <nav className="cognitive-stage-switcher" aria-label={tr('Arbetsyta','Workspace')}>
            {([['stage', Eye, 'Arbete'], ['agents', Bot, 'Driftstatus'], ['code', Code2, 'Kod'], ['preview', Eye, 'Förhandsvisa'], ['evidence', ShieldCheck, 'Belägg'], ['connections', PlugZap, 'Anslutningar'], ['economy', CircleDollarSign, 'Ekonomi'], ['gameboard', GameboardMark, 'Intelligens Connect']] as const).map(([view, Icon, label]) =>
              <button key={view} type="button" title={L(label)+(({stage:1,code:2,preview:3,evidence:4} as Record<string,number>)[view] ? ' · Ctrl/Cmd+Shift+'+({stage:1,code:2,preview:3,evidence:4} as Record<string,number>)[view] : '')} aria-pressed={props.canvas===view || (view==='stage' && props.canvas==='conversation')} onClick={()=>props.onCanvas(view)}><Icon size={14}/><span>{L(label)}</span></button>)}
          </nav>
          <button type="button" className="cognitive-mobile-focus" onClick={()=>props.onCanvas(showStage?'conversation':'stage')}>
            {showStage ? <MessageSquare size={15}/> : <Eye size={15}/>}
            {showStage ? tr('Visa samtalet','Show conversation') : tr('Visa Auras arbete','Show Aura’s work')}
          </button>
        </div>
        {props.error && <div className="cognitive-connection-notice" role="alert"><CircleAlert size={14}/><span>{tr('Runtime kan inte nås just nu. Tidigare observationer visas tills anslutningen är tillbaka.','Runtime is currently unreachable. Earlier observations remain visible until the connection returns.')}</span></div>}
        {props.attention && (showStage ? props.attention : (
          <details className="cognitive-chat-attention" data-testid="jaco-chat-attention">
            <summary><CircleAlert size={14}/>{props.approvalCount>0
              ? tr('Beslut kräver din uppmärksamhet','Decisions need your attention')
              : tr('Ett hinder behöver uppmärksamhet','An issue needs attention')}
              {props.approvalCount>0 ? ` (${props.approvalCount})` : ''}
            </summary>
            {props.attention}
          </details>
        ))}
        <main className="cognitive-main" data-canvas="true" data-focus={showStage?'stage':'conversation'}>
          <section className="cognitive-conversation" aria-label={tr('Aura-konversation','Aura conversation')}>{props.conversation}</section>
          <aside className="cognitive-canvas" aria-label="Aura Live Workspace">
            <div className="cognitive-canvas-bar">
              <span>{hasDetail ? (L(views.find(v=>v[0]===props.canvas)?.[2] || 'Arbetsyta')) : tr('Auras arbete','Aura’s work')}</span>
              <div className="cognitive-stage-actions">
                {hasDetail ? <button type="button" onClick={()=>{if(props.stagePinned)props.onTogglePin();props.onCanvas('stage');}} aria-label={tr('Återgå till Auras arbete','Return to Aura’s work')}>{tr('Visa senaste arbetet','Show latest work')}</button>
                  : <button type="button" onClick={props.onTogglePin} aria-pressed={props.stagePinned} aria-label={props.stagePinned?tr('Följ nytt arbete','Follow new work'):tr('Fäst visat resultat','Pin visible result')} title={props.stagePinned?tr('Följ Auras arbete','Follow Aura’s work'):tr('Behåll detta resultat','Keep this result')}>{props.stagePinned?<><PinOff size={15}/><span>{tr('Följ arbetet','Follow work')}</span></>:<><Pin size={15}/><span>{tr('Fäst resultat','Pin result')}</span></>}</button>}
              </div>
            </div>
            <div className="cognitive-canvas-content">{hasDetail?props.detail:props.stage}</div>
          </aside>
        </main>
        <footer className="cognitive-footbar"><span><span className="cognitive-footer-dot"/>JACO CODE · Aura</span><span role="status" data-system-status="true" data-degraded={props.systemStatus?.degraded ? 'true' : 'false'}>SEER: {props.systemStatus?.seer ?? 'UNOBSERVED'} · Nova: {props.systemStatus?.nova ?? 'UNOBSERVED'}</span><span>{props.lastObservedAt ? tr('Senast observerat','Last observed')+' '+new Date(props.lastObservedAt).toLocaleTimeString(language === 'sv' ? 'sv-SE' : 'en-GB',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : tr('Väntar på första observationen', 'Waiting for first observation')}</span></footer>
      </div>
      {props.sidePanelOpen&&<>
        <button type="button" className="cognitive-sidebar-scrim" aria-label={tr('Stäng projektpanelen','Close project panel')} onClick={props.onCloseSidebar}/>
        <aside className="cognitive-sidebar" aria-label={L(tools.find(t=>t[0]===props.sidebar)?.[2] || '')}>
          <div className="cognitive-sidebar-header"><span>{L(tools.find(t=>t[0]===props.sidebar)?.[2] || '')}</span><button type="button" onClick={props.onCloseSidebar} aria-label={tr('Stäng projektpanelen','Close project panel')}><X size={16}/></button></div>
          <div className="cognitive-sidebar-content">{props.sidePanel}</div>
        </aside>
      </>}
    </div>
    <nav className="cognitive-mobile-nav" aria-label={tr('Mobilnavigation','Mobile navigation')}>
      {([['conversation', MessageSquare, 'Samtal'], ['stage', Eye, 'Arbete'], ['agents', Bot, 'Driftstatus']] as const).map(([id, Icon, label]) =>
        <button key={id} type="button" aria-pressed={!props.sidePanelOpen && props.canvas===id} onClick={()=>navigate(id)}><Icon size={21}/><span>{L(label)}</span></button>)}
      <button type="button" aria-pressed={props.sidePanelOpen && props.sidebar==='explorer'} onClick={()=>openPanel('explorer')}><Folder size={21}/><span>{L('Filer')}</span></button>
      <button type="button" aria-label={tr('Fler funktioner','More features')} onClick={()=>menu.current?.showModal()}><MoreHorizontal size={21}/><span>{L('Mer')}</span></button>
    </nav>
    <dialog ref={menu} className="cognitive-mobile-menu" aria-labelledby="mobile-menu-title" onClick={event=>{if(event.target===event.currentTarget)menu.current?.close();}}>
      <div className="cognitive-mobile-menu-body">
        <header><h2 id="mobile-menu-title">{tr('Din arbetsyta','Your workspace')}</h2><button type="button" aria-label={tr('Stäng menyn','Close menu')} onClick={()=>menu.current?.close()}><X size={21}/></button></header>
        <p>{tr('Modeller, verktyg och projektinställningar','Models, tools and project settings')}</p>
        <div className="cognitive-mobile-menu-grid">
          {views.filter(([id])=>!['conversation','agents'].includes(id)).map(([id,Icon,label])=><button key={id} type="button" onClick={()=>navigate(id)}><Icon size={20}/>{L(label)}</button>)}
          {tools.filter(([id])=>['source-control','devices','health'].includes(id)).map(([id,Icon,label])=><button key={id} type="button" onClick={()=>openPanel(id)}><Icon size={20}/>{L(label)}</button>)}
          <button type="button" onClick={()=>{menu.current?.close();props.onToggleLiveTerminal();}}><TerminalSquare size={20}/>{tr('Live-terminal','Live terminal')}</button>
          <button type="button" onClick={()=>{menu.current?.close();props.onApprovals();}}><ShieldCheck size={20}/>{L('Beslut')}{props.approvalCount>0 ? ` (${props.approvalCount})` : ''}</button>
          <button type="button" onClick={()=>{menu.current?.close();props.onCommands();}}><Search size={20}/>{L('Sök funktion')}</button>
          <button type="button" onClick={()=>{menu.current?.close();props.onSignOut();}}><LogOut size={20}/>{L('Logga ut')}</button>
        </div>
      </div>
    </dialog>
    {props.liveTerminalOpen && props.liveTerminal}
  </div>;
}
