// Address, steps and the assistants that have access to this JACO account. The account comes from the site session.
const $ = id => document.getElementById(id);
const sv = /^sv\b/i.test(navigator.language || '');
const t = (swedish, english) => sv ? swedish : english;
if (sv) {
  document.documentElement.lang = 'sv';
  document.title = 'Använd JACO i ChatGPT och Claude';
  for (const el of document.querySelectorAll('[data-sv]')) el.textContent = el.dataset.sv;
}
const SCOPES = { 'jaco.read': t('se status och plan', 'see status and plan'), 'jaco.tools': t('läsa genom delade kopplingar', 'read through shared connections'), 'jaco.write': t('ändra genom kopplingar med full access', 'change through connections with full access'), 'jaco.goal': t('ge Aura mål', 'give Aura goals') };
const login = '/auth/google?next=' + encodeURIComponent('/link/assistants.html');
const date = seconds => Number.isFinite(seconds) && seconds>0 ? new Date(seconds * 1000).toLocaleString(sv ? 'sv-SE' : undefined) : t('okänt','unknown');
function say(text, href, label) {
  $('account').textContent = text;
  if (href) { const a = document.createElement('a'); a.href = href; a.textContent = label; $('account').append(' ', a); }
}
function show(assistants, diagnostics = false, hosts = [], taskPreview=false) {
  $('granted').hidden = false;
  $('none').hidden = assistants.length > 0;
  $('list').replaceChildren(...assistants.map(a => {
    const row = document.createElement('li'), about = document.createElement('div'), name = document.createElement('strong'), detail = document.createElement('small'), remove = document.createElement('button');
    name.textContent = a.label && a.label!==a.clientName ? a.label+' · '+a.clientName : a.clientName;
    detail.textContent = `${a.scopes.map(s => SCOPES[s] || s).join(', ')} · ${t('ansluten', 'connected')} ${date(a.createdAt)} · ${t('använd', 'used')} ${date(a.lastUsedAt)}`;
    // Match the exact connection by a display-only reference, never by a
    // provider name shared by two sign-ins or by a token value.
    if(a.connectionRef)detail.textContent += ` · ${a.kind==='token'?t('personlig token','personal token'):t('inloggning','sign-in')} · ${t('koppling','connection')} ${a.connectionRef}`;
    if(!diagnostics&&a.scopes.includes('jaco.tools'))detail.textContent+=' · '+t('Eyes & Hands: inte tillgängligt för detta konto','Eyes & Hands: not available for this account');
    remove.type = 'button'; remove.className = 'secondary'; remove.textContent = t('Ta bort åtkomst', 'Remove access');
    remove.setAttribute('aria-label', `${remove.textContent}: ${a.clientName}`);
    remove.addEventListener('click', async () => {
      remove.disabled = true;
      try {
        const r = await fetch('/link/v1/assistants/revoke', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: a.id }) });
        if (!r.ok) throw Error();
      } catch { remove.disabled = false; return say(t('Åtkomsten kunde inte tas bort. Försök igen.', 'Access could not be removed. Try again.')); }
      row.remove(); $('none').hidden = $('list').children.length > 0;
      await load().catch(() => say(t('Åtkomsten är borttagen, men listan kunde inte uppdateras.', 'Access was removed, but the list could not be refreshed.')));
    });
    about.append(name, detail); row.append(about, remove);
    if(diagnostics && a.scopes.includes('jaco.read')){
      const field=document.createElement('div'), label=document.createElement('label'), select=document.createElement('select'), start=document.createElement('button'), stop=document.createElement('button'), status=document.createElement('small');
      const screenProof=a.scopes.includes('jaco.tools')?document.createElement('button'):null;
      const viewRequest=screenProof?document.createElement('button'):null, viewCancel=screenProof?document.createElement('button'):null;
      const viewScope=screenProof?document.createElement('select'):null, viewStatus=screenProof?document.createElement('small'):null;
      const viewImageRequest=screenProof?document.createElement('button'):null;
      const intentActive=a.screenViewIntent?.state==='PENDING_LOCAL_SELECTION'&&a.screenViewIntent.expiresAtMs>Date.now();
      field.className='diagnostic-controls';status.setAttribute('role','status');status.setAttribute('aria-live','polite');
      label.className='eyes-hands-device';
      label.textContent=t('Dator för Eyes & Hands: ', 'Computer for Eyes & Hands: ');
      const choose=document.createElement('option');choose.value='';choose.textContent=t('Välj ansluten dator','Choose online computer');select.append(choose);
      const onlineHosts=hosts.filter(h=>h.online);
      for(const h of onlineHosts){
        const option=document.createElement('option');option.value=h.deviceId;option.textContent=h.label||h.name||h.deviceId;select.append(option);
      }
      // Preselecting an unambiguous device is display-only, never an authorization.
      if(onlineHosts.length===1)select.value=onlineHosts[0].deviceId;
      label.append(select);
      start.type='button';start.className='secondary';start.textContent=t('Tillåt diagnostik i 15 min','Allow diagnostics for 15 min');start.disabled=!select.value;
      if(screenProof){screenProof.type='button';screenProof.className='secondary';screenProof.textContent=t('Tillåt privat bildprov i 15 min','Allow private screen proof for 15 min');screenProof.disabled=!select.value;}
      select.addEventListener('change',()=>{start.disabled=!select.value;if(screenProof)screenProof.disabled=!select.value;if(viewRequest)viewRequest.disabled=!select.value||intentActive;if(viewImageRequest)viewImageRequest.disabled=!select.value||intentActive;if(quick)quick.disabled=mutationBusy||!select.value||intentActive;});
      stop.type='button';stop.className='secondary';stop.textContent=t('Avsluta diagnostik','End diagnostics');
      const active=a.diagnosticPreview&&a.diagnosticPreview.expiresAtMs>Date.now();
      stop.hidden=!active;
      const activeHost=active?hosts.find(h=>h.deviceId===a.diagnosticPreview.deviceId):null;
      const activeProof=active&&a.diagnosticPreview.mode==='screen-proof';
      status.textContent=active?
        t('Privat diagnostik på ', 'Private diagnostics on ')+(activeHost?.label||activeHost?.name||t('vald dator','selected computer'))+
        t(' aktiv till ',' active until ')+new Date(a.diagnosticPreview.expiresAtMs).toLocaleTimeString(sv?'sv-SE':undefined)+
        t('. Läs om verktygslistan i denna chatt.','. Refresh the tool list in this chat.'):
        t('Kör jaco_account i chatten och matcha dess kopplingsreferens. Tillåter endast runtime-identitet och verkstadens översikt. Inga modelljobb, bilder eller ändringar.', 'Run jaco_account in the chat and match its connection reference. Allows only runtime identity and workshop summary. No model jobs, images or changes.');
      if(activeProof)status.textContent=t('Privat bildprov aktivt. Endast JACO-HARNESS-SCREEN-TEST.txt i Anteckningar med lokalt skärm- och bildgodkännande. Inga klick.','Private screen proof active. Only JACO-HARNESS-SCREEN-TEST.txt in Notepad with local screen and image approval. No clicks.')+' '+new Date(a.diagnosticPreview.expiresAtMs).toLocaleTimeString(sv?'sv-SE':undefined);
      let quick=null,mutationBusy=false;
      const send=async(path,body,output=status)=>{
        if(mutationBusy)return;
        mutationBusy=true;if(quick)quick.disabled=true;
        start.disabled=true;stop.disabled=true;select.disabled=true;if(screenProof)screenProof.disabled=true;
        if(viewRequest){viewRequest.disabled=true;viewImageRequest.disabled=true;viewCancel.disabled=true;viewScope.disabled=true;}
        let acknowledged=false;
        try{
          const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
          if(!r.ok){
            const result=await r.json().catch(()=>({}));
            output.textContent=t('Åtgärden nekades: ','Request refused: ')+(result.error||'REQUEST_FAILED');
            mutationBusy=false;if(quick)quick.disabled=!select.value||intentActive;
            start.disabled=!select.value;stop.disabled=false;select.disabled=false;if(screenProof)screenProof.disabled=!select.value;
            if(viewRequest){viewRequest.disabled=!select.value||intentActive;viewImageRequest.disabled=!select.value||intentActive;viewCancel.disabled=false;viewScope.disabled=intentActive;}
            return;
          }
          acknowledged=true;
          // A successful POST is not a failed change if the refresh fails.
          // An ambiguous POST must not invite another lease creation.
          const watch=path==='/link/v1/assistants/active-view'?{id:body.id,want:'candidates'}:
            path==='/link/v1/assistants/active-view/select'?{id:body.id,want:'selection'}:null;
          if(watch)output.textContent=t('Begäran mottagen. Hämtar datorns status...','Request acknowledged. Reading computer status...');
          if(await load(watch)!==true)throw Error('REFRESH_REQUIRED');
        }catch{
          const message=acknowledged?
            t('Ändringen mottogs men status kunde inte läsas. Ladda om sidan innan nästa ändring.','Change acknowledged but status could not be refreshed. Reload the page before changing it again.'):
            t('Utfallet kunde inte bekräftas. Ladda om sidan innan du försöker igen.','Outcome could not be confirmed. Reload the page before trying again.');
          output.textContent=message;say(message);
        }
      };
      start.addEventListener('click',()=>{if(select.value)return send('/link/v1/assistants/diagnostics',{id:a.id,deviceId:select.value});});
      stop.addEventListener('click',()=>send('/link/v1/assistants/diagnostics/revoke',{id:a.id}));
      field.append(label,start,stop,status);
      if(screenProof){
        screenProof.setAttribute('aria-label',t('Tillåt endast det namngivna testfönstret','Allow only the named test window'));
        screenProof.addEventListener('click',()=>{if(select.value)return send('/link/v1/assistants/diagnostics',{id:a.id,deviceId:select.value,mode:'screen-proof'});});
        const help=document.createElement('small');help.textContent=t('Bildprov: skapa och öppna JACO-HARNESS-SCREEN-TEST.txt i Anteckningar med endast testdata. Tillåt Anteckningar och bilder lokalt. Inga andra fönster eller klick. Kräver ny runtime.','Screen proof: create and open JACO-HARNESS-SCREEN-TEST.txt in Notepad with test data only. Allow Notepad and images locally. No other windows or clicks. Requires the new runtime.');
        field.append(screenProof,help);
        const viewLabel=document.createElement('label');
        viewLabel.textContent=t('Begärd läsbehörighet för aktiv vy: ','Requested read scope for active view: ');
        const taskAllowed=taskPreview&&a.scopes.includes('jaco.write'),taskMode=v=>v==='task'||v==='task-image';
        const scopeOptions=[['read',t('Endast läsning av valt fönster','Selected window, read only')],['read-image',t('Läsning och bild av valt fönster','Selected window reading and image')]];
        if(taskAllowed)scopeOptions.push(['task',t('Avgränsat uppdrag med åtgärder','Bounded task with actions')],['task-image',t('Avgränsat uppdrag med åtgärder och bild','Bounded task with actions and image')]);
        for(const [value,title] of scopeOptions){
          const option=document.createElement('option');option.value=value;option.textContent=title;viewScope.append(option);
        }
        viewScope.value=intentActive?a.screenViewIntent.scope:'read';viewScope.disabled=Boolean(intentActive);
        viewLabel.append(viewScope);
        const taskFields=document.createElement('div'),actionInputs=[],taskCount=document.createElement('input'),navigation=document.createElement('input');
        const sessionTask=document.createElement('input');sessionTask.type='checkbox';
        taskFields.hidden=true;
        if(taskAllowed){
          for(const [value,label] of [['click',t('Klicka semantic knapp','Invoke button')],['type',t('Skriv i fält','Type into field')],['toggle',t('Växla','Toggle')],['select',t('Välj','Select')],['scroll_up',t('Rulla upp','Scroll up')],['scroll_down',t('Rulla ned','Scroll down')]]){
            const l=document.createElement('label'),c=document.createElement('input');c.type='checkbox';c.value=value;l.append(c,document.createTextNode(label));taskFields.append(l);actionInputs.push(c);
          }
          taskCount.type='number';taskCount.min='1';taskCount.max='32';taskCount.value='16';
          const limit=document.createElement('label');limit.textContent=t('Högsta antal åtgärder (1–32): ','Maximum actions (1–32): ');limit.append(taskCount);taskFields.append(limit);
          navigation.type='checkbox';const nav=document.createElement('label');nav.append(navigation,document.createTextNode(t('Tillåt navigering till andra sidor i exakt samma webbläsarfönster','Allow navigation to other pages in exactly the same browser window')));taskFields.append(nav);
          const sessionLabel=document.createElement('label');
          sessionLabel.append(sessionTask,document.createTextNode(t('Använd MCP-sessionen för valt fönster (högst 60 min från begäran)','Use the MCP session for this window (up to 60 minutes from request)')));
          taskFields.append(sessionLabel);
          const updateDuration=()=>{viewRequest.textContent=taskMode(viewScope.value)&&sessionTask.checked?t('Begär fönsterval i högst 60 min','Request window selection for up to 60 min'):t('Begär lokalt fönsterval i 15 min','Request local window selection for 15 min');};
          sessionTask.addEventListener('change',updateDuration);
          viewScope.addEventListener('change',()=>{updateDuration();taskFields.hidden=!taskMode(viewScope.value)||Boolean(intentActive);});
        }
        viewRequest.type='button';viewRequest.className='secondary';viewRequest.textContent=t('Begär lokalt fönsterval i 15 min','Request local window selection for 15 min');viewRequest.disabled=!select.value||intentActive;
        // Explicit read-image shortcut: no default scope change or automatic grant.
        viewImageRequest.type='button';viewImageRequest.className='secondary';
        viewImageRequest.textContent=t('Begär bild av valt fönster i 15 min','Request selected-window image for 15 min');
        viewImageRequest.disabled=!select.value||intentActive;
        viewImageRequest.addEventListener('click',()=>{
          if(select.value&&!intentActive)return send('/link/v1/assistants/active-view',{id:a.id,deviceId:select.value,scope:'read-image',confirm:'request-local-selection'},viewStatus);
        });
        viewCancel.type='button';viewCancel.className='secondary eyes-hands-followup';viewCancel.textContent=t('Dra tillbaka begäran','Withdraw request');viewCancel.hidden=!intentActive;
        if(intentActive&&a.screenViewIntent.delivery==='HOST_SCOPE_SELECTED')viewCancel.textContent=t('Dra tillbaka skärmmandatet','Revoke screen mandate');
        viewStatus.className='eyes-hands-followup';viewStatus.setAttribute('role','status');viewStatus.setAttribute('aria-live','polite');
        const intentHost=intentActive?hosts.find(h=>h.deviceId===a.screenViewIntent.deviceId):null;
        const deliveryText=a.screenViewIntent?.delivery==='HOST_DISCONNECTED'?
          t('. Datorns anslutning har stängts. Dra tillbaka och begär på nytt.','. Host session ended. Withdraw and request again.'):
          a.screenViewIntent?.delivery==='HOST_RECEIVED_PENDING_UI'?
          t('. Datorns mottagningskvitto är registrerat. Inväntar lokalt val, inte godkänt.','. Host receipt recorded. Awaiting local selection, not approved.'):
          a.screenViewIntent?.delivery==='DELIVERY_ATTEMPTED'?
            t('. Leveransförsök registrerat, inget mottagningskvitto ännu.','. Delivery attempt recorded, no host receipt yet.'):
            t('. Endast sparad, ännu inte levererad till datorn.','. Stored only, not delivered to the computer yet.');
        viewStatus.textContent=intentActive?
          t('Begäran sparad för ','Request recorded for ')+(intentHost?.label||intentHost?.name||t('vald dator','selected computer'))+
          deliveryText+t(' Ingen skärmåtkomst är aktiverad. Gäller till ',' No screen access is enabled. Expires at ')+new Date(a.screenViewIntent.expiresAtMs).toLocaleTimeString(sv?'sv-SE':undefined):
          t('Välj dator och omfattning. Ett uttryckligt fönsterval krävs en gång; samma godkända uppdrag kan sedan användas till förfallotiden utan nya godkännanden inom omfattningen.','Choose the computer and scope. One explicit window selection is required; the same approved task can then be reused until expiry without another approval within scope.');
        viewRequest.addEventListener('click',()=>{
          if(!select.value||intentActive)return;
          if(taskMode(viewScope.value)&&taskAllowed){
            const actions=actionInputs.filter(c=>c.checked).map(c=>c.value),actionLimit=Number(taskCount.value);
            if(!actions.length||!Number.isSafeInteger(actionLimit)||actionLimit<1||actionLimit>32){viewStatus.textContent=t('Välj tillåtna åtgärder och antal.','Choose allowed actions and count.');return;}
            return send('/link/v1/assistants/active-view',{id:a.id,deviceId:select.value,scope:viewScope.value,confirm:sessionTask.checked?'request-local-session-task':'request-local-task-selection',task:{actions,actionLimit,allowNavigation:navigation.checked}},viewStatus);
          }
          if(['read','read-image'].includes(viewScope.value))return send('/link/v1/assistants/active-view',{id:a.id,deviceId:select.value,scope:viewScope.value,confirm:'request-local-selection'},viewStatus);
        });
        viewCancel.addEventListener('click',()=>{if(intentActive)return send('/link/v1/assistants/active-view/revoke',{id:a.id},viewStatus);});
        field.append(viewLabel);if(taskAllowed)field.append(taskFields);field.append(viewRequest,viewCancel,viewStatus,viewImageRequest);
        const pending=a.screenViewIntent;
        // One explicit shortcut; the server and host still require a fresh,
        // exact window selection. This is a request, never a screen grant.
        const quickPanel=document.createElement('div'),quickTitle=document.createElement('strong'),quickInfo=document.createElement('small');
        quickPanel.className='eyes-hands-quick';quickTitle.textContent='Eyes & Hands';
        quick=document.createElement('button');quick.type='button';quick.className='main';
        quick.textContent=taskAllowed?t('Aktivera Eyes & Hands','Activate Eyes & Hands'):t('Visa ett fönster (endast läsning)','View a window (read only)');
        quick.disabled=!select.value||intentActive;
        const quickActions=['click','type','toggle','select','scroll_up','scroll_down'];
        const selected=intentActive&&pending.delivery==='HOST_SCOPE_SELECTED';
        quickInfo.textContent=selected?
          (taskMode(pending.scope)?t('Mandat aktivt för valt fönster. Åtgärder måste fortfarande verifieras.','Mandate active for the selected window. Actions still need verification.'):t('Läsmandat aktivt för valt fönster. Ingen styrning.','Read mandate active for the selected window. No control.')):
          intentActive?t('Inväntar fönsterval eller datorkvitto. Inte aktiverat än.','Waiting for window selection or host receipt. Not enabled yet.'):
          taskAllowed?t('Välj ett fönster efter klicket. Läsning, bild, klick, skrivning, val, växling, rullning och navigering i samma fönster; max 32 åtgärder under högst 60 min.','Choose one window after clicking. Reading, image, clicks, typing, select, toggle, scroll and same-window navigation; at most 32 actions for up to 60 min.'):
          t('Endast läsning och bild av ett uttryckligen valt fönster i 15 min. Styrning är inte tillgänglig för denna koppling.','Read and image of one explicitly selected window for 15 min only. Control is not available for this connection.');
        if(intentActive)quickInfo.textContent+=' '+t('Giltigt till','Expires at')+' '+new Date(pending.expiresAtMs).toLocaleTimeString(sv?'sv-SE':undefined);
        quick.addEventListener('click',()=>{
          if(mutationBusy||!select.value||intentActive)return;
          const request=taskAllowed?{id:a.id,deviceId:select.value,scope:'task-image',confirm:'request-local-session-task',task:{actions:quickActions,actionLimit:32,allowNavigation:true}}:{id:a.id,deviceId:select.value,scope:'read-image',confirm:'request-local-selection'};
          return send('/link/v1/assistants/active-view',request,viewStatus);
        });
        quickPanel.append(quickTitle,quickInfo,quick);field.append(quickPanel);
        if(intentActive&&pending.delivery==='HOST_RECEIVED_PENDING_UI'){
          const update=document.createElement('button');update.type='button';update.className='secondary';
          update.className='secondary eyes-hands-followup';update.textContent=t('Hämta valbara fönster','Refresh eligible windows');update.addEventListener('click',()=>load({id:a.id,want:'candidates'}));field.append(update);
          if(pending.candidateExpiresAtMs>Date.now()&&Array.isArray(pending.candidates)&&pending.candidates.length){
            const chooser=document.createElement('select'), approve=document.createElement('button'), chooseLabel=document.createElement('label');
            chooseLabel.className='eyes-hands-followup';chooseLabel.textContent=t('Välj exakt ett fönster: ','Choose exactly one window: ');
            const empty=document.createElement('option');empty.value='';empty.textContent=t('Välj fönster','Choose a window');chooser.append(empty);
            for(const c of pending.candidates){
              const o=document.createElement('option');o.value=c.token;o.textContent=c.label+' ('+c.process+')';chooser.append(o);
            }
            approve.type='button';approve.className='main eyes-hands-followup';approve.disabled=true;
            approve.textContent=taskMode(pending.scope)?t('Godkänn exakt valt fönster och uppdrag: ','Approve selected window and task: ')+pending.task.actions.join(', ')+' · '+pending.task.actionLimit+(pending.task.allowNavigation?t(' · navigering i samma fönster',' · same-window navigation'):''):pending.scope==='read-image'?t('Godkänn läsning och bild av valt fönster','Approve reading and image of selected window'):t('Godkänn läsning av valt fönster','Approve reading of selected window');
            const expired=()=>{
              if(pending.candidateExpiresAtMs>Date.now())return false;
              chooser.disabled=approve.disabled=true;
              viewStatus.textContent=t('Listan har gått ut. Hämta valbara fönster igen och välj på nytt.','List expired. Refresh eligible windows and choose again.');
              return true;
            };
            chooser.addEventListener('change',()=>{if(!expired())approve.disabled=!chooser.value;});
            approve.addEventListener('click',()=>{
              if(expired()||!chooser.value)return;
              approve.disabled=true;return send('/link/v1/assistants/active-view/select',{id:a.id,token:chooser.value,expiresAtMs:pending.candidateExpiresAtMs,confirm:taskMode(pending.scope)?'approve-selected-task':'approve-selected-view'},viewStatus);
            });
            chooseLabel.append(chooser);field.append(chooseLabel,approve);
          }
        }
        if(intentActive&&['SELECTION_ATTEMPTED','HOST_SCOPE_SELECTED','HOST_SELECTION_REFUSED'].includes(pending.delivery)){
          viewStatus.textContent=pending.delivery==='HOST_SCOPE_SELECTED'?taskMode(pending.scope)?t('Datorn har bekräftat samma avgränsade uppdrag. Inga nya godkännanden för tillåtna åtgärder inom mandatet. Läs om verktygslistan; faktiska åtgärder måste fortfarande verifieras.','Host confirmed the bounded task. No new approval for allowed actions within this mandate. Refresh the tool list; actual actions still need verification.')+' '+pending.task.actions.join(', ')+' · '+t('högst','maximum')+' '+pending.task.actionLimit+' · '+t('giltigt till','expires at')+' '+new Date(pending.expiresAtMs).toLocaleTimeString(sv?'sv-SE':undefined):t('Datorn har bekräftat det avgränsade läsvalet. Samma läsmandat kan användas igen. Läs om verktygslistan; ingen bild eller styrning har ännu verifierats.','Host confirmed the scoped read selection. Reuse this read mandate. Refresh the tool list; no image or control has yet been verified.')+' '+t('giltigt till','expires at')+' '+new Date(pending.expiresAtMs).toLocaleTimeString(sv?'sv-SE':undefined):
            pending.delivery==='HOST_SELECTION_REFUSED'?t('Datorn avvisade valet. Dra tillbaka och försök på nytt.','Host refused the selection. Withdraw and try again.'):
            t('Valet skickat. Inväntar datorns kvitto.','Selection sent. Awaiting host receipt.');
          const update=document.createElement('button');update.type='button';update.className='secondary eyes-hands-followup';update.textContent=t('Uppdatera status','Refresh status');update.addEventListener('click',()=>load());field.append(update);
        }
      }
      row.append(field);
    }
    return row;
  }));
}
async function load(watch=null) {
  let r = await fetch('/link/v1/assistants', { cache: 'no-store' });
  if (r.status === 401) return say(t('Logga in för att se vilka assistenter som har åtkomst.', 'Sign in to see which assistants have access.'), login, t('Logga in med Google', 'Sign in with Google'));
  if (r.status === 403) return say(t('JACO Cloud är i privat förhandsversion och ditt konto har inte tillgång än.', 'JACO Cloud is in private preview and your account does not have access yet.'), login, t('Byt konto', 'Switch account'));
  if (r.status === 503) return say(t('Anslutning av assistenter är inte påslagen ännu.', 'Connecting assistants is not turned on yet.'));
  if (!r.ok) throw Error();
  let data=await r.json();
  // Only after an explicit acknowledged POST: a bounded read-only wait for the
  // exact grant's host receipt/candidates. Never repeat or renew a mutation.
  for(let i=0;watch&&data.ownerDiagnosticPreview===true&&i<5;i++){
    const intent=data.assistants?.find(a=>a.id===watch.id)?.screenViewIntent;
    if(!intent||intent.expiresAtMs<=Date.now()||['HOST_SCOPE_SELECTED','HOST_SELECTION_REFUSED','HOST_DISCONNECTED'].includes(intent.delivery)||
      (watch.want==='candidates'&&intent.delivery==='HOST_RECEIVED_PENDING_UI'&&intent.candidates?.length&&intent.candidateExpiresAtMs>Date.now()))break;
    await new Promise(resolve=>setTimeout(resolve,300));
    r=await fetch('/link/v1/assistants',{cache:'no-store'});
    if(!r.ok)throw Error('REFRESH_REQUIRED');
    data=await r.json();
  }
  const { assistants, ownerDiagnosticPreview, ownerSelectedTaskPreview } = data;
  const hosts = await fetch('/link/v1/hosts', { cache: 'no-store' }).then(x => x.ok ? x.json() : null).catch(() => null);
  const online = (hosts?.hosts || []).filter(h => h.online).length;
  if (!hosts) say(t('Datorns status kunde inte läsas.', 'The computer’s status could not be read.'));
  else if (online) say(t(`Din dator är ansluten${online > 1 ? ` (${online} datorer)` : ''}.`, `Your computer is connected${online > 1 ? ` (${online} computers)` : ''}.`));
  else if (hosts.hosts?.length) say(t('Din dator är inte ansluten just nu. Starta JACO på den.', 'Your computer is not connected right now. Start JACO on it.'));
  else say(t('Ingen dator är ansluten till kontot. Öppna JACO på datorn, sedan Enheter och JACO Link.', 'No computer is connected to the account. Open JACO on the computer, then Devices and JACO Link.'));
  show(assistants,ownerDiagnosticPreview===true,hosts?.hosts||[],ownerSelectedTaskPreview===true);
  return true;
}
$('address').textContent = location.origin + '/mcp';
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('address').textContent); $('copy').textContent = t('Kopierad', 'Copied'); }
  catch { getSelection().selectAllChildren($('address')); }
});
load().catch(() => say(t('JACO Cloud svarar inte. Ladda om sidan.', 'JACO Cloud does not answer. Reload the page.')));

$('tokenform').addEventListener('submit', async event => {
  event.preventDefault();
  $('tokenmake').disabled = true;
  try {
    const scopes = ['jaco.read', ...[...document.querySelectorAll('input[name=tscope]:checked')].map(x => x.value)];
    const r = await fetch('/link/v1/assistants/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: $('tokenname').value, scopes }) });
    const body = await r.json();
    if (r.status === 403 && body.error === 'TERMS_REQUIRED') { $('tokenout').textContent = ''; return say(t('Godkänn villkoren först.', 'Accept the terms first.'), '/link/terms.html?next=%2Flink%2Fassistants.html', t('Villkor', 'Terms')); }
    if (!r.ok) throw Error(body.message || body.error);
    $('tokenvalue').textContent = body.token; $('tokenvalue').hidden = false;
    $('tokenout').textContent = t('Kopiera token nu, den visas inte igen:', 'Copy the token now, it is not shown again:');
    await load().catch(() => {});
  } catch (e) { $('tokenout').textContent = t('Token kunde inte skapas: ', 'The token could not be created: ') + e.message; }
  finally { $('tokenmake').disabled = false; }
});
