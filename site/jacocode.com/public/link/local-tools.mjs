const root='/api/aura/workbench/link/';
const RUNNERS={sh:'shell',shell:'shell',ps:'shell',py:'python',python:'python',node:'node',js:'node'};
export function queryFor(command){
  const trimmed=command.trim(),[name]=trimmed.split(/\s+/);
  const arg=trimmed.slice(name.length).trim();
  if(RUNNERS[name]){
    if(!arg)throw Error('Usage: '+name+' <code>   for example: '+(RUNNERS[name]==='python'?'py print(2+2)':RUNNERS[name]==='node'?'node console.log(2+2)':'sh git status'));
    return ['POST',root+'workspace/exec',{language:RUNNERS[name],code:arg,via:'terminal'}];
  }
  switch(name){
    case 'ls':case 'read':return ['POST',root+'workspace/read',{path:arg||'.'}];
    case 'find':if(arg)return ['POST',root+'workspace/search',{query:arg,path:'.'}];break;
    case 'tools':return arg?['POST',root+'connections/tools',{connection:arg}]:['GET',root+'connections'];
    case 'health':return ['GET','/api/aura/workbench/health'];
    case 'version':return ['GET','/api/runtime/identity'];
    case 'status':if(/^action-[0-9]{10,16}-[a-f0-9]{8}$/.test(arg))return ['POST',root+'workspace/status',{actionId:arg}];break;
  }
  throw Error('Unknown command. Type help for available tools.');
}
export function render(data){
  if(data&&typeof data.language==='string'&&'exitCode' in data){
    const out=String(data.output||'').replace(/\s+$/,'');
    return (out?out+'\n':'')+'['+data.language+' · exit '+data.exitCode+(data.timedOut?' · timed out':'')+(data.truncated?' · output cut':'')+']';
  }
  return JSON.stringify(data,null,2);
}
export function explain(message){
  if(message.includes('WORKSPACE_TOOLS_OFF'))return 'Windows → JACO Link → Computer tools for assistants → turn on file changes';
  if(message.includes('WORKSPACE_TOOLS_READ_ONLY'))return 'Computer tools are read-only. Windows → JACO Link → Computer tools for assistants → turn on file changes';
  if(message.includes('MANDATE_REQUIRED'))return 'This needs standing access or a shell mandate on the computer.';
  if(message.includes('REMOTE_RESOURCE_NOT_FOUND')||message.includes('NOT_FOUND'))return 'This JACO version has no shell yet. Update JACO on the computer to 0.25.8 or newer.';
  return message;
}
// A human first line for a result; the raw JSON stays available under details, never as the first impression.
export function summarize(data){
  if(data&&typeof data.language==='string'&&'exitCode' in data)
    return data.exitCode===0?'Done on your computer':'Finished with exit '+data.exitCode;
  if(data?.type==='file')return 'File from your computer'+(data.truncated?' (cut short)':'');
  if(data?.version||data?.runtimeVersion)return 'JACO '+(data.version||data.runtimeVersion)+' on your computer';
  if(Array.isArray(data?.entries))return data.entries.length+' entries';
  if(data&&typeof data==='object')return 'Answer from your computer';
  return 'Done';
}
const CHIPS=[['Check computer','health'],['Version','version'],['Files','ls'],['Tools','tools']];
// Glass, never a raw terminal (Dick 2026-12-23): header, one-tap checks, result cards with a receipt footer.
export function localConsole(view,send,initial){
  view.classList.add('console','glass-console');
  const head=document.createElement('div');head.className='glass-head';
  const title=document.createElement('strong');title.textContent='Your computer';
  const state=document.createElement('span');state.className='glass-state';state.textContent='Ready';
  const hint=document.createElement('p');hint.textContent='Runs on your computer. Every run leaves a receipt.';
  head.append(title,state,hint);
  const chips=document.createElement('div');chips.className='glass-chips';
  const out=document.createElement('div');out.className='glass-out';out.setAttribute('role','log');
  const form=document.createElement('form'),input=document.createElement('input');
  input.placeholder='Tell your computer what to check';input.autocomplete='off';input.setAttribute('aria-label','Tool command');
  const run=document.createElement('button');run.textContent='Run';
  form.append(input,run);view.append(head,chips,out,form);
  let live=true;
  const card=(cmd,summary,body,foot,failed=false)=>{
    const el=document.createElement('section');el.className='glass-card'+(failed?' failed':'');
    const h=document.createElement('header');h.textContent=cmd;
    const p=document.createElement('p');p.textContent=summary;
    el.append(h,p);
    if(body){const d=document.createElement('details');const sm=document.createElement('summary');sm.textContent='Details';
      const pre=document.createElement('pre');pre.textContent=body;d.append(sm,pre);el.append(d);}
    if(foot){const f=document.createElement('footer');f.textContent=foot;el.append(f);}
    out.append(el);out.scrollTop=out.scrollHeight;
  };
  const exec=async cmd=>{
    if(!cmd||run.disabled)return;
    if(cmd==='clear'){out.textContent='';return;}
    if(cmd==='help'){card('help','One-tap checks above, or type: ls, read <file>, find <text>, sh <command>, py <code>, node <code>, tools, health, version, clear','');return;}
    run.disabled=true;state.textContent='Working';
    try{
      const data=await send(...queryFor(cmd));
      if(live)card(cmd,summarize(data),data?.type==='file'?data.content:render(data),
        data&&'exitCode' in data?'exit '+data.exitCode+(data.timedOut?' - timed out':'')+(data.truncated?' - output cut':''):'receipt saved');
    }catch(err){if(live)card(cmd,'Could not run that',explain(String(err.message)),'exact cause above',true);}
    finally{run.disabled=false;state.textContent='Ready';}
  };
  for(const [label,cmd] of CHIPS){const b=document.createElement('button');b.type='button';b.textContent=label;
    b.onclick=()=>exec(cmd);chips.append(b);}
  form.onsubmit=e=>{e.preventDefault();const cmd=input.value.trim();input.value='';exec(cmd);};
  if(initial){input.value=initial;form.requestSubmit();}else input.focus();
  return ()=>{live=false;out.textContent='';};
}
