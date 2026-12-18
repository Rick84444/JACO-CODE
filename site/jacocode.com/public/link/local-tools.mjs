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
  if(message.includes('DANGEROUS_ACTION_BLOCKED'))return 'Blocked: this matches a dangerous pattern ('+(message.split(': ')[1]||'see receipt')+'). Nothing ran.';
  if(message.includes('REMOTE_RESOURCE_NOT_FOUND')||message.includes('NOT_FOUND'))return 'This JACO version has no shell yet. Update JACO on the computer to 0.25.8 or newer.';
  return message;
}
export function localConsole(view,send,initial){
  const out=document.createElement('pre'),form=document.createElement('form'),input=document.createElement('input');
  const help='JACO  /  LOCAL TOOLS\nls [folder]    read <file>    find <text>\nsh <command>    py <code>    node <code>   (runs on your computer, in the project folder)\ntools [connection]    health    version    status <action-id>    clear';
  view.classList.add('console');out.textContent=help;out.setAttribute('role','log');
  input.placeholder='Enter a tool command';input.autocomplete='off';input.setAttribute('aria-label','Tool command');
  const run=document.createElement('button');run.textContent='Run';
  form.append(input,run);view.append(out,form);
  let live=true;
  const print=s=>{out.textContent=(out.textContent+'\n'+s).slice(-96000);out.scrollTop=out.scrollHeight;};
  form.onsubmit=async e=>{
    e.preventDefault();const cmd=input.value.trim();if(!cmd||run.disabled)return;
    input.value='';if(cmd==='clear'){out.textContent='';return;}
    print('› '+cmd);if(cmd==='help'){print(help);return;}
    run.disabled=true;
    try{
      const data=await send(...queryFor(cmd));
      if(live)print(data?.type==='file'?data.content+(data.truncated?'\n[truncated]':''):render(data));
    }catch(err){if(live)print(explain(String(err.message)));}
    finally{run.disabled=false;}
  };
  if(initial){input.value=initial;form.requestSubmit();}else input.focus();return ()=>{live=false;out.textContent='';};
}
